import os from 'node:os';
import type { PoolClient } from 'pg';
import { pool, readBoundedIntEnv } from '../../db/index.ts';
import { startRetryConsumer, type RetryConsumerHandle } from './agentTaskRetry.ts';
import { ensureEmailOutboxPoller, stopEmailOutboxPoller } from './emailOutbox.ts';
import { startHealthMonitor, stopHealthMonitor } from './healthMonitor.ts';
import { startLifecycleScheduler, stopLifecycleScheduler } from './lifecycle.ts';
import { ensureWebhookRetryPoller, stopWebhookRetryPoller } from './webhookDispatcher.ts';

/**
 * Single-leader election for in-process background loops.
 *
 * Every web instance runs the same server process. Without coordination, each
 * instance would run the webhook retry poller, email outbox poller, agent retry
 * consumer, lifecycle scheduler and health monitor. Those loops are
 * claim-based where possible, but duplicate schedulers/health alerts are not
 * safe once Render runs more than one web instance.
 *
 * Leadership is a session-level PostgreSQL advisory lock held on one
 * checked-out pool client. It is released automatically if the connection
 * dies, so a crashed leader hands off to the next instance on its next poll.
 * The lock client is part of SQL_POOL_MAX (it is not an extra connection), and
 * losing leadership destroys the client rather than returning a possibly
 * still-locked session to the pool.
 */
const LEADER_LOCK_NAMESPACE = 0x54455353; // "TESS"
const LEADER_LOCK_KEY = 0x4c454144; // "LEAD"
const LOCK_ACQUIRE_SQL = 'SELECT pg_try_advisory_lock($1, $2) AS acquired';
const LOCK_RELEASE_SQL = 'SELECT pg_advisory_unlock($1, $2)';
const LOCK_HEARTBEAT_SQL = 'SELECT 1';
const UNLOCK_TIMEOUT_MS = 1_500;
const ATTEMPT_ERROR_LOG_INTERVAL_MS = 60_000;

export interface BackgroundJobsStats {
  electionEnabled: boolean;
  isLeader: boolean;
  jobsRunning: boolean;
  instanceId: string;
  leaderSince: string | null;
}

export interface BackgroundLeaderDeps {
  connect: () => Promise<PoolClient>;
  startJobs: () => void;
  stopJobs: () => void;
  instanceId: string;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
}

export interface BackgroundLeaderController {
  start(): void;
  stop(): Promise<void>;
  stats(): BackgroundJobsStats;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function createBackgroundLeader(deps: BackgroundLeaderDeps): BackgroundLeaderController {
  const logger = deps.logger ?? console;
  const pollIntervalMs = Math.max(10, deps.pollIntervalMs);
  const heartbeatIntervalMs = Math.max(10, deps.heartbeatIntervalMs);

  let started = false;
  let lockClient: PoolClient | null = null;
  let lockErrorHandler: ((err: Error) => void) | null = null;
  let leaderSince: string | null = null;
  let pollTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let heartbeatInFlight = false;
  let inFlight: Promise<void> | null = null;
  let acquiring = false;
  let announcedFollower = false;
  let lastAttemptErrorAt = 0;
  let jobsActive = false;

  const stopJobLoops = (): void => {
    if (!jobsActive) return;
    jobsActive = false;
    try {
      deps.stopJobs();
    } catch (err) {
      logger.error(`[background-leader] failed to stop background jobs: ${errorMessage(err)}`);
    }
  };

  const stopHeartbeat = (): void => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    heartbeatInFlight = false;
  };

  /**
   * Destroy a lock-owning client (never return it to the pool: the server may
   * still consider the session lock held if unlock failed or was interrupted).
   * On a graceful release we first try an explicit unlock so the handoff is
   * immediate; destroying the session is the fallback that guarantees release.
   */
  const releaseLockClient = async (client: PoolClient, tryUnlock: boolean): Promise<void> => {
    if (tryUnlock) {
      try {
        await withTimeout(
          client
            .query(LOCK_RELEASE_SQL, [LEADER_LOCK_NAMESPACE, LEADER_LOCK_KEY])
            .then(() => undefined)
            .catch(() => undefined),
          UNLOCK_TIMEOUT_MS,
        );
      } catch {
        /* unlock is best-effort; destroying the session below releases it */
      }
    }
    try {
      client.release(true);
    } catch {
      /* pool already ended */
    }
  };

