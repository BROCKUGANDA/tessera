import crypto from 'node:crypto';
import { Router } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { scopeRequestTenant } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { provisionRealUserWorkspace } from '../../db/seed.ts';
import { verifyTotp } from '../../domain/mfaTotp.ts';
import {
  buildSsoAuthorizationUrl,
  exchangeSsoCode,
  isWorkOsConfigured,
  mintSessionJwt,
} from '../services/workos.ts';
import { rateLimit } from '../middleware/rateLimit.ts';
import { appendAuditEvent, recordSecurityEvent } from '../services/audit.ts';
import { creditReferralSignup } from '../services/referral.ts';
import { decryptMfaSecret, mfaEncryptionConfigured } from '../services/mfaSecrets.ts';
import { shouldBootstrapPlatformAdmin } from '../services/adminBootstrap.ts';
import { consumeSsoState, createSsoState, setSsoStateCookie } from '../services/ssoState.ts';
import {
  consumeMfaChallenge,
  consumeTotpStep,
  mintMfaChallenge,
  verifyMfaChallenge,
} from '../services/mfaChallenge.ts';

function appUrl(): string {
  return (process.env['APP_URL'] || `http://localhost:${process.env['PORT'] || 3000}`).replace(/\/$/, '');
}

type EstablishedSession =
  | { mfaRequired: true; challengeToken: string }
  | {
      mfaRequired: false;
      token: string;
      userId: string;
      organizationId: string;
      role: string;
      displayName: string;
      email: string;
    };

