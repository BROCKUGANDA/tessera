import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';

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
  sid?: string; // bound sessions row id; requireAuth refuses tokens without it
  v?: number; // users.passwordResetTokenVersion at mint; password reset bumps it
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export interface SessionBinding {
  sid: string;
  v: number;
}

/** Creates the sessions row a session JWT is bound to and mints the bound token. */
export async function mintBoundSessionJwt(
  claims: { sub: string; org: string; role: string; name: string; email: string },
  authMethod: string,
  deviceLabel = 'Web browser',
): Promise<{ token: string; sessionId: string }> {
  const [userRow] = await bypassScope(() =>
    db
      .select({ version: s.users.passwordResetTokenVersion })
      .from(s.users)
      .where(eq(s.users.id, claims.sub))
      .limit(1),
  );
  const sessionId = `sess_${crypto.randomBytes(6).toString('hex')}`;
  await bypassScope(() =>
    db.insert(s.sessions).values({
      id: sessionId,
      userId: claims.sub,
      organizationId: claims.org,
      deviceLabel: deviceLabel.slice(0, 80),
      authMethod,
      revoked: false,
      expiresAt: new Date(Date.now() + 60 * 60 * 24 * 7 * 1000),
    }),
  );
  const token = mintSessionJwt({
    ...claims,
    sid: sessionId,
    v: typeof userRow?.version === 'number' ? userRow.version : 0,
  });
  return { token, sessionId };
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
    // Issued-at is enforced here so a forged/future-dated token cannot extend
    // validity beyond its mint window; a small clock-skew allowance is applied.
    if (typeof claims.iat !== 'number' || claims.iat <= 0) return null;
    if (claims.iat * 1000 > Date.now() + 30_000) return null;
    return claims;
  } catch {
    return null;
  }
}
