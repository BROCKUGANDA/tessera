
/**
 * Bounded retry + dead-letter policy for agent task re-delivery.
 *
 * Pure helpers: no database, no I/O, safe to unit-test with node:test.
 *
 * Lifecycle of one staging row (agent_task_retries):
 *   pending  -> retrying (consumer claims a due row) -> recovered (handler ok / task already terminal)
 *                                                   -> retrying again (failure, retry scheduled)
 *                                                   -> dead_lettered (failure at max attempts)
 *
 * `attempt` is the ordinal of the attempt being dispatched. A fresh pending row is attempt 1.
 * After a failed attempt k < max the row is rescheduled as attempt k + 1 with an exponential
 * backoff delay; after attempt k === max it dead-letters with lastError captured.
 */

export const RETRY_STAGING_STATUSES = ['pending', 'retrying', 'dead_lettered', 'recovered'] as const;
export type RetryStagingStatus = (typeof RETRY_STAGING_STATUSES)[number];

export const TERMINAL_STAGING_STATUSES: readonly RetryStagingStatus[] = ['dead_lettered', 'recovered'];

/** agent_tasks.status values that mean "another execution already settled this task". */
export const TERMINAL_TASK_STATUSES = ['completed', 'cancelled', 'denied'] as const;
export type TerminalTaskStatus = (typeof TERMINAL_TASK_STATUSES)[number];

/** agent_tasks.status values that are safe to re-dispatch. */
export const REDISPATCHABLE_TASK_STATUSES = ['queued', 'failed'] as const;
export type RedispatchableTaskStatus = (typeof REDISPATCHABLE_TASK_STATUSES)[number];

export const IN_FLIGHT_TASK_STATUSES = ['running'] as const;

const DEFAULT_DELAYS_MS = [30_000, 120_000, 600_000]; // 30s / 2m / 10m
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_TIMEOUT_MS = 30_000;

export function retryDelaysMs(): number[] {
  const raw = (process.env['AGENT_TASK_RETRY_DELAYS_MS'] || '').trim();
  if (!raw) return [...DEFAULT_DELAYS_MS];
  const parsed = raw
    .split(',')
    .map((part) => {
      const value = Number(part.trim());
      return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
    })
    .filter((value) => value >= 0);
  return parsed.length > 0 ? parsed : [...DEFAULT_DELAYS_MS];
}

export function maxAttempts(): number {
  const raw = Number(process.env['AGENT_TASK_MAX_ATTEMPTS']);
  if (!Number.isFinite(raw)) return DEFAULT_MAX_ATTEMPTS;
  return Math.max(1, Math.min(10, Math.floor(raw)));
}

/**
 * Delay applied before `attempt` runs (attempt >= 2). attempt 1 starts immediately.
 * delays[0] = 30s before attempt 2, delays[1] = 2m before attempt 3, delays[2] = 10m before attempt 4.
 */
export function delayBeforeAttemptMs(attempt: number): number {
  if (attempt <= 1) return 0;
  const delays = retryDelaysMs();
  const index = Math.max(0, attempt - 2);
  return delays[Math.min(index, delays.length - 1)] ?? 0;
}

export function nextAttemptAt(now: Date, attempt: number): Date {
  return new Date(now.getTime() + delayBeforeAttemptMs(attempt));
}

/** Env timeout for one attempt of `taskType`; per-type override wins over the default. */
export function timeoutMsFor(taskType: string): number {
  const slug = String(taskType ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
  const perType = process.env[`AGENT_TASK_TIMEOUT_MS__${slug}`];
  if (perType !== undefined && perType.trim() !== '') {
    const value = Number(perType);
    if (Number.isFinite(value) && value > 0) return Math.floor(value);
  }
  const fallback = Number(process.env['AGENT_TASK_TIMEOUT_MS']);
  if (Number.isFinite(fallback) && fallback > 0) return Math.floor(fallback);
  return DEFAULT_TIMEOUT_MS;
}

export function isTerminalStagingStatus(status: string): boolean {
  return (TERMINAL_STAGING_STATUSES as readonly string[]).includes(status);
}

export function isTaskRedispatchable(status: string): boolean {
  return (REDISPATCHABLE_TASK_STATUSES as readonly string[]).includes(status);
}

export function isTaskInFlight(status: string): boolean {
  return (IN_FLIGHT_TASK_STATUSES as readonly string[]).includes(status);
}

export function isTaskTerminal(status: string): status is TerminalTaskStatus {
  return (TERMINAL_TASK_STATUSES as readonly string[]).includes(status);
}

/** True when a failed attempt k (1-based) still has retry budget left. */
export function shouldScheduleRetry(attempt: number): boolean {
  return attempt < maxAttempts();
}
