import crypto from 'node:crypto';
import { pool } from '../../db/index.ts';

// Per-account brute-force lockout shared by sign-in, MFA code checks and passkey
// sign-in. Failures are counted per account identifier; after MAX failures the
// account is locked for LOCKOUT_MS (sliding window), independent of client IP.
// State is PostgreSQL-backed so restarts and replicas share the same counter
// (CR-012). Keys are hashed; raw emails/user ids are never stored.

const MAX_FAILURES = 5;
const LOCKOUT_SECONDS = 15 * 60;
const WINDOW_SECONDS = 15 * 60;

function hashKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

export async function isLocked(key: string, now = Date.now()): Promise<boolean> {
  const { rows } = await pool.query<{ locked_until: Date | null }>(
    'SELECT locked_until FROM auth_lockout_records WHERE key_hash = $1',
    [hashKey(key)],
  );
  const lockedUntil = rows[0]?.locked_until ? new Date(rows[0].locked_until).getTime() : 0;
  return lockedUntil > now;
}

export async function recordFailure(key: string, now = Date.now()): Promise<number> {
  const { rows } = await pool.query<{ failures: number }>(
    'SELECT failures FROM record_auth_lockout_failure($1, $2, $3, $4, $5)',
    [hashKey(key), new Date(now), WINDOW_SECONDS, MAX_FAILURES, LOCKOUT_SECONDS],
  );
  return Number(rows[0]?.failures ?? 1);
}

export async function resetFailures(key: string): Promise<void> {
  await pool.query('DELETE FROM auth_lockout_records WHERE key_hash = $1', [hashKey(key)]);
}

export async function lockoutRemainingMs(key: string, now = Date.now()): Promise<number> {
  const { rows } = await pool.query<{ locked_until: Date | null }>(
    'SELECT locked_until FROM auth_lockout_records WHERE key_hash = $1',
    [hashKey(key)],
  );
  const lockedUntil = rows[0]?.locked_until ? new Date(rows[0].locked_until).getTime() : 0;
  return Math.max(0, lockedUntil - now);
}
