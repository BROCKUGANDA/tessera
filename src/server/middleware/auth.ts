import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { eq, and, lt } from 'drizzle-orm';
import { APIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import { db, withSystemDb } from '../../db/index.ts';
import { scopeRequestTenant, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import {
  DEMO_ORG_ID,
  DEMO_ORG_SECONDARY_ID,
  DEMO_USER_ID,
  DEMO_HELIOS_USER_ID,
  seedDemoWorkspace,
  provisionRealUserWorkspace,
} from '../../db/seed.ts';
import { canManageBilling, type RoleKey } from '../../domain/policyEngine.ts';
import { externalParticipantAllowed, hashSecretToken } from '../../domain/securityGuards.ts';
import { resolveActiveApiKeyOwner } from '../services/apiKeyOwner.ts';
import { verifySessionJwt } from '../services/sessionJwt.ts';
import { auth as betterAuth } from '../betterAuth.ts';
import { recordSecurityEvent } from '../services/audit.ts';
import { csrfHeaderMatchesCookie, parseCookies, SESSION_COOKIE_NAME } from '../cookies.ts';
import {
  appendTimeoutClearCookies,
  isSessionIdle,
  SESSION_IDLE_TOUCH_INTERVAL_SECONDS,
  SESSION_TIMEOUT_CODE,
  SESSION_TIMEOUT_ERROR,
} from '../sessionTimeout.ts';

// Ephemeral in-memory HMAC secret for isolated sandbox preview tokens (never written to disk or .env.example).
const SANDBOX_SIGNING_KEY =
  process.env['SANDBOX_SESSION_KEY'] || crypto.randomBytes(32).toString('hex');
const SANDBOX_TOKEN_PREFIX = 'sbx.';

// Sandbox demo tenants a persona token may pin to. Each maps to that demo
// tenant's seeded demo user identity; only these two demo organizations are
// reachable from sandbox personas, never live tenants.
const SANDBOX_DEMO_TENANTS: Record<string, { userId: string; uid: string; email: string; displayName: string }> = {
  [DEMO_ORG_ID]: { userId: DEMO_USER_ID, uid: 'demo_elena_vance', email: 'elena.vance@meridian.example', displayName: 'Elena Vance' },
  [DEMO_ORG_SECONDARY_ID]: { userId: DEMO_HELIOS_USER_ID, uid: 'demo_amara_diallo', email: 'amara.diallo@helios.example', displayName: 'Dr. Amara Diallo' },
};

/** R3-F-06: guests are confined to their proposal surface and privacy rights. */
function enforceExternalParticipantScope(req: AuthedRequest, res: Response): boolean {
  if (req.actor?.role !== 'external_participant') return true;
  if (externalParticipantAllowed(req.method, req.originalUrl || req.path || '')) return true;
  res.status(403).json({ error: 'Guest access is limited to your introduction proposals and privacy settings.' });
  return false;
}

/**
 * Demonstration-sandbox preview feature flag. The sandbox is OFF by default in
 * production: no demo login, no demo workspace access. Operators re-enable it
 * exactly with ALLOW_SANDBOX=true (e.g. CI smoke suites); any other value
 * (unset, 'false', '1', 'TRUE') keeps it disabled so the demo never silently
 * comes back.
 */
export function allowSandbox(): boolean {
  return process.env['ALLOW_SANDBOX'] === 'true';
}

export interface AuthActor {
  userId: string;
  uid: string;
  email: string;
  displayName: string;
  organizationId: string;
  role: RoleKey;
  platformRole: 'user' | 'platform_admin';
  isSandbox: boolean;
  sandboxPersona?: RoleKey;
  accountStatus?: 'active' | 'deactivated' | 'pending_deletion';
  /** Session row id of the presented session JWT (kept alive on account deletion-request). */
  sessionId?: string;
  authSource?: 'api_key' | 'sandbox' | 'bearer' | 'cookie' | 'better_auth';
  sessionExpiresAt?: string;
}

export interface BetterAuthSessionInfo {
  id: string;
  expiresAt: string;
  createdAt?: string;
  updatedAt?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function normalizedOrigin(value: string | undefined): string | null {
  if (!value || value === 'null') return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function cookieOriginAllowed(req: AuthedRequest): boolean {
  const candidate = normalizedOrigin(req.headers.origin) ?? normalizedOrigin(req.headers.referer);
  if (!candidate) return false;
  const allowed = new Set<string>();
  for (const value of [process.env['APP_URL'], process.env['CORS_ORIGIN']]) {
    const origin = normalizedOrigin(value);
    if (origin) allowed.add(origin);
  }
  if (process.env['NODE_ENV'] !== 'production') {
    const host = req.get('host');
    if (host) {
      try {
        allowed.add(new URL(`${req.protocol}://${host}`).origin);
      } catch {
        // Ignore malformed host values; production never relies on this fallback.
      }
    }
  }
  return allowed.has(candidate);
}

export interface AuthedRequest extends Request {
  actor?: AuthActor;
  correlationId?: string;
  /** Raw session JWT from the cookie; used to refresh Set-Cookie on admin surfaces. */
  sessionToken?: string;
  /** Current Better Auth session when authSource === 'better_auth'. */
  betterAuthSession?: BetterAuthSessionInfo;
}

function forwardBetterAuthCookies(headers: Headers, res: Response): void {
  const withSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const cookies = typeof withSetCookie.getSetCookie === 'function' ? withSetCookie.getSetCookie() : [];
  for (const cookie of cookies) res.append('Set-Cookie', cookie);
}

/** Cookie names belonging to Better Auth on this request (production prefixes them __Secure-). */
function betterAuthCookieNames(req: AuthedRequest): string[] {
  return Object.keys(parseCookies(req.headers.cookie)).filter((name) => /better-auth\.session_token$/.test(name));
}

/** Best-effort revocation of a timed-out Better Auth session row. */
async function revokeBetterAuthSessionRow(sessionId: string): Promise<void> {
  if (!sessionId) return;
  await db
    .delete(s.betterAuthSessions)
    .where(and(eq(s.betterAuthSessions.id, sessionId)))
    .catch(() => undefined);
}

/**
 * D4: cheap per-handler re-verification of the presenting session row for long
 * or sensitive mutating handlers (the auth-time re-check can be minutes stale).
 * Returns true when no session-backed credential is presented (API key/sandbox)
 * or the session row is still live; false when it was revoked/expired meanwhile.
 */
export async function sessionStillValid(req: { actor?: AuthActor; betterAuthSession?: BetterAuthSessionInfo }): Promise<boolean> {
  const actor = req.actor;
  if (!actor) return false;
  if (actor.authSource === 'better_auth') {
    const ba = req.betterAuthSession;
    if (!ba?.id) return false;
    const [row] = await bypassScope(() => db.select({ id: s.betterAuthSessions.id }).from(s.betterAuthSessions).where(eq(s.betterAuthSessions.id, ba.id)).limit(1));
    return Boolean(row);
  }
  if (actor.authSource === 'api_key' || actor.authSource === 'sandbox') return true;
  // Synthetic/test actors (and any session-less credential shape) present no
  // session-backed token to re-verify: keep the handler open rather than fail
  // closed on an actor the guard cannot inspect.
  if (!actor.sessionId && !req.betterAuthSession?.id) return true;
  if (!actor.sessionId) return false;
  const [row] = await bypassScope(
    () =>
      db
        .select({ revoked: s.sessions.revoked, expiresAt: s.sessions.expiresAt })
        .from(s.sessions)
        .where(and(eq(s.sessions.id, actor.sessionId as string), eq(s.sessions.userId, actor.userId)))
        .limit(1),
    { userScoped: true },
  );
  if (!row || row.revoked) return false;
  return row.expiresAt.getTime() > Date.now();
}

/**
 * Persist activity for idle-timeout bookkeeping, throttled so active users cost
 * one write per interval. An explicit extend (x-session-extend) bypasses the
 * throttle so "stay signed in" always slides the clock. Returns true when a
 * write actually landed, so callers can freshen their in-request snapshot.
 */
async function touchBetterAuthSessionActivity(
  sessionId: string | undefined,
  userId: string | undefined,
  force = false,
): Promise<boolean> {
  if (!sessionId || !userId) return false;
  const cutoff = force ? undefined : new Date(Date.now() - SESSION_IDLE_TOUCH_INTERVAL_SECONDS * 1000);
  const result = await db
    .update(s.betterAuthSessions)
    .set({ updatedAt: new Date() })
    .where(
      and(
        eq(s.betterAuthSessions.id, sessionId),
        eq(s.betterAuthSessions.userId, userId),
        ...(cutoff ? [lt(s.betterAuthSessions.updatedAt, cutoff)] : []),
      ),
    )
    .catch(() => undefined);
  return Boolean(result?.rowCount && result.rowCount > 0);
}

export function correlationMiddleware(req: AuthedRequest, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-correlation-id'];
  const id =
    typeof incoming === 'string' && incoming.length >= 6 && incoming.length <= 64
      ? incoming.replace(/[^a-zA-Z0-9_-]/g, '')
      : `corr_${crypto.randomBytes(8).toString('hex')}`;
  req.correlationId = id;
  res.setHeader('X-Correlation-Id', id);
  next();
}

export function mintSandboxToken(persona: RoleKey = 'org_admin', tenantId: string = DEMO_ORG_ID): string {
  const identity = SANDBOX_DEMO_TENANTS[tenantId];
  if (!identity) throw new Error('Unknown demonstration tenant.');
  const payload = {
    sub: identity.userId,
    org: tenantId,
    persona,
    sbx: true,
    exp: Date.now() + 8 * 60 * 60 * 1000, // 8 hours
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SANDBOX_SIGNING_KEY).update(encoded).digest('base64url');
  return `${SANDBOX_TOKEN_PREFIX}${encoded}.${sig}`;
}

export function verifySandboxToken(token: string): { persona: RoleKey; tenantId: string } | null {
  if (!token.startsWith(SANDBOX_TOKEN_PREFIX)) return null;
  const raw = token.slice(SANDBOX_TOKEN_PREFIX.length);
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = crypto.createHmac('sha256', SANDBOX_SIGNING_KEY).update(encoded).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      sub?: string;
      org?: string;
      persona?: RoleKey;
      sbx?: boolean;
      exp?: number;
    };
    if (!parsed.sbx || typeof parsed.org !== 'string') return null;
    const tenant = SANDBOX_DEMO_TENANTS[parsed.org];
    // The token's sub must be exactly the demo tenant's seeded demo user: a token
    // minted for another tenant (or a forged sub) fails closed.
    if (!tenant || parsed.sub !== tenant.userId) return null;
    if (!parsed.exp || parsed.exp <= Date.now()) return null;
    const allowedPersonas: RoleKey[] = ['member', 'relationship_manager', 'org_admin', 'platform_admin'];
    // A persona outside the sandbox allow-list must never silently map to
    // org_admin: that would hand an external_participant-style request admin
    // privileges. Fail the token closed instead.
    if (!parsed.persona || !allowedPersonas.includes(parsed.persona)) return null;
    return { persona: parsed.persona, tenantId: parsed.org };
  } catch {
    return null;
  }
}

export async function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  // Path 0: Scoped tenant API key (read-only by default, strictly pinned to member role & org)
  const apiKeyHeader = req.headers['x-api-key'];
  if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim().length > 12) {
    try {
      const hash = hashSecretToken(apiKeyHeader.trim());
      // The key row's organization is unknown until the hash lookup returns, so the
      // lookup runs bypass-scoped; its org scopes every following query.
      const keyRows = await bypassScope(
        () =>
          db
            .select()
            .from(s.apiKeys)
            .where(and(eq(s.apiKeys.keyHash, hash), eq(s.apiKeys.revoked, false))),
        { strictOrg: true },
      );
      const [keyRow] = keyRows;
      if (!keyRow || (keyRow.expiresAt && keyRow.expiresAt.getTime() < Date.now())) {
        res.status(401).json({ error: 'Invalid, expired, or revoked API key.' });
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.status(403).json({ error: 'Workspace API keys are restricted to read-only GET requests.' });
        return;
      }
      // Enforce the key's stored scopes on every API-key request: default-deny.
      // The required scope is read:<resource> for the request's first path segment
      // under /api/v1; a key without that scope (or with unrelated scopes such as
      // admin/write:all) is refused before any tenant data is touched.
      const granted = Array.isArray(keyRow.scopes) ? (keyRow.scopes as string[]) : [];
      const segments = (req.originalUrl || req.path || '').split('?')[0].split('/').filter(Boolean);
      const resource = segments.length > 2 ? segments[2] : '';
      const requiredScope = resource ? `read:${resource}` : '';
      if (!requiredScope || !granted.includes(requiredScope)) {
        res.status(403).json({ error: 'API key scope not granted for this resource.' });
        return;
      }
      await scopeRequestTenant(keyRow.organizationId);
      const owner = await resolveActiveApiKeyOwner(keyRow.userId, keyRow.organizationId, {
        findOwner: async (userId) => {
          const [user] = await db
            .select({
              id: s.users.id,
              status: s.users.status,
              email: s.users.email,
              displayName: s.users.displayName,
            })
            .from(s.users)
            .where(eq(s.users.id, userId));
          return user ?? null;
        },
        findMembership: async (userId, organizationId) => {
          const [membership] = await db
            .select({
              userId: s.organizationMembers.userId,
              organizationId: s.organizationMembers.organizationId,
              status: s.organizationMembers.status,
            })
            .from(s.organizationMembers)
            .where(
              and(
                eq(s.organizationMembers.organizationId, organizationId),
                eq(s.organizationMembers.userId, userId),
              ),
            );
          return membership ?? null;
        },
      });
      if (!owner) {
        res.status(401).json({ error: 'Invalid, expired, or revoked API key.' });
        return;
      }
      if (keyRow.isDemo && !allowSandbox()) {
        res.status(401).json({
          error: 'Demonstration sandbox access is disabled.',
          code: 'DEMO_DISABLED',
        });
        return;
      }
      await db.update(s.apiKeys).set({ lastUsedAt: new Date() }).where(eq(s.apiKeys.id, keyRow.id));
      req.actor = {
        userId: owner.id,
        uid: `apikey_${keyRow.id}`,
        email: owner.email,
        displayName: owner.displayName,
        organizationId: keyRow.organizationId,
        role: 'member',
        platformRole: 'user',
        isSandbox: keyRow.isDemo,
        accountStatus: 'active',
        authSource: 'api_key',
      };
      if (!enforceExternalParticipantScope(req, res)) return;
      next();
      return;
    } catch {
      res.status(401).json({ error: 'API key verification failed.' });
      return;
    }
  }

  const header = req.headers.authorization;
  const bearerToken = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME] || '';
  const token = bearerToken || cookieToken;
  const authSource: 'bearer' | 'cookie' = bearerToken ? 'bearer' : 'cookie';
  const hasBetterAuthCookie = Object.keys(cookies).some((name) => /better-auth\.session_token$/.test(name));

  if (authSource === 'cookie' && token.startsWith(SANDBOX_TOKEN_PREFIX)) {
    res.status(401).json({ error: 'Session token is invalid or expired.' });
    return;
  }

  // Path 1: Isolated synthetic sandbox preview token (pinned strictly to its demo tenant, is_demo=true)
  if (authSource === 'bearer' && token.startsWith(SANDBOX_TOKEN_PREFIX)) {
    // Demonstration sandbox is off by default: the preview token path refuses
    // DEMO_DISABLED before any demo bootstrap or persona resolution runs, so no
    // demo login or demo workspace access is possible without ALLOW_SANDBOX=true.
    if (!allowSandbox()) {
      res.status(401).json({
        error: 'Demonstration sandbox access is disabled.',
        code: 'DEMO_DISABLED',
      });
      return;
    }
    const verified = verifySandboxToken(token);
    if (!verified) {
      res.status(401).json({ error: 'Sandbox session expired or invalid.' });
      return;
    }
    try {
      // Demo bootstrap seeds both demo tenants (cross-tenant synthetic rows), so it
      // runs on a dedicated system client instead of the request's tenant-scoped client.
      await withSystemDb(() => seedDemoWorkspace(false));
      const identity = SANDBOX_DEMO_TENANTS[verified.tenantId];
      req.actor = {
        userId: identity.userId,
        uid: identity.uid,
        email: identity.email,
        displayName: identity.displayName,
        organizationId: verified.tenantId,
        role: verified.persona,
        // Sandbox personas never carry the real platform_admin PG role: persona
        // sessions run tenant-scoped with RLS enforced (see tenantScope/applyTenant).
        platformRole: 'user',
        isSandbox: true,
        sandboxPersona: verified.persona,
        accountStatus: 'active',
        authSource: 'sandbox',
      };
      if (!enforceExternalParticipantScope(req, res)) return;
      next();
      return;
    } catch (err) {
      console.error('Sandbox bootstrap failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Failed to initialize demonstration workspace.' });
      return;
    }
  }

  // Path 2: Better Auth cookie session (authoritative for the React sign-in cutover).
  // Explicit Bearer credentials keep using the legacy JWT path below for API clients.
  if (!bearerToken && hasBetterAuthCookie) {
    try {
      const { headers: refreshedHeaders, response: betterAuthResult } = await betterAuth.api.getSession({
        headers: fromNodeHeaders(req.headers),
        returnHeaders: true,
        query: { disableCookieCache: true },
      });
      forwardBetterAuthCookies(refreshedHeaders, res);
      if (!betterAuthResult) {
        res.status(401).json({ error: 'Session token is invalid or expired.' });
        return;
      }
      // Idle session timeout: the session row's activity clock decides, so a
      // cookie that outlives its idle window (browser left open) still fails
      // closed here instead of riding the absolute better-auth expiry.
      if (isSessionIdle(betterAuthResult.session.updatedAt ?? betterAuthResult.session.createdAt)) {
        await revokeBetterAuthSessionRow(String(betterAuthResult.session.id)).catch(() => undefined);
        appendTimeoutClearCookies(res, betterAuthCookieNames(req));
        res.status(401).json({ error: SESSION_TIMEOUT_ERROR, code: SESSION_TIMEOUT_CODE });
        return;
      }
      if (
        !SAFE_METHODS.has(req.method.toUpperCase()) &&
        !cookieOriginAllowed(req) &&
        !csrfHeaderMatchesCookie(req)
      ) {
        res.status(403).json({ error: 'Cross-site request refused.' });
        return;
      }
      const [userRow] = await db
        .select()
        .from(s.users)
        .where(eq(s.users.id, betterAuthResult.session.userId))
        .limit(1);
      if (!userRow) {
        res.status(401).json({ error: 'Session references an unknown user.' });
        return;
      }
      if (userRow.status === 'deactivated') {
        res.status(403).json({ error: 'This account has been deactivated.' });
        return;
      }
      const isAdmin = userRow.platformRole === 'platform_admin';
      const activeOrgId = userRow.activeOrganizationId || `org_${userRow.id}`;
      await scopeRequestTenant(activeOrgId);
      const [membership] = await db
        .select()
        .from(s.organizationMembers)
        .where(
          and(
            eq(s.organizationMembers.organizationId, activeOrgId),
            eq(s.organizationMembers.userId, userRow.id),
          ),
        )
        .limit(1);
      if ((!membership || membership.status !== 'active') && !isAdmin) {
        res.status(403).json({
          error: membership
            ? 'Your membership in this workspace is not active. Contact your workspace administrator.'
            : 'Your session is no longer valid for this organization.',
        });
        return;
      }
      // Idle bookkeeping: persist activity (throttled; an explicit extend bypasses
      // the throttle) so the timeout clock slides with use. A landed write freshens
      // this request's snapshot so /me reports the new deadline at once.
      const touched =
        req.headers['x-session-probe'] === '1'
          ? false
          : await touchBetterAuthSessionActivity(
              String(betterAuthResult.session.id),
              String(betterAuthResult.session.userId),
              req.headers['x-session-extend'] === '1',
            );
      const sessionExpiresAt = new Date(betterAuthResult.session.expiresAt).toISOString();
      const touchedUpdatedAt = touched ? new Date().toISOString() : undefined;
      req.betterAuthSession = {
        id: String(betterAuthResult.session.id),
        expiresAt: sessionExpiresAt,
        createdAt: betterAuthResult.session.createdAt
          ? new Date(betterAuthResult.session.createdAt).toISOString()
          : undefined,
        updatedAt:
          touchedUpdatedAt ??
          (betterAuthResult.session.updatedAt
            ? new Date(betterAuthResult.session.updatedAt).toISOString()
            : undefined),
        ipAddress: betterAuthResult.session.ipAddress ?? null,
        userAgent: betterAuthResult.session.userAgent ?? null,
      };
      req.actor = {
        userId: userRow.id,
        uid: `sso_${userRow.uid}`,
        email: userRow.email,
        displayName: userRow.displayName,
        organizationId: activeOrgId,
        role: isAdmin ? 'platform_admin' : ((membership?.roleKey as RoleKey) || 'member'),
        platformRole: isAdmin ? 'platform_admin' : 'user',
        isSandbox: false,
        accountStatus: (userRow.status as AuthActor['accountStatus']) || 'active',
        authSource: 'better_auth',
        sessionExpiresAt,
      };
      if (!enforceExternalParticipantScope(req, res)) return;
      next();
      return;
    } catch (err) {
      const statusCode = err instanceof APIError ? Number(err.statusCode) : 0;
      if (statusCode === 401 || statusCode === 403) {
        res.status(401).json({ error: 'Session token is invalid or expired.' });
        return;
      }
      console.error('Better Auth session resolution failed:', err instanceof Error ? err.message : 'Unknown error');
      res.status(503).json({ error: 'Unable to verify your session right now. Please retry.' });
      return;
    }
  }

  // Path 3: Tessera passkey/session JWT (HS256 signed with SESSION_SECRET).
  if (token) {
    const sessionClaims = verifySessionJwt(token);
    if (sessionClaims) {
      try {
        // Pre-scope the claimed org before any membership lookup; the session's
        // org is re-validated against live membership below.
        await scopeRequestTenant(sessionClaims.org);
        const [userRow] = await db.select().from(s.users).where(eq(s.users.id, sessionClaims.sub));
        if (!userRow) {
          res.status(401).json({ error: 'Session references an unknown user.' });
          return;
        }
        if (userRow.status === 'deactivated') {
          res.status(403).json({ error: 'This account has been deactivated.' });
          return;
        }
        // Revocation: every session JWT is bound to its sessions row (sid) and to
        // the account's password-reset token version. A revoked row (logout /
        // password reset) or a version bump (password reset) kills the token even
        // before its 7-day exp; tokens without a binding are refused.
        if (typeof sessionClaims.sid !== 'string' || typeof sessionClaims.v !== 'number') {
          res.status(401).json({ error: 'Session token is invalid or expired.' });
          return;
        }
        const [sessionRow] = await bypassScope(
          () =>
            db
              .select({
                revoked: s.sessions.revoked,
                expiresAt: s.sessions.expiresAt,
                authMethod: s.sessions.authMethod,
                lastSeenAt: s.sessions.lastSeenAt,
                userId: s.sessions.userId,
              })
              .from(s.sessions)
              .where(and(eq(s.sessions.id, sessionClaims.sid as string), eq(s.sessions.userId, sessionClaims.sub)))
              .limit(1),
          { userScoped: true },
        );
        if (!sessionRow || sessionRow.revoked || sessionRow.expiresAt.getTime() <= Date.now()) {
          res.status(401).json({ error: 'Session token is invalid or expired.' });
          return;
        }
        // Idle session timeout for cookie sessions: a browser left open past the
        // idle window fails closed here even though the JWT itself is still valid.
        // Bearer credentials keep the legacy absolute lifetime; only interactive
        // cookie sessions time out on inactivity.
        if (authSource === 'cookie' && isSessionIdle(sessionRow.lastSeenAt)) {
          await bypassScope(() =>
            db
              .update(s.sessions)
              .set({ revoked: true })
              .where(and(eq(s.sessions.id, sessionClaims.sid as string), eq(s.sessions.userId, sessionClaims.sub))),
          ).catch(() => undefined);
          appendTimeoutClearCookies(res, []);
          res.status(401).json({ error: SESSION_TIMEOUT_ERROR, code: SESSION_TIMEOUT_CODE });
          return;
        }
        if (
          authSource === 'cookie' &&
          !SAFE_METHODS.has(req.method.toUpperCase()) &&
          !cookieOriginAllowed(req) &&
          !csrfHeaderMatchesCookie(req)
        ) {
          res.status(403).json({ error: 'Cross-site request refused.' });
          return;
        }
        if (
          req.headers['x-session-probe'] !== '1' &&
          (sessionRow.lastSeenAt.getTime() < Date.now() - 5 * 60 * 1000 || req.headers['x-session-extend'] === '1')
        ) {
          await bypassScope(() =>
            db
              .update(s.sessions)
              .set({ lastSeenAt: new Date() })
              .where(and(eq(s.sessions.id, sessionClaims.sid as string), eq(s.sessions.userId, sessionClaims.sub))),
          ).catch(() => undefined);
        }
        const resetVersion = typeof userRow.passwordResetTokenVersion === 'number' ? userRow.passwordResetTokenVersion : 0;
        if (sessionClaims.v !== resetVersion) {
          res.status(401).json({ error: 'Session token is invalid or expired.' });
          return;
        }
        const isAdmin = userRow.platformRole === 'platform_admin';
        // Honour workspace switches (e.g. accepting an invitation) immediately:
        // the JWT identifies the user, while the live active organization is
        // re-validated against membership on every request.
        const activeOrgId = userRow.activeOrganizationId || sessionClaims.org;
        if (activeOrgId !== sessionClaims.org) {
          await scopeRequestTenant(activeOrgId);
        }
        const [membershipSso] = await db
          .select()
          .from(s.organizationMembers)
          .where(
            and(
              eq(s.organizationMembers.organizationId, activeOrgId),
              eq(s.organizationMembers.userId, userRow.id),
            ),
          );
        if ((!membershipSso || membershipSso.status !== 'active') && !isAdmin) {
          res.status(403).json({
            error: membershipSso
              ? 'Your membership in this workspace is not active. Contact your workspace administrator.'
              : 'Your session is no longer valid for this organization.',
          });
          return;
        }
        if (authSource === 'cookie') req.sessionToken = token;
        req.actor = {
          userId: userRow.id,
          uid: `sso_${userRow.uid}`,
          email: userRow.email,
          displayName: userRow.displayName,
          organizationId: activeOrgId,
          role: isAdmin ? 'platform_admin' : ((membershipSso?.roleKey as RoleKey) || 'member'),
          platformRole: isAdmin ? 'platform_admin' : 'user',
          isSandbox: false,
          accountStatus: (userRow.status as AuthActor['accountStatus']) || 'active',
          sessionId: typeof sessionClaims.sid === 'string' ? sessionClaims.sid : undefined,
          authSource,
          sessionExpiresAt: sessionRow.expiresAt.toISOString(),
        };
        if (!enforceExternalParticipantScope(req, res)) return;
        next();
        return;
      } catch (err) {
        console.error('Session JWT identity resolution failed:', err instanceof Error ? err.message : 'Unknown error');
        res.status(500).json({ error: 'Unable to verify your account access.' });
        return;
      }
    }

    res.status(401).json({ error: 'Session token is invalid or expired.' });
    return;
  }

  res.status(401).json({ error: 'Authentication required. Please sign in.' });
}

