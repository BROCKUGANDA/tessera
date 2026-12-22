import crypto from 'node:crypto';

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

// Single-process consumed-challenge registry (single-instance deployment today;
// before any multi-instance rollout this must move to a shared store - see
// docs/commercial-readiness/LAUNCH_DEPENDENCIES.md CHALLENGE_STORE seam).
const consumed = new Map<string, number>();

export function consumeMfaChallenge(claims: MfaChallengeClaims): boolean {
  const now = Date.now();
  for (const [jti, exp] of consumed) {
    if (exp <= now) consumed.delete(jti);
  }
  if (consumed.has(claims.jti)) return false;
  consumed.set(claims.jti, claims.exp);
  if (consumed.size > 5000) {
    const oldest = consumed.keys().next().value;
    if (oldest !== undefined) consumed.delete(oldest);
  }
  return true;
}

// Tracks the last accepted TOTP step per user so a code cannot be replayed
// within the +/- clock-skew window.
const lastTotpStep = new Map<string, number>();

export function consumeTotpStep(userId: string, matchedStep: number): boolean {
  const previous = lastTotpStep.get(userId);
  if (typeof previous === 'number' && matchedStep <= previous) return false;
  lastTotpStep.set(userId, matchedStep);
  return true;
}
