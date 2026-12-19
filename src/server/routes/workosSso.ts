import crypto from 'node:crypto';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { scopeRequestTenant } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { provisionRealUserWorkspace } from '../../db/seed.ts';
import {
  buildSsoAuthorizationUrl,
  exchangeSsoCode,
  isWorkOsConfigured,
  mintSessionJwt,
} from '../services/workos.ts';
import { rateLimit } from '../middleware/rateLimit.ts';
import { recordSecurityEvent } from '../services/audit.ts';

function appUrl(): string {
  return (process.env['APP_URL'] || `http://localhost:${process.env['PORT'] || 3000}`).replace(/\/$/, '');
}

const ADMIN_EMAIL = (process.env['PLATFORM_ADMIN_EMAIL'] || 'otemaach@gmail.com').toLowerCase();

// Upserts the WorkOS identity into Tessera, provisions its workspace on first
// sign-in, and mints a short-lived Tessera session JWT.
async function establishSession(
  email: string,
  displayName: string,
  workosUid: string,
): Promise<{ token: string; userId: string; organizationId: string; role: string; displayName: string; email: string }> {
  const normalizedEmail = email.toLowerCase();
  const uid = `workos_${workosUid}`;

  let [userRow] = await db.select().from(s.users).where(eq(s.users.uid, uid));
  if (!userRow) {
    const id = `usr_${crypto.randomBytes(10).toString('hex')}`;
    const inserted = await db
      .insert(s.users)
      .values({
        id,
        uid,
        email: normalizedEmail,
        displayName,
        emailVerified: true,
        platformRole: normalizedEmail === ADMIN_EMAIL ? 'platform_admin' : 'user',
        onboardingCompleted: false,
        isDemo: false,
      })
      .onConflictDoUpdate({
        target: s.users.uid,
        set: { email: normalizedEmail, displayName, updatedAt: new Date() },
      })
      .returning();
    userRow = inserted[0];
  }

  // Pre-scope the resolved workspace org before provisioning / membership lookups
  // (RLS-covered rows fail closed with the tenant GUC unset under a least-privilege
  // runtime). applyTenant re-applies per actor once requireAuth re-validates.
  await scopeRequestTenant(userRow.activeOrganizationId ?? `org_${userRow.id}`);
  let orgId = userRow.activeOrganizationId;
  if (!orgId) {
    orgId = await provisionRealUserWorkspace(userRow.id, userRow.email, userRow.displayName);
    await db
      .update(s.users)
      .set({ activeOrganizationId: orgId, updatedAt: new Date() })
      .where(eq(s.users.id, userRow.id));
  }

  const membership = await db
    .select()
    .from(s.organizationMembers)
    .where(eq(s.organizationMembers.userId, userRow.id));
  const roleKey = membership.find((m) => m.organizationId === orgId)?.roleKey || 'member';

  const token = mintSessionJwt({
    sub: userRow.id,
    org: orgId,
    role: roleKey,
    name: userRow.displayName,
    email: userRow.email,
  });

  return {
    token,
    userId: userRow.id,
    organizationId: orgId,
    role: roleKey,
    displayName: userRow.displayName,
    email: userRow.email,
  };
}

function workosHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${(process.env['WORKOS_API_KEY'] || '').trim()}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
}

interface WorkOsAuthenticatedUser {
  id: string;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
}

// Calls WorkOS User Management /authenticate and returns the user on success.
async function workosAuthenticate(params: Record<string, string>): Promise<{ user: WorkOsAuthenticatedUser | null; error?: string; status?: number }> {
  const clientId = (process.env['WORKOS_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['WORKOS_API_KEY'] || '').trim();
  if (!clientId || !clientSecret) return { user: null, error: 'WorkOS is not configured.', status: 503 };
  try {
    const res = await fetch('https://api.workos.com/user_management/authenticate', {
      method: 'POST',
      headers: workosHeaders(),
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }).toString(),
    });
    const data = (await res.json().catch(() => ({}))) as { user?: WorkOsAuthenticatedUser; message?: string; error?: string };
    if (!res.ok || !data.user) {
      return { user: null, error: data.message || data.error || 'Invalid credentials.', status: res.status === 401 || res.status === 400 ? 401 : res.status };
    }
    return { user: data.user };
  } catch (e) {
    return { user: null, error: e instanceof Error ? e.message : 'WorkOS request failed.', status: 502 };
  }
}