// Upserts the WorkOS identity into Tessera, provisions its workspace on first
// sign-in, and mints a short-lived Tessera session JWT. When the account has
// TOTP MFA enabled, a signed MFA challenge is returned instead of a session.
async function establishSession(
  email: string,
  displayName: string,
  workosUid: string,
  emailVerified?: boolean,
  refCode?: string,
): Promise<EstablishedSession> {
  const normalizedEmail = email.toLowerCase();
  const uid = `workos_${workosUid}`;
  const verified = emailVerified === true;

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
        emailVerified: verified,
        platformRole: shouldBootstrapPlatformAdmin(normalizedEmail, verified) ? 'platform_admin' : 'user',
        onboardingCompleted: false,
        isDemo: false,
      })
      .onConflictDoUpdate({
        target: s.users.uid,
        set: { email: normalizedEmail, displayName, updatedAt: new Date() },
      })
      .returning();
    userRow = inserted[0];
    void creditReferralSignup(refCode);
  } else {
    const patch: Partial<typeof s.users.$inferInsert> = {};
    if (userRow.email !== normalizedEmail) patch.email = normalizedEmail;
    if (userRow.displayName !== displayName) patch.displayName = displayName;
    if (typeof emailVerified === 'boolean' && userRow.emailVerified !== emailVerified) {
      patch.emailVerified = emailVerified;
    }
    if (Object.keys(patch).length > 0) {
      const [updated] = await db
        .update(s.users)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(s.users.id, userRow.id))
        .returning();
      if (updated) userRow = updated;
    }
  }

  if (userRow.status === 'deactivated') {
    throw Object.assign(new Error('This account has been deactivated.'), { statusCode: 403 });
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

  // Second factor: do not mint a session until the TOTP code is verified.
  if (userRow.mfaEnabled) {
    const challengeToken = mintMfaChallenge(userRow.id);
    if (!challengeToken) {
      throw Object.assign(new Error('MFA challenge signing unavailable (SESSION_SECRET missing).'), { statusCode: 503 });
    }
    return { mfaRequired: true, challengeToken };
  }

  const token = mintSessionJwt({
    sub: userRow.id,
    org: orgId,
    role: roleKey,
    name: userRow.displayName,
    email: userRow.email,
  });

  return {
    mfaRequired: false,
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
  email_verified?: boolean;
  first_name?: string | null;
  last_name?: string | null;
}

// Calls WorkOS User Management /authenticate and returns the user on success.
async function workosAuthenticate(params: Record<string, string>): Promise<{
  user: WorkOsAuthenticatedUser | null;
  error?: string;
  code?: string;
  status?: number;
}> {
  const clientId = (process.env['WORKOS_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['WORKOS_API_KEY'] || '').trim();
  if (!clientId || !clientSecret) return { user: null, error: 'WorkOS is not configured.', status: 503 };
  try {
    const res = await fetch('https://api.workos.com/user_management/authenticate', {
      method: 'POST',
      headers: workosHeaders(),
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }).toString(),
      signal: AbortSignal.timeout(15000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      user?: WorkOsAuthenticatedUser;
      message?: string;
      error?: string;
      error_description?: string;
    };
    if (!res.ok || !data.user) {
      return {
        user: null,
        error: data.message || data.error_description || data.error || 'Invalid credentials.',
        code: typeof data.error === 'string' ? data.error : undefined,
        status: res.status === 401 || res.status === 400 ? 401 : res.status,
      };
    }
    return { user: data.user };
  } catch (e) {
    return { user: null, error: e instanceof Error ? e.message : 'WorkOS request failed.', status: 502 };
  }
}

function needsEmailVerification(result: { code?: string; error?: string }): boolean {
  return result.code === 'email_verification_required' || /email_verification_required|verify your email/i.test(result.error || '');
}

// Public WorkOS SSO endpoints. Mounted BEFORE requireAuth.
type WorkosSsoRouterDependencies = {
  isConfigured: typeof isWorkOsConfigured;
  buildAuthorizationUrl: typeof buildSsoAuthorizationUrl;
  exchangeCode: typeof exchangeSsoCode;
  establishSession: typeof establishSession;
  now: () => number;
};

export function createWorkosSsoRouter(overrides: Partial<WorkosSsoRouterDependencies> = {}): Router {
  const r = Router();
  const isConfigured = overrides.isConfigured ?? isWorkOsConfigured;
  const buildAuthorizationUrl = overrides.buildAuthorizationUrl ?? buildSsoAuthorizationUrl;
  const exchangeCode = overrides.exchangeCode ?? exchangeSsoCode;
  const createSession = overrides.establishSession ?? establishSession;
  const now = overrides.now ?? Date.now;

  // Step 1: start the SSO flow. Frontend calls this and navigates to `url`.
  r.get('/auth/workos/authorize', rateLimit({ capacity: 30, refillPerSecond: 1 }), (req, res) => {
    if (!isConfigured()) {
      res.status(503).json({ error: 'Enterprise SSO is not configured for this deployment.' });
      return;
    }
    const organization = typeof req.query.organization === 'string' ? req.query.organization : undefined;
    const connection = typeof req.query.connection === 'string' ? req.query.connection : undefined;
    const provider = typeof req.query.provider === 'string' ? req.query.provider : undefined;
    const state = createSsoState(req.query.state, now());
    const { url, error } = buildAuthorizationUrl({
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
    setSsoStateCookie(res, state);
    res.json({ url });
  });

  // Step 2: WorkOS redirects back here with ?code=...
  r.get(
    '/auth/workos/callback',
    (req, res, nextMiddleware) => {
      res.locals['workosSsoNextPath'] = consumeSsoState(req, res, now());
      nextMiddleware();
    },
    rateLimit({ capacity: 30, refillPerSecond: 1 }),
    async (req, res) => {
      const next = res.locals['workosSsoNextPath'];
      if (!next) {
        res.redirect(`${appUrl()}/auth/sign-in?sso=invalid_state`);
        return;
      }
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      if (!code) {
        res.redirect(`${appUrl()}/auth/sign-in?sso=missing_code`);
        return;
      }
      const result = await exchangeCode(code);
      if (!result.profile) {
        console.error('WorkOS SSO exchange failed:', result.error);
        res.redirect(`${appUrl()}/auth/sign-in?sso=exchange_failed`);
        return;
      }
      try {
        const profile = result.profile;
        const displayName =
          [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim() || profile.email.split('@')[0];
        // SSO profiles are asserted by the customer's identity provider.
        const session = await createSession(profile.email, displayName, profile.id, true);

        // Token/state travels in the URL fragment: never sent to servers or logs.
        if (session.mfaRequired) {
          res.redirect(`${appUrl()}/auth/mfa#challenge=${encodeURIComponent(session.challengeToken)}&next=${encodeURIComponent(next)}`);
          return;
        }
        res.redirect(`${appUrl()}/auth/sso-complete#token=${encodeURIComponent(session.token)}&next=${encodeURIComponent(next)}`);
      } catch (err) {
        console.error('WorkOS SSO callback failed:', err instanceof Error ? err.message : err);
        await recordSecurityEvent({
          severity: 'medium',
          eventType: 'sso_provider_unavailable',
          summary: `WorkOS SSO callback failed: ${err instanceof Error ? err.message : String(err)}`,
        }).catch((e) => console.error('SSO security event insert failed:', e instanceof Error ? e.message : e));
        res.redirect(`${appUrl()}/auth/sign-in?sso=provision_failed`);
      }
    },
  );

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
      if (needsEmailVerification(result)) {
        res.status(403).json({
          error: 'Please verify your email address from the link in your inbox, then sign in.',
          code: 'email_verification_required',
        });
        return;
      }
      res.status(result.status || 401).json({ error: result.error || 'Invalid email or password.' });
      return;
    }
    const displayName =
      [result.user.first_name, result.user.last_name].filter(Boolean).join(' ').trim() || email.split('@')[0];
    try {
      const session = await establishSession(
        result.user.email,
        displayName,
        result.user.id,
        typeof result.user.email_verified === 'boolean' ? result.user.email_verified : undefined,
        String(req.body?.ref || '').trim().slice(0, 40) || undefined,
      );
      if (session.mfaRequired) {
        res.json({ mfaRequired: true, challengeToken: session.challengeToken });
        return;
      }
      res.json({ token: session.token, user: { id: session.userId, email: session.email, displayName: session.displayName, organizationId: session.organizationId, role: session.role } });
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode;
      if (statusCode === 403) {
        res.status(403).json({ error: err instanceof Error ? err.message : 'This account is unavailable.' });
        return;
      }
      console.error('WorkOS password sign-in session failed:', err instanceof Error ? err.message : err);
      res.status(statusCode === 503 ? 503 : 500).json({ error: 'Unable to establish your session. Please try again.' });
    }
  });

  // Password reset for WorkOS email/password users. Always returns the same
  // generic response so the endpoint cannot be used to enumerate accounts.
  r.post('/auth/workos/password/reset', rateLimit({ capacity: 10, refillPerSecond: 0.3 }), async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    const clientSecret = (process.env['WORKOS_API_KEY'] || '').trim();
    if (!clientSecret) {
      res.status(503).json({ error: 'WorkOS is not configured for this deployment.', code: 'workos_not_configured' });
      return;
    }
    try {
      const wres = await fetch('https://api.workos.com/user_management/password_reset', {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientSecret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
        signal: AbortSignal.timeout(10000),
      });
      if (wres.status === 429) {
        res.status(429).json({ error: 'Too many password reset requests. Please wait a moment and try again.' });
        return;
      }
      if (wres.status >= 500) {
        res.status(502).json({ error: 'Password reset service is temporarily unavailable. Please try again.' });
        return;
      }
      res.json({ ok: true });
    } catch (e) {
      console.error('WorkOS password reset failed:', e instanceof Error ? e.message : e);
      res.status(502).json({ error: 'Password reset service is temporarily unavailable. Please try again.' });
    }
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
        signal: AbortSignal.timeout(15000),
      });
      if (!createRes.ok) {
        const data = (await createRes.json().catch(() => ({}))) as { message?: string; error?: string; error_description?: string };
        res.status(createRes.status === 409 || createRes.status === 422 ? 409 : createRes.status).json({
          error: data.message || data.error_description || data.error || 'Unable to create the account. It may already exist.',
        });
        return;
      }
      const authResult = await workosAuthenticate({ grant_type: 'password', email, password });
      if (!authResult.user) {
        if (needsEmailVerification(authResult)) {
          res.status(403).json({
            error: 'Account created. Please verify your email address from the link in your inbox, then sign in.',
            code: 'email_verification_required',
          });
          return;
        }
        res.status(401).json({ error: authResult.error || 'Account created, but sign-in failed. Try signing in.' });
        return;
      }
      const displayName = [firstName, lastName].filter(Boolean).join(' ').trim() || email.split('@')[0];
      const session = await establishSession(
        authResult.user.email,
        displayName,
        authResult.user.id,
        typeof authResult.user.email_verified === 'boolean' ? authResult.user.email_verified : undefined,
        String(req.body?.ref || '').trim().slice(0, 40) || undefined,
      );
      if (session.mfaRequired) {
        res.status(201).json({ mfaRequired: true, challengeToken: session.challengeToken });
        return;
      }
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
        signal: AbortSignal.timeout(10000),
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
      if (needsEmailVerification(result)) {
        res.status(403).json({
          error: 'Please verify your email address from the link in your inbox, then sign in.',
          code: 'email_verification_required',
        });
        return;
      }
      res.status(result.status || 401).json({ error: result.error || 'Invalid or expired code.' });
      return;
    }
    const displayName =
      [result.user.first_name, result.user.last_name].filter(Boolean).join(' ').trim() || email.split('@')[0];
    try {
      const session = await establishSession(
        result.user.email,
        displayName,
        result.user.id,
        typeof result.user.email_verified === 'boolean' ? result.user.email_verified : undefined,
      );
      if (session.mfaRequired) {
        res.json({ mfaRequired: true, challengeToken: session.challengeToken });
        return;
      }
      res.json({ token: session.token, user: { id: session.userId, email: session.email, displayName: session.displayName, organizationId: session.organizationId, role: session.role } });
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode;
      if (statusCode === 403) {
        res.status(403).json({ error: err instanceof Error ? err.message : 'This account is unavailable.' });
        return;
      }
      console.error('WorkOS magic verify session failed:', err instanceof Error ? err.message : err);
      res.status(statusCode === 503 ? 503 : 500).json({ error: 'Unable to establish your session. Please try again.' });
    }
  });

  // Second factor verification for password/SSO sign-ins on MFA-enabled accounts.
  // Accepts the short-lived challenge token from the first step + a TOTP code,
  // then issues the normal session JWT. Single-use challenge + per-step replay guard.
  r.post('/auth/mfa/verify', rateLimit({ capacity: 15, refillPerSecond: 0.25 }), async (req, res) => {
    try {
      const token = String(req.body?.challengeToken || '');
      const code = String(req.body?.code || '').replace(/\s/g, '');
      if (!token || !/^\d{6}$/.test(code)) {
        res.status(400).json({ error: 'Enter the 6-digit code from your authenticator app.' });
        return;
      }
      if (!mfaEncryptionConfigured()) {
        res.status(503).json({ configured: false, error: 'MFA secret encryption key is not configured.' });
        return;
      }
      const claims = verifyMfaChallenge(token);
      if (!claims) {
        res.status(401).json({ error: 'Your verification session expired. Please sign in again.' });
        return;
      }
      const [userRow] = await db.select().from(s.users).where(eq(s.users.id, claims.sub));
      if (!userRow || !userRow.mfaEnabled || !userRow.mfaSecret) {
        res.status(401).json({ error: 'MFA is not enabled for this account.' });
        return;
      }
      if (userRow.status === 'deactivated') {
        res.status(403).json({ error: 'This account has been deactivated.' });
        return;
      }
      let storedSecret: string;
      try {
        storedSecret = decryptMfaSecret(userRow.mfaSecret);
      } catch {
        res.status(503).json({ configured: false, error: 'Unable to decrypt the MFA secret.' });
        return;
      }
      const verified = verifyTotp(storedSecret, code, 1);
      if (!verified.valid) {
        res.status(401).json({ error: 'Invalid authenticator code.' });
        return;
      }
      if (!consumeMfaChallenge(claims)) {
        res.status(401).json({ error: 'This verification was already used. Please sign in again.' });
        return;
      }
      if (typeof verified.matchedStep === 'number' && !consumeTotpStep(userRow.id, verified.matchedStep)) {
        res.status(401).json({ error: 'This authenticator code was already used. Wait for the next code.' });
        return;
      }
      const orgId = userRow.activeOrganizationId;
      if (!orgId) {
        res.status(401).json({ error: 'Account has no workspace to sign in to.' });
        return;
      }
      await scopeRequestTenant(orgId);
      const [membership] = await db
        .select()
        .from(s.organizationMembers)
        .where(
          and(
            eq(s.organizationMembers.organizationId, orgId),
            eq(s.organizationMembers.userId, userRow.id),
          ),
        )
        .limit(1);
      const isAdmin = userRow.platformRole === 'platform_admin';
      if ((!membership || membership.status !== 'active') && !isAdmin) {
        res.status(403).json({ error: 'Your membership in this workspace is not active. Contact your workspace administrator.' });
        return;
      }
      const roleKey = membership?.roleKey || (isAdmin ? 'platform_admin' : 'member');
      const sessionToken = mintSessionJwt({
        sub: userRow.id,
        org: orgId,
        role: roleKey,
        name: userRow.displayName,
        email: userRow.email,
      });
      await appendAuditEvent({
        organizationId: orgId,
        actorUserId: userRow.id,
        actorLabel: userRow.displayName,
        action: 'auth.mfa_verified',
        resourceType: 'user',
        resourceId: userRow.id,
        summary: 'Completed TOTP second-factor verification; session JWT minted.',
        correlationId: (req as { correlationId?: string }).correlationId,
        isDemo: Boolean(userRow.isDemo),
      });
      res.json({
        token: sessionToken,
        user: {
          id: userRow.id,
          email: userRow.email,
          displayName: userRow.displayName,
          organizationId: orgId,
          role: roleKey,
        },
      });
    } catch (err) {
      console.error('MFA verify failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to verify authenticator code.' });
    }
  });

  return r;
}