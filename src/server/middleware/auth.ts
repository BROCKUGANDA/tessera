import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { eq, and } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { scopeRequestTenant, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import {
  DEMO_ORG_ID,
  DEMO_USER_ID,
  seedDemoWorkspace,
  provisionRealUserWorkspace,
} from '../../db/seed.ts';
import type { RoleKey } from '../../domain/policyEngine.ts';
import { hashSecretToken } from '../../domain/securityGuards.ts';
import { shouldBootstrapPlatformAdmin } from '../services/adminBootstrap.ts';
import { resolveActiveApiKeyOwner } from '../services/apiKeyOwner.ts';
import { recordSecurityEvent } from '../services/audit.ts';
import { getAuth0IdentityKey, isTrustedMutationOrigin } from '../services/auth0.ts';

// Ephemeral in-memory HMAC secret for isolated sandbox preview tokens (never written to disk or .env.example).
const SANDBOX_SIGNING_KEY =
  process.env['SANDBOX_SESSION_KEY'] || crypto.randomBytes(32).toString('hex');
const SANDBOX_TOKEN_PREFIX = 'sbx.';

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
}

export interface AuthedRequest extends Request {
  actor?: AuthActor;
  correlationId?: string;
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

export function mintSandboxToken(persona: RoleKey = 'org_admin'): string {
  const payload = {
    sub: DEMO_USER_ID,
    org: DEMO_ORG_ID,
    persona,
    sbx: true,
    exp: Date.now() + 8 * 60 * 60 * 1000, // 8 hours
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SANDBOX_SIGNING_KEY).update(encoded).digest('base64url');
  return `${SANDBOX_TOKEN_PREFIX}${encoded}.${sig}`;
}

export function verifySandboxToken(token: string): { persona: RoleKey } | null {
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
    if (!parsed.sbx || parsed.sub !== DEMO_USER_ID || parsed.org !== DEMO_ORG_ID) return null;
    if (!parsed.exp || parsed.exp <= Date.now()) return null;
    const allowedPersonas: RoleKey[] = ['member', 'relationship_manager', 'org_admin', 'platform_admin'];
    const persona = parsed.persona && allowedPersonas.includes(parsed.persona) ? parsed.persona : 'org_admin';
    return { persona };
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
      const keyRows = await bypassScope(() =>
        db
          .select()
          .from(s.apiKeys)
          .where(and(eq(s.apiKeys.keyHash, hash), eq(s.apiKeys.revoked, false))),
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
      };
      next();
      return;
    } catch {
      res.status(401).json({ error: 'API key verification failed.' });
      return;
    }
  }

  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';

  // Path 1: Isolated synthetic sandbox preview token (pinned strictly to DEMO_ORG_ID is_demo=true)
  if (token.startsWith(SANDBOX_TOKEN_PREFIX)) {
    const verified = verifySandboxToken(token);
    if (!verified) {
      res.status(401).json({ error: 'Sandbox session expired or invalid.' });
      return;
    }
    try {
      await seedDemoWorkspace(false);
      req.actor = {
        userId: DEMO_USER_ID,
        uid: 'demo_elena_vance',
        email: 'elena.vance@meridian.example',
        displayName: 'Elena Vance',
        organizationId: DEMO_ORG_ID,
        role: verified.persona,
        platformRole: verified.persona === 'platform_admin' ? 'platform_admin' : 'user',
        isSandbox: true,
        sandboxPersona: verified.persona,
        accountStatus: 'active',
      };
      next();
      return;
    } catch (err) {
      console.error('Sandbox bootstrap failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Failed to initialize demonstration workspace.' });
      return;
    }
  }

  // Normal user sessions are accepted only from the Auth0 SDK's server-verified cookie.
  const oidc = req.oidc;
  if (!oidc?.isAuthenticated() || !oidc.user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  if (!isTrustedMutationOrigin(req.method, req.get('origin'), process.env['APP_BASE_URL'] || '')) {
    res.status(403).json({ error: 'Cookie-authenticated requests must originate from the application origin.' });
    return;
  }

  const profile = oidc.user as Record<string, unknown>;
  const claims = oidc.idTokenClaims as Record<string, unknown> | undefined;
  const issuer = typeof claims?.iss === 'string' ? claims.iss : '';
  const subject = typeof profile['sub'] === 'string' ? profile['sub'] : '';
  if (!issuer || !subject) {
    res.status(401).json({ error: 'The Auth0 session is missing required identity claims.' });
    return;
  }

  const uid = getAuth0IdentityKey(issuer, subject);
  const emailFromProfile = typeof profile['email'] === 'string' ? profile['email'].trim().toLowerCase() : '';
  const email = emailFromProfile || `auth0-${crypto.createHash('sha256').update(uid).digest('hex')}@user.local`;
  const displayName =
    (typeof profile['name'] === 'string' && profile['name'].trim()) ||
    (typeof profile['nickname'] === 'string' && profile['nickname'].trim()) ||
    (emailFromProfile ? emailFromProfile.split('@')[0] : 'Member');
  const emailVerified = profile['email_verified'] === true;

  try {
    const [userRow] = await db
      .insert(s.users)
      .values({
        id: `usr_${crypto.randomBytes(10).toString('hex')}`,
        uid,
        email,
        displayName,
        emailVerified,
        platformRole: shouldBootstrapPlatformAdmin(email, emailVerified) ? 'platform_admin' : 'user',
        onboardingCompleted: false,
        isDemo: false,
      })
      .onConflictDoUpdate({
        target: s.users.uid,
        set: { email, displayName, emailVerified, updatedAt: new Date() },
      })
      .returning();

    await scopeRequestTenant(userRow.activeOrganizationId ?? `org_${userRow.id}`);
    let orgId = userRow.activeOrganizationId;
    if (!orgId) {
      orgId = await provisionRealUserWorkspace(userRow.id, userRow.email, userRow.displayName);
      await db
        .update(s.users)
        .set({ activeOrganizationId: orgId, updatedAt: new Date() })
        .where(eq(s.users.id, userRow.id));
    }

    const [membership] = await db
      .select()
      .from(s.organizationMembers)
      .where(and(eq(s.organizationMembers.organizationId, orgId), eq(s.organizationMembers.userId, userRow.id)));
    if (userRow.status === 'deactivated') {
      res.status(403).json({ error: 'This account has been deactivated.' });
      return;
    }
    const platformAdmin = userRow.platformRole === 'platform_admin';
    if ((!membership || membership.status !== 'active') && !platformAdmin) {
      res.status(403).json({
        error: membership
          ? 'Your membership in this workspace is not active. Contact your workspace administrator.'
          : 'Your account is no longer a member of this workspace.',
      });
      return;
    }

    req.actor = {
      userId: userRow.id,
      uid,
      email: userRow.email,
      displayName: userRow.displayName,
      organizationId: orgId,
      role: platformAdmin ? 'platform_admin' : ((membership?.roleKey as RoleKey) || 'member'),
      platformRole: platformAdmin ? 'platform_admin' : 'user',
      isSandbox: false,
      accountStatus: (userRow.status as AuthActor['accountStatus']) || 'active',
    };
    next();
    return;
  } catch (err) {
    console.error('Auth0 session identity resolution failed:', err instanceof Error ? err.message : 'Unknown error');
    await bypassScope(() =>
      recordSecurityEvent({
        severity: 'low',
        eventType: 'auth.auth0_identity_resolution_failed',
        summary: 'A verified Auth0 session could not be resolved to an active Tessera identity.',
        isDemo: false,
      }).catch(() => undefined),
    );
    res.status(500).json({ error: 'Unable to verify your account access.' });
    return;
  }

}

export function requireRole(...allowed: RoleKey[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const actor = req.actor;
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (allowed.includes(actor.role) || (allowed.includes('platform_admin') && actor.platformRole === 'platform_admin')) {
      next();
      return;
    }
    res.status(403).json({
      error: `Access denied. Required role: ${allowed.join(' or ')}.`,
    });
  };
}