  const loseLeadership = (client: PoolClient, reason: string): void => {
    if (lockClient !== client) return;
    lockClient = null;
    leaderSince = null;
    stopHeartbeat();
    if (lockErrorHandler) {
      client.removeListener('error', lockErrorHandler);
      lockErrorHandler = null;
    }
    stopJobLoops();
    logger.warn(
      `[background-leader] lost leadership (${reason}); background jobs stopped, retrying every ${pollIntervalMs}ms`,
    );
    void releaseLockClient(client, false);
  };

  const startHeartbeat = (client: PoolClient): void => {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => {
      if (lockClient !== client || heartbeatInFlight) return;
      heartbeatInFlight = true;
      void client
        .query(LOCK_HEARTBEAT_SQL)
        .then(() => undefined)
        .catch((err) => {
          if (lockClient === client) loseLeadership(client, `heartbeat failed: ${errorMessage(err)}`);
        })
        .finally(() => {
          heartbeatInFlight = false;
        });
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  };

  const tryAcquire = async (): Promise<void> => {
    if (!started || lockClient || acquiring) return;
    acquiring = true;
    let client: PoolClient | null = null;
    let errorHandler: ((err: Error) => void) | null = null;
    try {
      client = await deps.connect();
      const connected = client;
      errorHandler = (err: Error) => {
        logger.error(`[background-leader] lock connection error: ${errorMessage(err)}`);
        if (lockClient === connected) loseLeadership(connected, 'lock connection error');
      };
      connected.on('error', errorHandler);

      const result = await connected.query<{ acquired: boolean }>(LOCK_ACQUIRE_SQL, [
        LEADER_LOCK_NAMESPACE,
        LEADER_LOCK_KEY,
      ]);
      const acquired = Boolean(result.rows[0]?.acquired);

      if (!started) {
        // stop() was called while we were connecting/querying.
        connected.removeListener('error', errorHandler);
        client = null;
        await releaseLockClient(connected, acquired);
        return;
      }

      if (!acquired) {
        connected.removeListener('error', errorHandler);
        client = null;
        connected.release();
        if (!announcedFollower) {
          announcedFollower = true;
          logger.log(
            `[background-leader] not leader (instance=${deps.instanceId}); another instance holds the background-jobs lock; retrying every ${pollIntervalMs}ms`,
          );
        }
        return;
      }

      lockClient = connected;
      lockErrorHandler = errorHandler;
      leaderSince = new Date().toISOString();
      announcedFollower = false;
      // Ownership of the client has moved to lockClient; outer cleanup must not touch it.
      client = null;
      try {
        deps.startJobs();
        jobsActive = true;
      } catch (err) {
        logger.error(`[background-leader] failed to start background jobs: ${errorMessage(err)}`);
        loseLeadership(connected, 'background jobs failed to start');
        return;
      }
      logger.log(
        `[background-leader] acquired background-jobs lock (instance=${deps.instanceId}); background jobs are running on this instance`,
      );
      startHeartbeat(connected);
    } catch (err) {
      if (client) {
        // We cannot know whether the server granted the lock if the acquire
        // query failed mid-flight, so destroy rather than risk returning a
        // locked session to the pool.
        if (errorHandler) client.removeListener('error', errorHandler);
        const failed = client;
        client = null;
        await releaseLockClient(failed, false);
      }
      const now = Date.now();
      if (now - lastAttemptErrorAt >= ATTEMPT_ERROR_LOG_INTERVAL_MS) {
        lastAttemptErrorAt = now;
        logger.warn(
          `[background-leader] leadership attempt failed: ${errorMessage(err)}; retrying every ${pollIntervalMs}ms`,
        );
      }
    } finally {
      acquiring = false;
    }
  };

  const scheduleAcquire = (): void => {
    if (!started || lockClient || acquiring || inFlight) return;
    const attempt = tryAcquire();
    inFlight = attempt;
    void attempt.finally(() => {
      if (inFlight === attempt) inFlight = null;
    });
  };

  const start = (): void => {
    if (started) return;
    started = true;
    pollTimer = setInterval(scheduleAcquire, pollIntervalMs);
    pollTimer.unref?.();
    scheduleAcquire();
  };

  const stop = async (): Promise<void> => {
    started = false;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    stopHeartbeat();
    const client = lockClient;
    lockClient = null;
    leaderSince = null;
    if (client) {
      if (lockErrorHandler) {
        client.removeListener('error', lockErrorHandler);
        lockErrorHandler = null;
      }
      stopJobLoops();
      await releaseLockClient(client, true);
    }
    const pending = inFlight;
    if (pending) await pending.catch(() => undefined);
    // An in-flight acquire cannot start jobs after started=false, but keep the
    // invariant explicit in case future changes add a new path.
    stopJobLoops();
  };

  return {
    start,
    stop,
    stats: () => ({
      electionEnabled: true,
      isLeader: lockClient !== null,
      jobsRunning: jobsActive,
      instanceId: deps.instanceId,
      leaderSince,
    }),
  };
}

// ---------------------------------------------------------------------------
// Process-wide wiring
// ---------------------------------------------------------------------------

let controller: BackgroundLeaderController | null = null;
let localMode = false;
let localJobsRunning = false;
let localLeaderSince: string | null = null;
let retryConsumerHandle: RetryConsumerHandle | null = null;

function defaultInstanceId(): string {
  const explicit = (process.env['BACKGROUND_LEADER_INSTANCE_ID'] || '').trim();
  if (explicit) return explicit;
  const host = (process.env['RENDER_INSTANCE_ID'] || process.env['HOSTNAME'] || os.hostname()).trim();
  return `${host}:${process.pid}`;
}

function startBackgroundJobLoops(): void {
  if (localJobsRunning) return;
  localJobsRunning = true;
  try {
    ensureWebhookRetryPoller();
    ensureEmailOutboxPoller();
    retryConsumerHandle = startRetryConsumer();
    startLifecycleScheduler();
    startHealthMonitor();
  } catch (err) {
    stopBackgroundJobLoops();
    throw err;
  }
}

function stopBackgroundJobLoops(): void {
  if (!localJobsRunning) return;
  localJobsRunning = false;
  try { stopHealthMonitor(); } catch { /* best effort */ }
  try { stopLifecycleScheduler(); } catch { /* best effort */ }
  try { retryConsumerHandle?.stop(); } catch { /* best effort */ }
  retryConsumerHandle = null;
  try { stopEmailOutboxPoller(); } catch { /* best effort */ }
  try { stopWebhookRetryPoller(); } catch { /* best effort */ }
}

export function backgroundLeaderElectionEnabled(): boolean {
  const raw = (process.env['BACKGROUND_JOBS_LEADER_ELECTION'] || '').trim().toLowerCase();
  return !(raw === 'false' || raw === '0' || raw === 'off' || raw === 'no');
}

/**
 * Start the background-job coordinator. With leader election enabled (default),
 * the loops start only after this process acquires the advisory lock. Set
 * BACKGROUND_JOBS_LEADER_ELECTION=false only for a single-process deployment
 * or tests that deliberately need local loops without a database lock.
 */
export function startBackgroundLeader(): void {
  if (controller || localMode || localJobsRunning) return;
  if (!backgroundLeaderElectionEnabled()) {
    localMode = true;
    try {
      startBackgroundJobLoops();
      localLeaderSince = new Date().toISOString();
    } catch (err) {
      localMode = false;
      localLeaderSince = null;
      throw err;
    }
    console.log(
      `[background-leader] leader election disabled; running background jobs on this instance (instance=${defaultInstanceId()})`,
    );
    return;
  }
  const pollMs = readBoundedIntEnv('BACKGROUND_LEADER_POLL_INTERVAL_MS', 10_000, 1_000, 300_000);
  const heartbeatMs = readBoundedIntEnv('BACKGROUND_LEADER_HEARTBEAT_MS', 10_000, 1_000, 120_000);
  controller = createBackgroundLeader({
    connect: () => pool.connect(),
    startJobs: startBackgroundJobLoops,
    stopJobs: stopBackgroundJobLoops,
    instanceId: defaultInstanceId(),
    pollIntervalMs: pollMs,
    heartbeatIntervalMs: heartbeatMs,
  });
  controller.start();
}

export async function stopBackgroundLeader(): Promise<void> {
  const active = controller;
  controller = null;
  if (active) {
    try {
      await active.stop();
    } catch (err) {
      console.error(`[background-leader] stop failed: ${errorMessage(err)}`);
    }
  }
  stopBackgroundJobLoops();
  localMode = false;
  localLeaderSince = null;
}

export function backgroundLeaderStats(): BackgroundJobsStats {
  if (controller) return controller.stats();
  if (localMode) {
    return {
      electionEnabled: false,
      isLeader: true,
      jobsRunning: localJobsRunning,
      instanceId: defaultInstanceId(),
      leaderSince: localLeaderSince,
    };
  }
  return {
    electionEnabled: backgroundLeaderElectionEnabled(),
    isLeader: false,
    jobsRunning: localJobsRunning,
    instanceId: defaultInstanceId(),
    leaderSince: null,
  };
}
