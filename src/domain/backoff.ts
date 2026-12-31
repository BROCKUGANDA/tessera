/** 1-based attempt backoff with optional full jitter. */
export function backoffDelayMs(attempt: number, baseMs = 250, maxMs = 4000, jitter = true): number {
  const normalizedAttempt = Math.max(1, Math.floor(attempt));
  const cap = Math.min(maxMs, baseMs * 2 ** Math.max(0, normalizedAttempt - 1));
  if (!jitter) return Math.max(0, Math.floor(cap));
  return Math.max(0, Math.floor(Math.random() * cap));
}
