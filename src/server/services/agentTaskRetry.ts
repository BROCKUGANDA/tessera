
/**
 * Bounded retry + dead-letter consumer for agent task re-delivery.
 *
 * Wired against the staging table `agent_task_retries` (FK agent_tasks.id ON DELETE CASCADE).
 * One pass claims every due staging row, re-dispatches the underlying agent task through the
 * injected executor, and drives the bounded lifecycle:
 *
 *   pending -> retrying (claimed) -> recovered on success
 *                               -> retrying again on failure while attempts < cap
 *                               -> dead_lettered at cap with lastError captured
 *
 * Idempotency: a row is claimed with one atomic UPDATE (status + lease), so concurrent
 * consumers cannot claim it twice, and before every execution the consumer re-reads
 * agent_tasks.status ("check task status before acting") and skips execution when the task
 * already settled - re-delivery can never double-execute.
 */
import crypto from 'node:crypto';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { db as defaultDb, pool } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { appendAuditEvent } from './audit.ts';
import { pushNotification } from './notifications.ts';
import {
  isTaskInFlight,
  isTaskRedispatchable,
  isTaskTerminal,
  maxAttempts,
  nextAttemptAt,
  shouldScheduleRetry,
  timeoutMsFor,
} from '../../domain/agentTaskRetryPolicy.ts';

export interface TaskSnapshot {
  id: string;
  organizationId: string;
  agentId: string;
  userId: string | null;
  traceId: string;
  taskType: string;
  status: string;
  isDemo: boolean;
}

export interface TaskAttemptOutcome {
  ok: boolean;
  error?: string;
}

export type TaskExecutor = (task: TaskSnapshot) => Promise<TaskAttemptOutcome> | TaskAttemptOutcome;

export interface RetryConsumerOptions {
  db?: typeof defaultDb;
  executor?: TaskExecutor;
  now?: () => Date;
  audit?: typeof appendAuditEvent;
  notify?: (userId: string, organizationId: string, title: string, body: string, kind?: string) => Promise<void>;
  sendEmail?: (to: string, taskId: string, error: string) => Promise<boolean>;
}

export interface RetryPassResult {
  claimed: number;
  executed: number;
  skippedTerminalTask: number;
  skippedInFlight: number;
  skippedOther: number;
  recovered: string[];
  deadLettered: string[];
  failures: Array<{ taskId: string; attempt: number; error: string }>;
}

function leaseMs(): number {
  const raw = Number(process.env['AGENT_TASK_RETRY_LEASE_MS'] || 30000);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 30000;
}

function pollIntervalMs(): number {
  const raw = Number(process.env['AGENT_TASK_RETRY_POLL_INTERVAL_MS'] || 15000);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 15000;
}

function batchSize(): number {
  const raw = Number(process.env['AGENT_TASK_RETRY_BATCH'] || 20);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 20;
}

function stagingId(): string {
  return `rt_${crypto.randomBytes(8).toString('hex')}`;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || 'unknown error';
  return String(err);
}

function sliceError(error: string): string {
  return String(error ?? '').slice(0, 2000);
}

/** Default executor: no re-dispatch handler is wired yet, so the attempt fails retryably. */
export async function defaultTaskExecutor(task: TaskSnapshot): Promise<TaskAttemptOutcome> {
  return {
    ok: false,
    error: `redispatch executor not wired for task_type=${task.taskType} (task ${task.id})`,
  };
}

function resolveDefaults(opts: RetryConsumerOptions = {}) {
  return {
    db: opts.db ?? defaultDb,
    executor: opts.executor ?? defaultTaskExecutor,
    now: opts.now ?? (() => new Date()),
    audit: opts.audit ?? appendAuditEvent,
    notify: opts.notify ?? pushNotification,
    sendEmail:
      opts.sendEmail ??
      (async (to: string, taskId: string, error: string) => {
        try {
          const email = await import('./email.ts');
          return email.sendTaskDeadLetterEmail(to, taskId, error);
        } catch {
          return false;
        }
      }),
  };
}

