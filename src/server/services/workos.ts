// WorkOS enterprise SSO / Directory Sync adapter.
// Honest behavior: when WORKOS_API_KEY is absent, every function reports
// `configured: false` instead of pretending a connection exists.

import crypto from 'node:crypto';

const API_BASE = 'https://api.workos.com';

export function isWorkOsConfigured(): boolean {
  return Boolean((process.env['WORKOS_API_KEY'] || '').trim());
}

export function workosClientId(): string {
  return (process.env['WORKOS_CLIENT_ID'] || '').trim();
}

// ── Session JWT (HS256, signed with SESSION_SECRET) ─────────────────────────
// Issued after a successful WorkOS SSO callback and accepted by requireAuth.
// Rotation: new sessions and MFA challenges use SESSION_SECRET; verification also
// accepts SESSION_SECRET_PREVIOUS so a secret can be rotated without logging out
// every active session. Drop *_PREVIOUS once the old session TTL has elapsed.
// See docs/commercial-readiness/evidence/operations/secret_rotation_runbook.md.

const SESSION_ISSUER = 'tessera-sso';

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

export function mintSessionJwt(claims: Omit<SessionClaims, 'iat' | 'exp' | 'iss'>, ttlSeconds = 3600): string {
  const secret = (process.env['SESSION_SECRET'] || '').trim();
  if (!secret) throw new Error('SESSION_SECRET not configured.');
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

// ── WorkOS SSO ──────────────────────────────────────────────────────────────

// Authorization URL. Prefer `connection` (SAML/OIDC) or `organization`;
// fall back to provider (GoogleOAuth etc.) for OAuth connections.
export function buildSsoAuthorizationUrl(params: {
  redirectUri: string;
  organization?: string;
  connection?: string;
  provider?: string;
  state?: string;
}): { configured: boolean; url: string | null; error?: string } {
  const clientId = workosClientId();
  if (!isWorkOsConfigured() || !clientId) return { configured: false, url: null };
  if (!params.organization && !params.connection && !params.provider) {
    return { configured: true, url: null, error: 'Provide organization, connection or provider.' };
  }
  const url = new URL(`${API_BASE}/sso/authorize`);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  if (params.organization) url.searchParams.set('organization', params.organization);
  if (params.connection) url.searchParams.set('connection', params.connection);
  if (params.provider) url.searchParams.set('provider', params.provider);
  if (params.state) url.searchParams.set('state', params.state);
  return { configured: true, url: url.toString() };
}

export interface WorkOsProfile {
  id: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  organizationId?: string | null;
  connectionId?: string | null;
  rawAttributes?: Record<string, unknown>;
}

// Exchange the SSO code for a profile (code valid 5 minutes).
export async function exchangeSsoCode(code: string): Promise<{ configured: boolean; profile: WorkOsProfile | null; error?: string }> {
  const clientId = workosClientId();
  const clientSecret = (process.env['WORKOS_API_KEY'] || '').trim();
  if (!isWorkOsConfigured() || !clientId) return { configured: false, profile: null };
  try {
    const res = await fetch(`${API_BASE}/sso/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
    });
    if (!res.ok) return { configured: true, profile: null, error: `WorkOS token exchange failed (${res.status}).` };
    const data = (await res.json()) as { profile?: WorkOsProfile };
    if (!data.profile?.email) return { configured: true, profile: null, error: 'WorkOS returned no profile.' };
    return { configured: true, profile: data.profile };
  } catch (e) {
    return { configured: true, profile: null, error: e instanceof Error ? e.message : 'WorkOS request failed.' };
  }
}

// Directory Sync (SCIM) users, proxied through WorkOS.
export async function listDirectoryUsers(directoryId: string): Promise<{ configured: boolean; users: unknown[] }> {
  if (!isWorkOsConfigured()) return { configured: false, users: [] };
  try {
    const res = await fetch(`${API_BASE}/directory_sync/directories/${encodeURIComponent(directoryId)}/users`, {
      headers: { Authorization: `Bearer ${(process.env['WORKOS_API_KEY'] || '').trim()}` },
    });
    if (!res.ok) return { configured: true, users: [] };
    const data = (await res.json()) as { data?: unknown[] };
    return { configured: true, users: data.data ?? [] };
  } catch {
    return { configured: true, users: [] };
  }
}

// Verifies the WorkOS-Signature header (HMAC-SHA256, t=timestamp,v1=signature).
export function verifyWorkOsWebhook(rawBody: string, signatureHeader: string, secret: string): boolean {
  if (!secret || !signatureHeader) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((p) => {
      const [k, v] = p.split('=');
      return [k.trim(), (v || '').trim()];
    }),
  );
  const timestamp = parts['t'];
  const provided = parts['v1'];
  if (!timestamp || !provided) return false;
  // 5-minute replay window.
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
  } catch {
    return false;
  }
}