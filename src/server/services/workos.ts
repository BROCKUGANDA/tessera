// WorkOS enterprise SSO / Directory Sync adapter.
// Honest behavior: when WORKOS_API_KEY is absent, every function reports
// `configured: false` instead of pretending a connection exists.

import crypto from 'node:crypto';

const API_BASE = 'https://api.workos.com';

export function isWorkOsConfigured(): boolean {
  return Boolean((process.env['WORKOS_API_KEY'] || '').trim());
}

function headers(): Record<string, string> {
  return {
    Authorization: `Bearer ${(process.env['WORKOS_API_KEY'] || '').trim()}`,
    'Content-Type': 'application/json',
  };
}

// WorkOS AuthKit / SSO authorization URL for an organization connection.
export function buildSsoAuthorizationUrl(params: {
  organizationId: string;
  redirectUri: string;
  state?: string;
}): { configured: boolean; url: string | null } {
  const clientId = (process.env['WORKOS_CLIENT_ID'] || '').trim();
  if (!isWorkOsConfigured() || !clientId) return { configured: false, url: null };
  const url = new URL('https://api.workos.com/sso/authorize');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('organization', params.organizationId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  if (params.state) url.searchParams.set('state', params.state);
  return { configured: true, url: url.toString() };
}

// Exchange the SSO code for a profile.
export async function exchangeSsoCode(code: string): Promise<{ configured: boolean; profile: unknown | null; error?: string }> {
  const clientId = (process.env['WORKOS_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['WORKOS_API_KEY'] || '').trim();
  if (!isWorkOsConfigured() || !clientId) return { configured: false, profile: null };
  try {
    const res = await fetch(`${API_BASE}/sso/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret }),
    });
    if (!res.ok) return { configured: true, profile: null, error: `WorkOS token exchange failed (${res.status}).` };
    const data = (await res.json()) as { profile?: unknown };
    return { configured: true, profile: data.profile ?? null };
  } catch (e) {
    return { configured: true, profile: null, error: e instanceof Error ? e.message : 'WorkOS request failed.' };
  }
}

// Directory Sync (SCIM) users, proxied through WorkOS.
export async function listDirectoryUsers(directoryId: string): Promise<{ configured: boolean; users: unknown[] }> {
  if (!isWorkOsConfigured()) return { configured: false, users: [] };
  try {
    const res = await fetch(`${API_BASE}/directory_sync/directories/${encodeURIComponent(directoryId)}/users`, { headers: headers() });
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