async function loadTask(db: typeof defaultDb, taskId: string): Promise<TaskSnapshot | null> {
  const rows = await db
    .select({
      id: s.agentTasks.id,
      organizationId: s.agentTasks.organizationId,
      agentId: s.agentTasks.agentId,
      userId: s.agentTasks.userId,
      traceId: s.agentTasks.traceId,
      taskType: s.agentTasks.taskType,
      status: s.agentTasks.status,
      isDemo: s.agentTasks.isDemo,
    })
    .from(s.agentTasks)
    .where(eq(s.agentTasks.id, taskId))
    .limit(1);
  return rows[0] ?? null;
}

/** Create (or refresh) the single active staging row for a failed task. */
export async function stageTaskRetry(
  taskId: string,
  error: string,
  opts: RetryConsumerOptions = {},
): Promise<{ id: string; taskId: string } | null> {
  const { db } = resolveDefaults(opts);
  const task = await loadTask(db, taskId);
  if (!task) return null;
  const existing = await db
    .select({ id: s.agentTaskRetries.id })
    .from(s.agentTaskRetries)
    .where(
      and(
        eq(s.agentTaskRetries.taskId, taskId),
        inArray(s.agentTaskRetries.status, ['pending', 'retrying']),
      ),
    )
    .limit(1);
  if (existing[0]) {
    await db
      .update(s.agentTaskRetries)
      .set({ lastError: sliceError(error), updatedAt: new Date() })
      .where(eq(s.agentTaskRetries.id, existing[0].id));
    return { id: existing[0].id, taskId };
  }
  const id = stagingId();
  await db.insert(s.agentTaskRetries).values({
    id,
    taskId,
    attempt: 1,
    status: 'pending',
    lastError: sliceError(error),
    nextAttemptAt: null,
    isDemo: task.isDemo,
  });
  return { id, taskId };
}

async function claimDueRows(
  db: typeof defaultDb,
  now: Date,
  limit: number,
): Promise<Array<{ id: string; taskId: string; attempt: number; isDemo: boolean }>> {
  const due = or(isNull(s.agentTaskRetries.nextAttemptAt), lte(s.agentTaskRetries.nextAttemptAt, now));
  const candidates = await db
    .select({ id: s.agentTaskRetries.id })
    .from(s.agentTaskRetries)
    .where(and(inArray(s.agentTaskRetries.status, ['pending', 'retrying']), due))
    .orderBy(sql`${s.agentTaskRetries.nextAttemptAt} ASC NULLS FIRST`, s.agentTaskRetries.createdAt)
    .limit(limit);
  if (candidates.length === 0) return [];
  const leaseUntil = new Date(now.getTime() + leaseMs());
  const claimed = await db
    .update(s.agentTaskRetries)
    .set({ status: 'retrying', nextAttemptAt: leaseUntil, updatedAt: new Date() })
    .where(
      and(
        inArray(
          s.agentTaskRetries.id,
          candidates.map((c) => c.id),
        ),
        inArray(s.agentTaskRetries.status, ['pending', 'retrying']),
        due,
      ),
    )
    .returning({
      id: s.agentTaskRetries.id,
      taskId: s.agentTaskRetries.taskId,
      attempt: s.agentTaskRetries.attempt,
      isDemo: s.agentTaskRetries.isDemo,
    });
  return claimed;
}

async function releaseLease(db: typeof defaultDb, id: string): Promise<void> {
  await db
    .update(s.agentTaskRetries)
    .set({ nextAttemptAt: new Date(), updatedAt: new Date() })
    .where(eq(s.agentTaskRetries.id, id));
}

async function settle(
  db: typeof defaultDb,
  id: string,
  status: 'pending' | 'retrying' | 'dead_lettered' | 'recovered',
  changes: { attempt?: number | null; lastError?: string | null; nextAttemptAt?: Date | null },
): Promise<void> {
  const set: Record<string, unknown> = { status, updatedAt: new Date() };
  if (changes.attempt !== undefined) set.attempt = changes.attempt;
  if (changes.lastError !== undefined) set.lastError = changes.lastError;
  if (changes.nextAttemptAt !== undefined) set.nextAttemptAt = changes.nextAttemptAt;
  await db.update(s.agentTaskRetries).set(set).where(eq(s.agentTaskRetries.id, id));
}

