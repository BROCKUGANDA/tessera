import crypto from 'node:crypto';
import { isSafeInternalNext } from '../../domain/signupIntent.ts';

const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS: crypto.ScryptOptions = { N: 16384, r: 8, p: 1 };

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS).toString('hex');
  return { hash, salt };
}

// Constant-work dummy for unknown accounts: pays the same scrypt cost as a real
// check so response timing does not reveal whether the email exists.
const DUMMY_HASH = '00'.repeat(32);
const DUMMY_SALT = '00'.repeat(16);

export function timingEqualizer(password: string): void {
  try {
    crypto.scryptSync(password, DUMMY_SALT, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
  } catch {
    /* equalize only */
  }
}

export function verifyPassword(password: string, hash: string | null | undefined, salt: string | null | undefined): boolean {
  if (!hash || !salt) return false;
  try {
    const expected = Buffer.from(hash, 'hex');
    const actual = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

interface ResetClaims {
  sub: string;
  email: string;
  purpose: 'password_reset';
  exp: number;
  v?: number;
}

interface VerifyClaims {
  sub: string;
  email: string;
  purpose: 'email_verification';
  exp: number;
  /** Validated internal continuation (e.g. paid checkout) preserved across the link fallback. */
  next?: string;
}

function resetSecret(): string {
  return (process.env['SESSION_SECRET'] || '').trim();
}

export function mintPasswordResetToken(userId: string, email: string, ttlSeconds = 60 * 60, version = 0): string | null {
  const secret = resetSecret();
  if (!secret) return null;
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, email, purpose: 'password_reset', exp: Math.floor(Date.now() / 1000) + ttlSeconds, v: version } satisfies ResetClaims),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`pwreset.${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

export function mintEmailVerificationToken(userId: string, email: string, ttlSeconds = 60 * 60 * 24, next?: string): string | null {
  const secret = resetSecret();
  if (!secret) return null;
  const claims: VerifyClaims = { sub: userId, email, purpose: 'email_verification', exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  // Only a same-origin internal path may ride inside the signed link; invalid
  // values are dropped rather than rejecting the whole verification link.
  if (isSafeInternalNext(next)) claims.next = next;
  const payload = Buffer.from(
    JSON.stringify(claims),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`emailverify.${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyEmailVerificationToken(token: string): VerifyClaims | null {
  const secret = resetSecret();
  if (!secret) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  try {
    const expected = crypto.createHmac('sha256', secret).update(`emailverify.${payload}`).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as VerifyClaims;
    if (claims.purpose !== 'email_verification' || !claims.sub || !claims.email) return null;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 < Date.now()) return null;
    if (claims.next !== undefined && !isSafeInternalNext(claims.next)) delete claims.next;
    return claims;
  } catch {
    return null;
  }
}

export function verifyPasswordResetToken(token: string): ResetClaims | null {
  const secret = resetSecret();
  if (!secret) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  try {
    const expected = crypto.createHmac('sha256', secret).update(`pwreset.${payload}`).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as ResetClaims;
    if (claims.purpose !== 'password_reset' || !claims.sub || !claims.email) return null;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}
