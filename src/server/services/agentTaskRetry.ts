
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
import { db as defaultDb, pool, withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { appendAuditEvent } from './audit.ts';
import { pushNotification } from './notifications.ts';
import { sendOpsNotificationEmail, supportOpsEmail } from './email.ts';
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

export type TaskExecutor = (task: TaskSnapshot, signal?: AbortSignal) => Promise<TaskAttemptOutcome> | TaskAttemptOutcome;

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
): Promise<Array<{ id: string; taskId: string; attempt: number; isDemo: boolean; nextAttemptAt: Date | null }>> {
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
      nextAttemptAt: s.agentTaskRetries.nextAttemptAt,
    });
  return claimed;
}

async function releaseLease(db: typeof defaultDb, id: string): Promise<void> {
  // Back off one poll interval instead of making the row due immediately: an
  // immediate nextAttemptAt=now would re-claim the row on the very next pass
  // and release it again every pass (hot reclaim busy loop) while the task
  // stays in-flight or not redispatchable.
  await db
    .update(s.agentTaskRetries)
    .set({ nextAttemptAt: new Date(Date.now() + pollIntervalMs()), updatedAt: new Date() })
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
  const controller = new AbortController();
  const timeoutFallback = new Promise<TaskAttemptOutcome>((resolve) => {
    timer = setTimeout(() => {
      // Signal the executor to stop cooperating work; without this a timed-out
      // attempt keeps mutating state after its retry has been scheduled.
      controller.abort();
      resolve({ ok: false, error: `attempt timed out after ${timeoutMs}ms` });
    }, timeoutMs);
  });
  try {
    const execution = Promise.resolve().then(() => executor(task, controller.signal));
    // A raced-out executor may reject after the timeout wins; swallow it here
    // so it can never surface as an unhandled rejection.
    execution.catch(() => undefined);
    const outcome = await Promise.race([execution, timeoutFallback]);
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
  // Founder/ops always get the dead-letter notice: a task owner who prefers no email
  // (or has no user row at all) must never hide an operator-visible failure, so this
  // runs regardless of userPrefersNoEmail.
  try {
    await sendOpsNotificationEmail(
      supportOpsEmail(),
      `Agent task dead-lettered after ${attempts} attempts`,
      task.id,
      [
        ['Task', task.id],
        ['Task type', task.taskType],
        ['Attempts', String(attempts)],
        ['Last error', lastError.slice(0, 300)],
      ],
      `Agent task ${task.id} (${task.taskType}) stopped retrying after ${attempts} attempts; last error: ${lastError.slice(0, 200)}.`,
    );
  } catch (err) {
    console.error('Dead-letter ops notification failed:', err instanceof Error ? err.message : err);
  }
}

// Watchdog bookkeeping for agent_tasks stuck 'running': first pass that skips the task
// as in-flight records firstStuckAt; once stuck longer than the lease timeout the task is
// reset to failed (redispatchable) so its retries proceed instead of stalling forever.
const stuckRunningSince = new Map<string, number>();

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
      stuckRunningSince.delete(row.taskId);
      await settle(db, row.id, 'recovered', { nextAttemptAt: null });
      result.recovered.push(row.taskId);
      continue;
    }

    // Idempotent re-delivery: check task status BEFORE acting. A task that already settled
    // (completed / cancelled / denied) must never execute again.
    if (isTaskTerminal(task.status)) {
      stuckRunningSince.delete(task.id);
      await settle(db, row.id, 'recovered', { nextAttemptAt: null });
      result.skippedTerminalTask += 1;
      result.recovered.push(task.id);
      continue;
    }
    if (isTaskInFlight(task.status)) {
      // Another executor owns the task right now; re-lease and try again next pass.
      // Watchdog: a task stuck 'running' never times out to retryable on its own,
      // so its retries stall forever. Once the task has been in-flight across
      // passes longer than the lease timeout, reset it to failed (retryable) so
      // the retry proceeds.
      const firstStuckAt = stuckRunningSince.get(task.id);
      const stuckMs = firstStuckAt === undefined ? 0 : nowFn().getTime() - firstStuckAt;
      if (stuckMs >= leaseMs()) {
        stuckRunningSince.delete(task.id);
        await db
          .update(s.agentTasks)
          .set({ status: 'failed' })
          .where(eq(s.agentTasks.id, task.id));
        await releaseLease(db, row.id);
        continue;
      }
      if (firstStuckAt === undefined) stuckRunningSince.set(task.id, nowFn().getTime());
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
 * pass therefore runs on the dedicated admin connection via withSystemDb (separate
 * credentials, never platform_admin membership on the app role).
 */
async function runBypassRetryPass(opts: RetryConsumerOptions = {}): Promise<void> {
  // System pass on the dedicated admin connection (see withSystemDb): the app role no
  // longer carries platform_admin membership, so the wrapper-only SET ROLE is gone.
  await withSystemDb(async (sysDb) => {
    await runRetryPass({
      ...opts,
      db: sysDb,
      audit: ((params: Parameters<typeof appendAuditEvent>[0]) => appendAuditEvent(params, sysDb)) as typeof appendAuditEvent,
      notify: ((userId: string, organizationId: string, title: string, body: string, kind?: string) =>
        pushNotification(userId, organizationId, title, body, kind ?? 'info', sysDb)) as typeof pushNotification,
    });
  });
}

export function startRetryConsumer(opts: RetryConsumerOptions = {}): RetryConsumerHandle {
  if (process.env['AGENT_TASK_RETRY_CONSUMER_ENABLED'] === 'false') return noopHandle();
  // R3-E-01: without a real re-dispatch executor the default one always fails.
  // Do not run a consumer that can only churn rows into dead-letter; callers
  // must pass an executor for a task type that can actually be re-dispatched.
  if (!opts.executor) return noopHandle();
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