// Sandbox platform_admin personas may preview the platform console routes under
// /api/v1/platform/* only, pinned to their own demo tenant by every route's
// organization_id filter plus tenant-scoped RLS (no app_bypass, no SET ROLE);
// every other path stays off-limits for personas.
export function isSandboxPlatformPreviewRoute(req: { originalUrl?: string; path?: string }): boolean {
  const p = String(req.originalUrl || req.path || '').split('?')[0];
  return p.startsWith('/api/v1/platform/');
}

export function hasRoleAccess(req: AuthedRequest, allowed: RoleKey[]): boolean {
  const actor = req.actor;
  if (!actor) return false;
  // A sandbox persona must never satisfy a platform_admin requirement outside
  // the sandbox preview platform routes (/api/v1/platform/*), which stay
  // pinned to the persona's own demo tenant. Persona roles stay demo-only
  // everywhere else.
  if (
    actor.isSandbox &&
    allowed.includes('platform_admin') &&
    actor.role === 'platform_admin' &&
    !isSandboxPlatformPreviewRoute(req)
  ) {
    return false;
  }
  const platformAdminOk =
    allowed.includes('platform_admin') && actor.platformRole === 'platform_admin' && !actor.isSandbox;
  // Platform privilege is users.platform_role === 'platform_admin' only: a
  // membership roleKey of platform_admin (legacy rows or future migration
  // paths) must never satisfy the platform_admin key. The one exception is the
  // sandbox persona preview itself, which stays demo-only and preview-route
  // scoped exactly like the guard above.
  const membershipPlatformOk =
    actor.isSandbox && allowed.includes('platform_admin') && actor.role === 'platform_admin';
  const roleOk =
    allowed.includes(actor.role) && actor.role !== 'platform_admin';
  return roleOk || platformAdminOk || membershipPlatformOk;
}

