import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { eq, and } from 'drizzle-orm';
import { adminAuth } from '../../lib/firebase-admin.ts';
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
import { verifySessionJwt } from '../services/workos.ts';
import { recordSecurityEvent } from '../services/audit.ts';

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
      await scopeRequestTenant(keyRow.organizationId);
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
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token is empty.' });
    return;
  }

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

  // Path 3: Tessera SSO session JWT (HS256 signed with SESSION_SECRET, issued
  // after a verified WorkOS SSO callback). Never accepted for sandbox tenants.
  const sessionClaims = verifySessionJwt(token);
  if (sessionClaims) {
    // Pre-scope the claimed org before any membership lookup: the session's org is
    // only re-validated against live membership below (revoked/demoted still 401s),
    // but the lookup itself must not fail closed under a least-privilege runtime.
    await scopeRequestTenant(sessionClaims.org);
    const [userRow] = await db.select().from(s.users).where(eq(s.users.id, sessionClaims.sub));
    if (!userRow) {
      res.status(401).json({ error: 'SSO session references an unknown user.' });
      return;
    }
    if (userRow.status === 'deactivated') {
      res.status(403).json({ error: 'This account has been deactivated.' });
      return;
    }
    // Re-validate the session's org/role against live membership instead of
    // trusting the JWT claims: revoked, suspended or demoted memberships take
    // effect immediately and stale tokens cannot cross tenants.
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
          : 'SSO session is no longer valid for this organization.',
      });
      return;
    }
    const roleKey = (membershipSso?.roleKey as RoleKey) || 'member';
    req.actor = {
      userId: userRow.id,
      uid: `sso_${userRow.uid}`,
      email: userRow.email,
      displayName: userRow.displayName,
      organizationId: activeOrgId,
      role: isAdmin ? 'platform_admin' : roleKey,
      platformRole: isAdmin ? 'platform_admin' : 'user',
      isSandbox: false,
      accountStatus: (userRow.status as AuthActor['accountStatus']) || 'active',
    };
    next();
    return;
  }

  // Path 2: Cryptographically verified Firebase Auth ID token
  try {
    const decoded = await adminAuth.verifyIdToken(token, true);
    const email = (decoded.email ?? '').toLowerCase();
    const displayName = decoded.name || (email ? email.split('@')[0] : 'Member');
    const emailVerified = Boolean(decoded.email_verified);
    const existing = await db.select().from(s.users).where(eq(s.users.uid, decoded.uid));
    let userRow = existing[0];

    if (!userRow) {
      const newUserId = `usr_${crypto.randomBytes(10).toString('hex')}`;
      const inserted = await db
        .insert(s.users)
        .values({
          id: newUserId,
          uid: decoded.uid,
          email: email || `${decoded.uid}@user.local`,
          displayName,
          emailVerified: Boolean(decoded.email_verified),
          platformRole: shouldBootstrapPlatformAdmin(email, emailVerified) ? 'platform_admin' : 'user',
          onboardingCompleted: false,
          isDemo: false,
        })
        .onConflictDoUpdate({
          target: s.users.uid,
          set: {
            email: email || `${decoded.uid}@user.local`,
            displayName,
            emailVerified: Boolean(decoded.email_verified),
            updatedAt: new Date(),
          },
        })
        .returning();
      userRow = inserted[0];
    }

    // Pre-scope the resolved workspace org before provisioning / membership lookups:
    // RLS-covered rows fail closed with the tenant GUC unset under a least-privilege
    // runtime, and provisioning inserts the new workspace's own org rows.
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
      .where(
        and(
          eq(s.organizationMembers.organizationId, orgId),
          eq(s.organizationMembers.userId, userRow.id),
        ),
      );
    if (userRow.status === 'deactivated') {
      res.status(403).json({ error: 'This account has been deactivated.' });
      return;
    }
    const platformAdminRow = userRow.platformRole === 'platform_admin';
    if ((!membership[0] || membership[0].status !== 'active') && !platformAdminRow) {
      res.status(403).json({
        error: membership[0]
          ? 'Your membership in this workspace is not active. Contact your workspace administrator.'
          : 'Your account is no longer a member of this workspace.',
      });
      return;
    }
    const roleKey = (membership[0]?.roleKey as RoleKey) || (platformAdminRow ? 'platform_admin' : 'member');
    const platformRole = userRow.platformRole === 'platform_admin' ? 'platform_admin' : 'user';

    req.actor = {
      userId: userRow.id,
      uid: decoded.uid,
      email: userRow.email,
      displayName: userRow.displayName,
      organizationId: orgId,
      role: platformRole === 'platform_admin' ? 'platform_admin' : roleKey,
      platformRole,
      isSandbox: false,
      accountStatus: (userRow.status as AuthActor['accountStatus']) || 'active',
    };
    next();
  } catch (err) {
    console.error('Firebase token verification failed:', err instanceof Error ? err.message : err);
    await bypassScope(() =>
      recordSecurityEvent({
        severity: 'low',
        eventType: 'auth.token_verification_failed',
        summary: 'Firebase ID token verification failed for a sign-in attempt.',
        isDemo: false,
      }).catch(() => undefined),
    );
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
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
