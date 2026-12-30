import crypto from 'node:crypto';
import { pool } from '../../db/index.ts';

// Short-lived signed challenge issued after a correct password/SSO step when the
// account has TOTP MFA enabled. The challenge proves the first factor only; a
// valid TOTP code is still required before a session JWT is minted.

export interface MfaChallengeClaims {
  sub: string;
  exp: number;
  jti: string;
}

function deriveKeyFrom(secret: string): Buffer {
  return crypto.createHash('sha256').update(`${secret}:mfa-challenge`).digest();
}

function deriveKey(): Buffer | null {
  const secret = (process.env['SESSION_SECRET'] || '').trim();
  if (!secret) return null;
  return deriveKeyFrom(secret);
}

function derivePreviousKey(): Buffer | null {
  const secret = (process.env['SESSION_SECRET_PREVIOUS'] || '').trim();
  if (!secret) return null;
  return deriveKeyFrom(secret);
}

export function mintMfaChallenge(userId: string, ttlSeconds = 300): string | null {
  const key = deriveKey();
  if (!key) return null;
  const claims: MfaChallengeClaims = {
    sub: userId,
    exp: Date.now() + ttlSeconds * 1000,
    jti: crypto.randomBytes(12).toString('base64url'),
  };
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyMfaChallenge(token: string): MfaChallengeClaims | null {
  const key = deriveKey();
  if (!key) return null;
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const a = Buffer.from(sig, 'utf8');
  const keys = [key];
  const previous = derivePreviousKey();
  if (previous) keys.push(previous);
  const valid = keys.some((candidate) => {
    const b = Buffer.from(crypto.createHmac('sha256', candidate).update(payload).digest('base64url'), 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
  if (!valid) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as MfaChallengeClaims;
    if (!claims || typeof claims.sub !== 'string' || typeof claims.exp !== 'number' || typeof claims.jti !== 'string') {
      return null;
    }
    if (claims.exp <= Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

// Shared consumed-challenge registry (CR-012). The unique jti row makes
// consumption atomic across instances; expired rows are swept by the lifecycle
// maintenance job.
export async function consumeMfaChallenge(claims: MfaChallengeClaims): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO mfa_challenge_consumed (jti, expires_at)
     VALUES ($1, $2)
     ON CONFLICT (jti) DO NOTHING`,
    [claims.jti, new Date(claims.exp)],
  );
  return (rowCount ?? 0) > 0;
}

// Tracks the last accepted TOTP step per user so a code cannot be replayed
// within the +/- clock-skew window. A single-row watermark is updated atomically
// and only moves forward (or after the old watermark expires).
export async function consumeTotpStep(userId: string, matchedStep: number): Promise<boolean> {
  const expiresAt = new Date((matchedStep + 2) * 30_000);
  const { rowCount } = await pool.query(
    `INSERT INTO totp_step_watermarks (user_id, last_step, expires_at, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (user_id) DO UPDATE
       SET last_step = EXCLUDED.last_step,
           expires_at = EXCLUDED.expires_at,
           updated_at = now()
     WHERE totp_step_watermarks.expires_at < now()
        OR totp_step_watermarks.last_step < EXCLUDED.last_step`,
    [userId, matchedStep, expiresAt],
  );
  return (rowCount ?? 0) > 0;
}