export function requireRole(...allowed: RoleKey[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const actor = req.actor;
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (hasRoleAccess(req, allowed)) {
      next();
      return;
    }
    res.status(403).json({
      error: "You don't have permission for this area.",
    });
  };
}

/** Organization administrators (or platform operators) only. */
export const requireOrgAdmin = requireRole('org_admin', 'platform_admin');

/** Platform operators only. */
export const requirePlatformAdmin = requireRole('platform_admin');

/**
 * Billing managers are organization admins, platform operators, or the owner
 * of a self-serve personal workspace (`org_<userId>`).
 */
export function requireBillingAccess(req: AuthedRequest, res: Response, next: NextFunction): void {
  const actor = req.actor;
  if (!actor) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  // Sandbox platform_admin personas may preview the platform console routes
  // only (/api/v1/platform/*); billing outside the preview stays off-limits for
  // personas exactly like hasRoleAccess enforces for requireRole guards.
  if (
    actor.isSandbox &&
    actor.role === 'platform_admin' &&
    !isSandboxPlatformPreviewRoute(req)
  ) {
    res.status(403).json({
      error: 'Sandbox preview is read-only for platform administration.',
      code: 'SANDBOX_READ_ONLY',
    });
    return;
  }
  if (canManageBilling(actor)) {
    next();
    return;
  }
  res.status(403).json({
    error: 'Only workspace administrators or personal workspace owners can manage billing.',
  });
}
