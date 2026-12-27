import crypto from 'node:crypto';

// ── Session JWT (HS256, signed with SESSION_SECRET) ─────────────────────────
// Issued after a successful first-party email/password sign-in or passkey
// assertion and accepted by requireAuth. Rotation: new sessions use
// SESSION_SECRET; verification also accepts SESSION_SECRET_PREVIOUS so a secret
// can be rotated without logging out every active session.

const SESSION_ISSUER = 'tessera-session';

export interface SessionClaims {
  sub: string; // user id
  org: string; // organization id
  role: string;
  name: string;
  email: string;
  iat: number;
  exp: number;
  iss: string;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export function mintSessionJwt(claims: Omit<SessionClaims, 'iat' | 'exp' | 'iss'>, ttlSeconds = 60 * 60 * 24 * 7): string {
  const secret = (process.env['SESSION_SECRET'] || '').trim();
  if (!secret) throw new Error('Session signing secret is not configured.');
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ ...claims, iss: SESSION_ISSUER, iat: now, exp: now + ttlSeconds }));
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

export function verifySessionJwt(token: string): SessionClaims | null {
  const secret = (process.env['SESSION_SECRET'] || '').trim();
  if (!secret) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as { alg?: string };
    if (header.alg !== 'HS256') return null;
    const provided = Buffer.from(parts[2], 'base64url');
    const signingInput = `${parts[0]}.${parts[1]}`;
    const candidateSecrets = [secret];
    const previous = (process.env['SESSION_SECRET_PREVIOUS'] || '').trim();
    if (previous && previous !== secret) candidateSecrets.push(previous);
    const signatureValid = candidateSecrets.some((candidate) => {
      const expected = crypto.createHmac('sha256', candidate).update(signingInput).digest();
      return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
    });
    if (!signatureValid) return null;
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as SessionClaims;
    if (claims.iss !== SESSION_ISSUER) return null;
    if (typeof claims.exp !== 'number' || claims.exp <= 0) return null;
    if (claims.exp * 1000 < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}