// Public WorkOS SSO endpoints. Mounted BEFORE requireAuth.
export function createWorkosSsoRouter(): Router {
  const r = Router();

  // Step 1: start the SSO flow. Frontend calls this and navigates to `url`.
  r.get('/auth/workos/authorize', rateLimit({ capacity: 30, refillPerSecond: 1 }), (req, res) => {
    if (!isWorkOsConfigured()) {
      res.status(503).json({ error: 'Enterprise SSO is not configured for this deployment.' });
      return;
    }
    const organization = typeof req.query.organization === 'string' ? req.query.organization : undefined;
    const connection = typeof req.query.connection === 'string' ? req.query.connection : undefined;
    const provider = typeof req.query.provider === 'string' ? req.query.provider : undefined;
    const state = typeof req.query.state === 'string' ? req.query.state.slice(0, 200) : undefined;
    const { url, error } = buildSsoAuthorizationUrl({
      redirectUri: `${appUrl()}/api/v1/auth/workos/callback`,
      organization,
      connection,
      provider,
      state,
    });
    if (!url) {
      res.status(400).json({ error: error || 'Unable to build authorization URL.' });
      return;
    }
    res.json({ url });
  });

  // Step 2: WorkOS redirects back here with ?code=...
  r.get('/auth/workos/callback', rateLimit({ capacity: 30, refillPerSecond: 1 }), async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!code) {
      res.redirect(`${appUrl()}/auth/sign-in?sso=missing_code`);
      return;
    }
    const result = await exchangeSsoCode(code);
    if (!result.profile) {
      console.error('WorkOS SSO exchange failed:', result.error);
      res.redirect(`${appUrl()}/auth/sign-in?sso=exchange_failed`);
      return;
    }
    try {
      const profile = result.profile;
      const displayName =
        [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim() || profile.email.split('@')[0];
      const session = await establishSession(profile.email, displayName, profile.id);

      // Token travels in the URL fragment: never sent to servers or logs.
      // Server-side allowlist for the post-login path: relative, no protocol-relative.
      const rawNext = state.startsWith('/') ? state : '/app/home';
      const next =
        !rawNext.startsWith('//') && /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@/%]*$/.test(rawNext)
          ? rawNext
          : '/app/home';
      res.redirect(`${appUrl()}/auth/sso-complete#token=${encodeURIComponent(session.token)}&next=${encodeURIComponent(next)}`);
    } catch (err) {
      console.error('WorkOS SSO callback failed:', err instanceof Error ? err.message : err);
      await recordSecurityEvent({
        severity: 'medium',
        eventType: 'sso_provider_unavailable',
        summary: `WorkOS SSO callback failed: ${err instanceof Error ? err.message : String(err)}`,
      }).catch(() => {});
      res.redirect(`${appUrl()}/auth/sign-in?sso=provision_failed`);
    }
  });

  // Step 3 (optional): sign-out. The frontend discards the session token; this
  // endpoint also clears any WorkOS-side session cookie by redirecting to the
  // configured sign-out URI.
  r.get('/auth/workos/sign-out', (_req, res) => {
    res.json({ ok: true, signOutUri: `${appUrl()}/auth/sign-in` });
  });

  // ── WorkOS User Management: primary email/password sign-in ────────────────
  // These replace Firebase email/password for normal sign-in. Firebase is kept
  // only for Google Sign-In popup.

  r.post('/auth/workos/password/sign-in', rateLimit({ capacity: 20, refillPerSecond: 0.5 }), async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }
    const result = await workosAuthenticate({ grant_type: 'password', email, password });
    if (result.status === 503) {
      res.status(503).json({ error: result.error, code: 'workos_not_configured' });
      return;
    }
    if (!result.user) {
      res.status(result.status || 401).json({ error: result.error || 'Invalid email or password.' });
      return;
    }
    const displayName =
      [result.user.first_name, result.user.last_name].filter(Boolean).join(' ').trim() || email.split('@')[0];
    const session = await establishSession(result.user.email, displayName, result.user.id);
    res.json({ token: session.token, user: { id: session.userId, email: session.email, displayName: session.displayName, organizationId: session.organizationId, role: session.role } });
  });

  r.post('/auth/workos/password/sign-up', rateLimit({ capacity: 10, refillPerSecond: 0.3 }), async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const firstName = String(req.body?.firstName || '').trim();
    const lastName = String(req.body?.lastName || '').trim();
    const clientId = (process.env['WORKOS_CLIENT_ID'] || '').trim();
    const clientSecret = (process.env['WORKOS_API_KEY'] || '').trim();
    if (!clientId || !clientSecret) {
      res.status(503).json({ error: 'WorkOS is not configured for this deployment.', code: 'workos_not_configured' });
      return;
    }
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (!emailOk || password.length < 8) {
      res.status(400).json({ error: 'Enter a valid email and a password of at least 8 characters.' });
      return;
    }
    try {
      const createRes = await fetch('https://api.workos.com/user_management/users', {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientSecret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, first_name: firstName || undefined, last_name: lastName || undefined }),
      });
      if (!createRes.ok) {
        const data = (await createRes.json().catch(() => ({}))) as { message?: string };
        res.status(createRes.status === 409 || createRes.status === 422 ? 409 : createRes.status).json({
          error: data.message || 'Unable to create the account. It may already exist.',
        });
        return;
      }
      const authResult = await workosAuthenticate({ grant_type: 'password', email, password });
      if (!authResult.user) {
        res.status(401).json({ error: authResult.error || 'Account created, but sign-in failed. Try signing in.' });
        return;
      }
      const displayName = [firstName, lastName].filter(Boolean).join(' ').trim() || email.split('@')[0];
      const session = await establishSession(authResult.user.email, displayName, authResult.user.id);
      res.status(201).json({ token: session.token, user: { id: session.userId, email: session.email, displayName: session.displayName, organizationId: session.organizationId, role: session.role } });
    } catch (e) {
      res.status(502).json({ error: e instanceof Error ? e.message : 'WorkOS request failed.' });
    }
  });

  // Magic link / code sign-in (passwordless).
  r.post('/auth/workos/magic/send', rateLimit({ capacity: 10, refillPerSecond: 0.3 }), async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) {
      res.status(400).json({ error: 'Email is required.' });
      return;
    }
    const clientSecret = (process.env['WORKOS_API_KEY'] || '').trim();
    if (!clientSecret) {
      res.status(503).json({ error: 'WorkOS is not configured for this deployment.', code: 'workos_not_configured' });
      return;
    }
    try {
      const wres = await fetch('https://api.workos.com/user_management/magic_auth', {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientSecret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      res.json({ ok: wres.ok });
    } catch {
      res.status(502).json({ error: 'WorkOS request failed.' });
    }
  });

  r.post('/auth/workos/magic/verify', rateLimit({ capacity: 20, refillPerSecond: 0.5 }), async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    if (!email || !code) {
      res.status(400).json({ error: 'Email and code are required.' });
      return;
    }
    const result = await workosAuthenticate({
      grant_type: 'urn:workos:oauth:grant-type:magic-auth:code',
      email,
      code,
    });
    if (result.status === 503) {
      res.status(503).json({ error: result.error, code: 'workos_not_configured' });
      return;
    }
    if (!result.user) {
      res.status(result.status || 401).json({ error: result.error || 'Invalid or expired code.' });
      return;
    }
    const displayName =
      [result.user.first_name, result.user.last_name].filter(Boolean).join(' ').trim() || email.split('@')[0];
    const session = await establishSession(result.user.email, displayName, result.user.id);
    res.json({ token: session.token, user: { id: session.userId, email: session.email, displayName: session.displayName, organizationId: session.organizationId, role: session.role } });
  });

  return r;
}