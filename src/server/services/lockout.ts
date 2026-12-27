// Per-account brute-force lockout shared by sign-in, MFA code checks and passkey
// sign-in. Failures are counted per account identifier; after MAX failures the
// account is locked for LOCKOUT_MS (sliding window), independent of client IP.

const MAX_FAILURES = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;

interface FailureRecord {
  failures: number;
  windowStart: number;
  lockedUntil: number;
}

const records = new Map<string, FailureRecord>();

function recordFor(key: string, now: number): FailureRecord {
  let rec = records.get(key);
  if (!rec || now - rec.windowStart > WINDOW_MS) {
    rec = { failures: 0, windowStart: now, lockedUntil: 0 };
    records.set(key, rec);
  }
  return rec;
}

export function isLocked(key: string, now = Date.now()): boolean {
  const rec = records.get(key);
  if (!rec) return false;
  if (rec.lockedUntil > now) return true;
  if (now - rec.windowStart > WINDOW_MS) return false;
  return false;
}

export function recordFailure(key: string, now = Date.now()): number {
  const rec = recordFor(key, now);
  rec.failures += 1;
  if (rec.failures >= MAX_FAILURES) rec.lockedUntil = now + LOCKOUT_MS;
  return rec.failures;
}

export function resetFailures(key: string): void {
  records.delete(key);
}

export function lockoutRemainingMs(key: string, now = Date.now()): number {
  const rec = records.get(key);
  if (!rec || rec.lockedUntil <= now) return 0;
  return rec.lockedUntil - now;
}