async function executeAttempt(
  executor: TaskExecutor,
  task: TaskSnapshot,
  timeoutMs: number,
): Promise<TaskAttemptOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutFallback = new Promise<TaskAttemptOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, error: `attempt timed out after ${timeoutMs}ms` }),
      timeoutMs,
    );
  });
  try {
    const outcome = await Promise.race([Promise.resolve(executor(task)), timeoutFallback]);
    return outcome ?? { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function userPrefersNoEmail(db: typeof defaultDb, userId: string): Promise<boolean> {
  const rows = await db
    .select()
    .from(s.notificationPreferences)
    .where(eq(s.notificationPreferences.userId, userId))
    .limit(1);
  const prefs = rows[0];
  if (!prefs) return false;
  // Every notification channel off means this user prefers no email at all.
  return (
    !prefs.introProposals &&
    !prefs.mutualReveals &&
    !prefs.connectorRequests &&
    !prefs.weeklyDigest &&
    !prefs.agentSecurityAlerts
  );
}

async function notifyDeadLetter(
  db: typeof defaultDb,
  task: TaskSnapshot,
  attempts: number,
  lastError: string,
  notify: (userId: string, organizationId: string, title: string, body: string, kind?: string) => Promise<void>,
  sendEmail: (to: string, taskId: string, error: string) => Promise<boolean>,
): Promise<void> {
  const title = 'Agent task dead-lettered';
  const body = `Task ${task.id} stopped retrying after ${attempts} attempts. Last error: ${lastError.slice(0, 200)}`;
  if (task.userId) {
    try {
      await notify(task.userId, task.organizationId, title, body, 'system');
    } catch {
      // In-app notification is best-effort; never block dead-lettering.
    }
    try {
      const wantsEmail = !(await userPrefersNoEmail(db, task.userId));
      if (wantsEmail) {
        const userRows = await db
          .select({ email: s.users.email })
          .from(s.users)
          .where(eq(s.users.id, task.userId))
          .limit(1);
        const to = userRows[0]?.email;
        if (to) await sendEmail(to, task.id, lastError);
      }
    } catch {
      // Email is best-effort; respects prefers-no-email above the send.
    }
  }
}

export async function runRetryPass(opts: RetryConsumerOptions = {}): Promise<RetryPassResult> {
  const { db, executor, now: nowFn, audit, notify, sendEmail } = resolveDefaults(opts);
  const result: RetryPassResult = {
    claimed: 0,
    executed: 0,
    skippedTerminalTask: 0,
    skippedInFlight: 0,
    skippedOther: 0,
    recovered: [],
    deadLettered: [],
    failures: [],
  };
  const claimed = await claimDueRows(db, nowFn(), batchSize());
  result.claimed = claimed.length;

  const seenTasks = new Set<string>();
  for (const row of claimed) {
    if (seenTasks.has(row.taskId)) {
      // One staging row per task per pass: re-lease duplicates so they stay re-deliverable.
      await releaseLease(db, row.id);
      continue;
    }
    seenTasks.add(row.taskId);

    const task = await loadTask(db, row.taskId);
    if (!task) {
      await settle(db, row.id, 'recovered', { nextAttemptAt: null });
      result.recovered.push(row.taskId);
      continue;
    }

    // Idempotent re-delivery: check task status BEFORE acting. A task that already settled
    // (completed / cancelled / denied) must never execute again.
    if (isTaskTerminal(task.status)) {
      await settle(db, row.id, 'recovered', { nextAttemptAt: null });
      result.skippedTerminalTask += 1;
      result.recovered.push(task.id);
      continue;
    }
    if (isTaskInFlight(task.status)) {
      // Another executor owns the task right now; re-lease and try again next pass.
      await releaseLease(db, row.id);
      result.skippedInFlight += 1;
      continue;
    }
    if (!isTaskRedispatchable(task.status)) {
      await releaseLease(db, row.id);
      result.skippedOther += 1;
      continue;
    }

    result.executed += 1;
    const timeoutMs = timeoutMsFor(task.taskType);
    const outcome = await executeAttempt(executor, task, timeoutMs);
    if (outcome.ok) {
      await settle(db, row.id, 'recovered', { nextAttemptAt: null });
      result.recovered.push(task.id);
      continue;
    }

    const error = sliceError(outcome.error || 'unknown error');
    result.failures.push({ taskId: task.id, attempt: row.attempt, error });
    if (shouldScheduleRetry(row.attempt)) {
      const nextAttempt = nextAttemptAt(new Date(), row.attempt + 1);
      await settle(db, row.id, 'retrying', {
        attempt: row.attempt + 1,
        lastError: error,
        nextAttemptAt: nextAttempt,
      });
      try {
        await audit({
          organizationId: task.organizationId,
          actorUserId: task.userId,
          actorLabel: 'Tessera Task Retry Service',
          action: 'agent.task_retried',
          resourceType: 'agent_task',
          resourceId: task.id,
          outcome: 'allowed',
          summary: `Retry ${row.attempt + 1}/${maxAttempts()} scheduled for agent task ${task.id} (${task.taskType}) after failure: ${error.slice(0, 160)}`,
          correlationId: task.traceId || undefined,
          isDemo: row.isDemo || task.isDemo,
        });
      } catch {
        // Audit is best-effort; the retry transition itself already landed.
      }
      continue;
    }

    await settle(db, row.id, 'dead_lettered', { lastError: error, nextAttemptAt: null });
    result.deadLettered.push(task.id);
    try {
      await audit({
        organizationId: task.organizationId,
        actorUserId: task.userId,
        actorLabel: 'Tessera Task Retry Service',
        action: 'agent.task_dead_lettered',
        resourceType: 'agent_task',
        resourceId: task.id,
        outcome: 'error',
        summary: `Agent task ${task.id} (${task.taskType}) dead-lettered after ${row.attempt} attempts; last error: ${error.slice(0, 160)}`,
        correlationId: task.traceId || undefined,
        isDemo: row.isDemo || task.isDemo,
      });
    } catch {
      // Audit is best-effort; dead-letter transition already landed.
    }
    await notifyDeadLetter(db, task, row.attempt, error, notify, sendEmail);
  }
  return result;
}

export interface RetryConsumerHandle {
  stop(): void;
  running: boolean;
}

function noopHandle(): RetryConsumerHandle {
  return { stop: () => {}, running: false };
}

/**
 * Background passes run outside request contexts: under a least-privilege runtime
 * the shared pool would fail closed (RLS tenant policies, unset tenant GUC). Each
 * pass therefore runs on its own checked-out client under the wrapper-only
 * platform_admin bypass role, reset and released afterwards so no pooled borrower
 * inherits it.
 */
let platformRoleWarned = false;

async function runBypassRetryPass(opts: RetryConsumerOptions = {}): Promise<void> {
  const client = await pool.connect();
  try {
    try {
      await client.query('SET ROLE platform_admin');
    } catch (roleErr) {
      if (!platformRoleWarned) {
        platformRoleWarned = true;
        console.error('[retry-consumer] platform_admin role missing on this database; retry pass skipped until scripts/apply-rls.mjs (preDeployCommand) creates it. Run scripts/db-pre-deploy.mjs or apply-rls.mjs as database admin.');
      }
      return;
    }
    const bypassDb = drizzle(client, { schema: s });
    await runRetryPass({
      ...opts,
      db: bypassDb,
      audit: ((params: Parameters<typeof appendAuditEvent>[0]) => appendAuditEvent(params, bypassDb)) as typeof appendAuditEvent,
      notify: ((userId: string, organizationId: string, title: string, body: string, kind?: string) =>
        pushNotification(userId, organizationId, title, body, kind ?? 'info', bypassDb)) as typeof pushNotification,
    });
  } finally {
    try {
      await client.query('RESET ROLE');
    } catch {
      /* client already gone */
    }
    try {
      client.release();
    } catch {
      /* pool already gone */
    }
  }
}

export function startRetryConsumer(opts: RetryConsumerOptions = {}): RetryConsumerHandle {
  if (process.env['AGENT_TASK_RETRY_CONSUMER_ENABLED'] === 'false') return noopHandle();
  let stopped = false;
  const tick = () => {
    runBypassRetryPass(opts).catch((err) => {
      console.error('Agent task retry consumer pass failed:', errorMessage(err));
    });
  };
  tick();
  const timer = setInterval(tick, pollIntervalMs());
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    get running() {
      return stopped === false;
    },
  };
}
