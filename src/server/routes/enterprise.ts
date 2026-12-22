import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db, scopeRequestTenant, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { seedComplianceControlsForOrg } from '../../db/seedExpansion.ts';
import {
  SUBPROCESSORS,
  buildSamlSpMetadataXml,
  parseCsvContacts,
  parseVCardContacts,
  serializeCsvSafe,
} from '../../domain/billingAndTools.ts';
import {
  generatePrefixedToken,
  hashSecretToken,
  validateExternalUrl,
  assertSafeOutboundUrl,
} from '../../domain/securityGuards.ts';
import { encryptWebhookSecret, decryptWebhookSecret } from '../services/webhookSecrets.ts';
import { contactImportRequestSchema } from '../services/contactImport.ts';
import { requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { fireAndForget, sendComplianceRequestConfirmationEmail, sendInvitationAcceptedEmail, sendInvitationEmail, sendOpsNotificationEmail, supportOpsEmail } from '../services/email.ts';
import { featureGate, seatRoom } from '../services/entitlements.ts';
import { roleConsumesSeat } from '../../domain/entitlements.ts';

function getAppOrigin(req: Request): string {
  const configured = (process.env['APP_URL'] || '').trim().replace(/\/$/, '');
  if (configured && configured.startsWith('http')) return configured;
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

const OAUTH_PROVIDERS: Record<
  string,
  { name: string; clientIdEnv: string; clientSecretEnv: string; authUrl: string; scopes: string[] }
> = {
  google_workspace: {
    name: 'Google Workspace (Gmail & Calendar)',
    clientIdEnv: 'GOOGLE_OAUTH_CLIENT_ID',
    clientSecretEnv: 'GOOGLE_OAUTH_CLIENT_SECRET',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/gmail.metadata', 'https://www.googleapis.com/auth/calendar.readonly'],
  },
  microsoft_365: {
    name: 'Microsoft 365 (Outlook & Graph)',
    clientIdEnv: 'MICROSOFT_CLIENT_ID',
    clientSecretEnv: 'MICROSOFT_CLIENT_SECRET',
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    scopes: ['openid', 'email', 'Calendars.Read', 'Contacts.Read'],
  },
  hubspot: {
    name: 'HubSpot CRM',
    clientIdEnv: 'HUBSPOT_CLIENT_ID',
    clientSecretEnv: 'HUBSPOT_CLIENT_SECRET',
    authUrl: 'https://app.hubspot.com/oauth/authorize',
    scopes: ['crm.objects.contacts.read', 'crm.objects.companies.read'],
  },
  salesforce: {
    name: 'Salesforce CRM',
    clientIdEnv: 'SALESFORCE_CLIENT_ID',
    clientSecretEnv: 'SALESFORCE_CLIENT_SECRET',
    authUrl: 'https://login.salesforce.com/services/oauth2/authorize',
    scopes: ['api', 'openid', 'email'],
  },
  slack: {
    name: 'Slack Workspace',
    clientIdEnv: 'SLACK_CLIENT_ID',
    clientSecretEnv: 'SLACK_CLIENT_SECRET',
    authUrl: 'https://slack.com/oauth/v2/authorize',
    scopes: ['users:read', 'users:read.email'],
  },
};

function hasEnv(name: string): boolean {
  return Boolean((process.env[name] || '').trim().length >= 6);
}

// ============================================================================
// WORKING SCIM 2.0 PROVISIONING ENDPOINT (/api/scim/v2/*)
// ============================================================================
export function createScimRouter(): Router {
  const router = Router();

  // Verifies signed JWT bearer tokens (FortiOS-style gen-token):
  //   - HS256/384/512 with SCIM_JWT_SECRET (pre-shared key)
  //   - RS256/384/512 with SCIM_JWT_PUBLIC_KEY (certificate public key)
  function verifyScimJwt(raw: string): { ok: boolean; reason?: string } {
    const parts = raw.split('.');
    if (parts.length !== 3) return { ok: false, reason: 'Malformed JWT.' };
    let header: { alg?: string };
    let payload: { exp?: number; iat?: number };
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      return { ok: false, reason: 'Malformed JWT segments.' };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= 0) return { ok: false, reason: 'Token missing expiry.' };
    if (payload.exp * 1000 < Date.now()) return { ok: false, reason: 'Token expired.' };
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], 'base64url');
    const alg = header.alg || '';
    try {
      if (alg.startsWith('HS')) {
        const secret = (process.env['SCIM_JWT_SECRET'] || '').trim();
        if (!secret) return { ok: false, reason: 'SCIM_JWT_SECRET not configured.' };
        const expected = crypto.createHmac(alg === 'HS384' ? 'sha384' : alg === 'HS512' ? 'sha512' : 'sha256', secret).update(signingInput).digest();
        return crypto.timingSafeEqual(expected, signature) ? { ok: true } : { ok: false, reason: 'Invalid signature.' };
      }
      if (alg.startsWith('RS')) {
        const publicKey = (process.env['SCIM_JWT_PUBLIC_KEY'] || '').replace(/\\n/g, '\n').trim();
        if (!publicKey) return { ok: false, reason: 'SCIM_JWT_PUBLIC_KEY not configured.' };
        const hash = alg === 'RS384' ? 'sha384' : alg === 'RS512' ? 'sha512' : 'sha256';
        return crypto.verify(hash, signingInput, publicKey, signature) ? { ok: true } : { ok: false, reason: 'Invalid signature.' };
      }
      return { ok: false, reason: `Unsupported alg ${alg}.` };
    } catch {
      return { ok: false, reason: 'Signature verification failed.' };
    }
  }

  async function authScim(req: Request, res: Response): Promise<typeof s.scimTokens.$inferSelect | null> {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
      res.status(401).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Bearer SCIM token required.', status: '401' });
      return null;
    }
    const raw = header.slice(7).trim();

    // Signed JWT bearer token path (FortiOS / enterprise IdP generated).
    if (raw.split('.').length === 3 && (process.env['SCIM_JWT_SECRET'] || process.env['SCIM_JWT_PUBLIC_KEY'])) {
      const jwt = verifyScimJwt(raw);
      if (!jwt.ok) {
        res.status(401).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: jwt.reason || 'Invalid bearer token.', status: '401' });
        return null;
      }
      // JWT bearer is trusted for the configured SCIM tenant only.
      const tenantId = (process.env['SCIM_JWT_TENANT_ID'] || '').trim();
      if (!tenantId) {
        res.status(500).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'SCIM_JWT_TENANT_ID not configured.', status: '500' });
        return null;
      }
      await scopeRequestTenant(tenantId);
      const [tok] = await db.select().from(s.scimTokens).where(and(eq(s.scimTokens.organizationId, tenantId), eq(s.scimTokens.revoked, false))).limit(1);
      if (!tok) {
        res.status(401).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'No active SCIM provisioning token for the configured tenant.', status: '401' });
        return null;
      }
      await db.update(s.scimTokens).set({ lastUsedAt: new Date() }).where(eq(s.scimTokens.id, tok.id));
      return tok;
    }

    const hash = hashSecretToken(raw);
    // The token row's organization is unknown until the hash lookup returns, so the
    // lookup runs bypass-scoped; its org scopes every following query.
    const tokRows = await bypassScope(() =>
      db
        .select()
        .from(s.scimTokens)
        .where(and(eq(s.scimTokens.tokenHash, hash), eq(s.scimTokens.revoked, false))),
    );
    const [tok] = tokRows;
    if (!tok) {
      res.status(401).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Invalid or revoked SCIM token.', status: '401' });
      return null;
    }
    await scopeRequestTenant(tok.organizationId);
    await db.update(s.scimTokens).set({ lastUsedAt: new Date() }).where(eq(s.scimTokens.id, tok.id));
    return tok;
  }

  router.get('/Users', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    try {
      const members = await db
        .select()
        .from(s.organizationMembers)
        .where(eq(s.organizationMembers.organizationId, tok.organizationId));
      const memberUserIds = members.map((m) => m.userId);
      const allUsers =
        memberUserIds.length > 0
          ? await db
              .select({ id: s.users.id, email: s.users.email, displayName: s.users.displayName, status: s.users.status })
              .from(s.users)
              .where(inArray(s.users.id, memberUserIds))
          : [];
      const uMap = new Map(allUsers.map((u) => [u.id, u]));
      const resources = members.map((m) => {
        const u = uMap.get(m.userId);
        return {
          schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
          id: m.userId,
          userName: u?.email || m.userId,
          displayName: u?.displayName || 'Member',
          active: m.status === 'active',
          emails: u?.email ? [{ value: u.email, primary: true }] : [],
          meta: { resourceType: 'User' },
        };
      });
      await db.insert(s.scimSyncLogs).values({
        id: `scim_log_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tok.organizationId,
        method: 'GET',
        resourcePath: '/api/scim/v2/Users',
        statusCode: 200,
        summary: `Listed ${resources.length} directory user(s).`,
        isDemo: tok.isDemo,
      });
      res.setHeader('Content-Type', 'application/scim+json');
      res.json({
        schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
        totalResults: resources.length,
        itemsPerPage: resources.length,
        startIndex: 1,
        Resources: resources,
      });
    } catch {
      res.status(500).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Unable to list users.', status: '500' });
    }
  });

  router.post('/Users', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    try {
      const body = req.body as { userName?: string; displayName?: string; active?: boolean };
      if (body.active !== false) {
        if (!(await seatRoom(res, tok.organizationId, 1))) return;
      }
      const email = String(body.userName || '').trim().toLowerCase();
      const displayName = String(body.displayName || email.split('@')[0] || 'Provisioned User').trim().slice(0, 120);
      if (!email || !email.includes('@')) {
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Valid userName (email) required.', status: '400' });
        return;
      }
      const userId = `usr_scim_${crypto.randomBytes(8).toString('hex')}`;
      const [created] = await db
        .insert(s.users)
        .values({
          id: userId,
          uid: `scim_${crypto.randomBytes(8).toString('hex')}`,
          email,
          displayName,
          emailVerified: false,
          platformRole: 'user',
          status: body.active === false ? 'deactivated' : 'active',
          onboardingCompleted: false,
          activeOrganizationId: tok.organizationId,
          isDemo: tok.isDemo,
        })
        .returning();
      await db.insert(s.organizationMembers).values({
        id: `om_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tok.organizationId,
        userId: created.id,
        roleKey: 'member',
        department: 'Directory Synced',
        status: body.active === false ? 'suspended' : 'active',
      });
      await db.insert(s.scimSyncLogs).values({
        id: `scim_log_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tok.organizationId,
        method: 'POST',
        resourcePath: '/api/scim/v2/Users',
        statusCode: 201,
        summary: `Provisioned user ${email} as member.`,
        isDemo: tok.isDemo,
      });
      res.status(201).setHeader('Content-Type', 'application/scim+json').json({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        id: created.id,
        userName: created.email,
        displayName: created.displayName,
        active: body.active !== false,
      });
    } catch {
      res.status(500).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Unable to provision user.', status: '500' });
    }
  });

  router.patch('/Users/:id', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    try {
      const targetUserId = String(req.params.id);
      const body = req.body as { active?: boolean; Operations?: Array<{ path?: string; value?: unknown }> };
      let active: boolean | undefined = typeof body.active === 'boolean' ? body.active : undefined;
      if (Array.isArray(body.Operations)) {
        for (const op of body.Operations) {
          if (op.path === 'active' && typeof op.value === 'boolean') active = op.value;
          if (typeof op.value === 'object' && op.value && 'active' in op.value) {
            active = Boolean((op.value as { active: unknown }).active);
          }
        }
      }
      const [before] = await db
        .select({ status: s.organizationMembers.status, roleKey: s.organizationMembers.roleKey })
        .from(s.organizationMembers)
        .where(
          and(
            eq(s.organizationMembers.organizationId, tok.organizationId),
            eq(s.organizationMembers.userId, targetUserId),
          ),
        )
        .limit(1);
      const activating = active !== false && before && before.status !== 'active' && roleConsumesSeat(before.roleKey);
      if (activating && !(await seatRoom(res, tok.organizationId, 1))) return;
      const [updated] = await db
        .update(s.organizationMembers)
        .set({ status: active === false ? 'suspended' : 'active' })
        .where(
          and(
            eq(s.organizationMembers.organizationId, tok.organizationId),
            eq(s.organizationMembers.userId, targetUserId),
          ),
        )
        .returning();
      if (!updated) {
        res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'User not found in tenant.', status: '404' });
        return;
      }
      await db.insert(s.scimSyncLogs).values({
        id: `scim_log_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tok.organizationId,
        method: 'PATCH',
        resourcePath: `/api/scim/v2/Users/${targetUserId}`,
        statusCode: 200,
        summary: `Updated user ${targetUserId} status to ${updated.status}.`,
        isDemo: tok.isDemo,
      });
      res.setHeader('Content-Type', 'application/scim+json').json({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        id: targetUserId,
        active: updated.status === 'active',
      });
    } catch {
      res.status(500).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Unable to update user.', status: '500' });
    }
  });

  return router;
}

// ============================================================================
// PROTECTED ENTERPRISE ROUTER (/api/v1/*)
// ============================================================================
export function createEnterpriseRouter(): Router {
  const router = Router();

  // --- INVITATIONS & MEMBERS ---
  router.get('/org/invitations', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const rows = await db
        .select()
        .from(s.workspaceInvitations)
        .where(eq(s.workspaceInvitations.organizationId, req.actor!.organizationId))
        .orderBy(desc(s.workspaceInvitations.createdAt));
      res.json({ invitations: rows });
    } catch {
      res.status(500).json({ error: 'Unable to load invitations.' });
    }
  });

  router.post('/org/invitations', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        email: z.string().email().max(160),
        roleKey: z.enum(['member', 'relationship_manager', 'org_admin', 'external_participant']).default('member'),
        teamId: z.string().nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invitation details.' });
        return;
      }
      // Entitlement: every seat-consuming invitation reserves one of the plan's seats.
      if (roleConsumesSeat(parsed.data.roleKey)) {
        const room = await seatRoom(res, actor.organizationId, 1);
        if (!room) return;
      }
      const tok = generatePrefixedToken('inv_');
      const [created] = await db
        .insert(s.workspaceInvitations)
        .values({
          id: `winv_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          email: parsed.data.email.toLowerCase(),
          roleKey: parsed.data.roleKey,
          teamId: parsed.data.teamId || null,
          invitedByUserId: actor.userId,
          invitedByName: actor.displayName,
          tokenHash: tok.hash,
          status: 'pending',
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
          isDemo: actor.isSandbox,
        })
        .returning();

      const inviteUrl = `${getAppOrigin(req)}/auth/invitation?token=${encodeURIComponent(tok.raw)}`;
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'org.invitation_created',
        resourceType: 'workspace_invitation',
        resourceId: created.id,
        summary: `Invited ${created.email} with role ${created.roleKey}.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      if (!actor.isSandbox) {
        const [orgRow] = await db
          .select({ name: s.organizations.name })
          .from(s.organizations)
          .where(eq(s.organizations.id, actor.organizationId))
          .limit(1);
        const orgName = orgRow?.name || 'Tessera Workspace';
        const roleLabel = created.roleKey.replace(/_/g, ' ');
        fireAndForget('invitation-user', () => sendInvitationEmail(created.email, orgName, inviteUrl, actor.displayName, roleLabel));
        fireAndForget('invitation-founder', () =>
          sendOpsNotificationEmail(
            supportOpsEmail(),
            `Workspace invitation sent: ${created.email} → ${orgName}`,
            created.id,
            [
              ['Workspace', orgName],
              ['Invitee', created.email],
              ['Role', roleLabel],
              ['Invited by', actor.displayName],
            ],
          ),
        );
      }
      res.status(201).json({ invitation: created, inviteUrl });
    } catch {
      res.status(500).json({ error: 'Unable to create invitation.' });
    }
  });

  router.delete('/org/invitations/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [updated] = await db
        .update(s.workspaceInvitations)
        .set({ status: 'revoked' })
        .where(
          and(
            eq(s.workspaceInvitations.id, String(req.params.id)),
            eq(s.workspaceInvitations.organizationId, actor.organizationId),
          ),
        )
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Invitation not found.' });
        return;
      }
      res.json({ invitation: updated });
    } catch {
      res.status(500).json({ error: 'Unable to revoke invitation.' });
    }
  });

  router.get('/org/members', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const memberRows = await db
        .select()
        .from(s.organizationMembers)
        .where(eq(s.organizationMembers.organizationId, actor.organizationId));
      const memberUserIds = memberRows.map((m) => m.userId);
      const teamRows = await db.select().from(s.teams).where(eq(s.teams.organizationId, actor.organizationId));
      const tMap = new Map(teamRows.map((t) => [t.id, t.name]));
      const userRows =
        memberUserIds.length > 0
          ? await db
              .select({ id: s.users.id, email: s.users.email, displayName: s.users.displayName })
              .from(s.users)
              .where(inArray(s.users.id, memberUserIds))
          : [];
      const uMap = new Map(userRows.map((u) => [u.id, u]));
      res.json({
        members: memberRows.map((m) => ({
          id: m.id,
          userId: m.userId,
          roleKey: m.roleKey,
          status: m.status,
          teamId: m.teamId ?? null,
          teamName: (m.teamId && tMap.get(m.teamId)) || 'Unassigned',
          email: uMap.get(m.userId)?.email || 'invited@example.com',
          displayName: uMap.get(m.userId)?.displayName || 'Invited member',
          department: m.department,
        })),
      });
    } catch {
      res.status(500).json({ error: 'Unable to load members.' });
    }
  });

  router.patch('/org/members/:memberId', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        roleKey: z.enum(['member', 'relationship_manager', 'org_admin', 'external_participant']).optional(),
        status: z.enum(['active', 'suspended']).optional(),
        department: z.string().max(80).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid member update.' });
        return;
      }
      // Entitlement: reactivating a seat-consuming member (or converting an
      // external participant into a paid seat) must fit the plan's seats.
      const [before] = await db
        .select({ roleKey: s.organizationMembers.roleKey, status: s.organizationMembers.status })
        .from(s.organizationMembers)
        .where(
          and(
            eq(s.organizationMembers.id, String(req.params.memberId)),
            eq(s.organizationMembers.organizationId, actor.organizationId),
          ),
        )
        .limit(1);
      if (before) {
        const nextRole = parsed.data.roleKey ?? before.roleKey;
        const nextStatus = parsed.data.status ?? before.status;
        // Never allow the last active organization administrator to be demoted or suspended.
        if (
          before.roleKey === 'org_admin' &&
          before.status === 'active' &&
          (nextRole !== 'org_admin' || nextStatus !== 'active')
        ) {
          const admins = await db
            .select({ id: s.organizationMembers.id })
            .from(s.organizationMembers)
            .where(
              and(
                eq(s.organizationMembers.organizationId, actor.organizationId),
                eq(s.organizationMembers.roleKey, 'org_admin'),
                eq(s.organizationMembers.status, 'active'),
              ),
            );
          if (admins.length <= 1) {
            res.status(400).json({ error: 'At least one active organization administrator is required.' });
            return;
          }
        }
        const wasSeat = before.status === 'active' && roleConsumesSeat(before.roleKey);
        const willSeat = nextStatus === 'active' && roleConsumesSeat(nextRole);
        if (!wasSeat && willSeat && !(await seatRoom(res, actor.organizationId, 1))) return;
      }
      const [updated] = await db
        .update(s.organizationMembers)
        .set(parsed.data)
        .where(
          and(
            eq(s.organizationMembers.id, String(req.params.memberId)),
            eq(s.organizationMembers.organizationId, actor.organizationId),
          ),
        )
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Member not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'org.member_updated',
        resourceType: 'organization_member',
        resourceId: updated.id,
        summary: `Updated member ${updated.id} (role=${updated.roleKey}, status=${updated.status}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ member: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update member.' });
    }
  });

  router.post('/invitations/:token/accept', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (actor.isSandbox) {
        res.status(403).json({ error: 'Sign in with a real account to accept workspace invitations.' });
        return;
      }
      const hash = hashSecretToken(String(req.params.token || ''));
      const [inv] = await bypassScope(() =>
        db
          .select()
          .from(s.workspaceInvitations)
          .where(eq(s.workspaceInvitations.tokenHash, hash)),
      );
      if (!inv || inv.status !== 'pending' || inv.isDemo) {
        res.status(404).json({ error: 'Invitation is invalid or no longer pending.' });
        return;
      }
      if (inv.expiresAt.getTime() < Date.now()) {
        await bypassScope(() =>
          db.update(s.workspaceInvitations).set({ status: 'expired' }).where(eq(s.workspaceInvitations.id, inv.id)),
        );
        res.status(410).json({ error: 'Invitation has expired.' });
        return;
      }
      if (actor.email.toLowerCase() !== inv.email.toLowerCase()) {
        res.status(403).json({
          error: `This invitation was issued for ${inv.email}. Sign in with that email address to accept it.`,
        });
        return;
      }
      // Entitlement: accepting a seat-consuming invitation must fit the plan's seats.
      // Re-scope the request client to the inviting tenant before seat/membership writes.
      await scopeRequestTenant(inv.organizationId);
      if (roleConsumesSeat(inv.roleKey)) {
        const [already] = await bypassScope(() =>
          db
            .select({ id: s.organizationMembers.id })
            .from(s.organizationMembers)
            .where(
              and(
                eq(s.organizationMembers.organizationId, inv.organizationId),
                eq(s.organizationMembers.userId, actor.userId),
              ),
            )
            .limit(1),
        );
        if (!already && !(await seatRoom(res, inv.organizationId, 1))) return;
      }
      await db
        .insert(s.organizationMembers)
        .values({
          id: `om_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: inv.organizationId,
          userId: actor.userId,
          teamId: inv.teamId,
          roleKey: inv.roleKey === 'platform_admin' ? 'member' : inv.roleKey,
          status: 'active',
        })
        .onConflictDoNothing();
      await db
        .update(s.users)
        .set({ activeOrganizationId: inv.organizationId, updatedAt: new Date() })
        .where(eq(s.users.id, actor.userId));
      await db
        .update(s.workspaceInvitations)
        .set({ status: 'accepted', acceptedAt: new Date() })
        .where(eq(s.workspaceInvitations.id, inv.id));
      await appendAuditEvent({
        organizationId: inv.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'org.invitation_accepted',
        resourceType: 'workspace_invitation',
        resourceId: inv.id,
        summary: `Accepted workspace invitation as ${inv.roleKey}.`,
        correlationId: req.correlationId,
        isDemo: inv.isDemo,
      });
      if (!inv.isDemo) {
        const [orgRow] = await db
          .select({ name: s.organizations.name })
          .from(s.organizations)
          .where(eq(s.organizations.id, inv.organizationId))
          .limit(1);
        const orgName = orgRow?.name || 'Tessera Workspace';
        fireAndForget('invitation-accepted-user', () =>
          sendInvitationAcceptedEmail(actor.email, actor.displayName, orgName, inv.roleKey.replace(/_/g, ' ')),
        );
        fireAndForget('invitation-accepted-founder', () =>
          sendOpsNotificationEmail(
            supportOpsEmail(),
            `Workspace invitation accepted: ${actor.email} → ${orgName}`,
            inv.id,
            [
              ['Workspace', orgName],
              ['Member', actor.displayName],
              ['Email', actor.email],
              ['Role', inv.roleKey],
            ],
          ),
        );
      }

      res.json({ ok: true, organizationId: inv.organizationId, roleKey: inv.roleKey });
    } catch {
      res.status(500).json({ error: 'Unable to accept invitation.' });
    }
  });

  // --- SSO, DOMAIN VERIFICATION & SCIM ---
  router.get('/org/sso', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      let [cfg] = await db.select().from(s.ssoConfigs).where(eq(s.ssoConfigs.organizationId, actor.organizationId));
      if (!cfg) {
        const token = `tessera-verify=${crypto.randomBytes(10).toString('hex')}`;
        [cfg] = await db
          .insert(s.ssoConfigs)
          .values({
            id: `sso_${crypto.randomBytes(6).toString('hex')}`,
            organizationId: actor.organizationId,
            domainVerifyToken: token,
            allowedDomains: org?.domain ? [org.domain] : [],
            isDemo: actor.isSandbox,
          })
          .returning();
      }
      const origin = getAppOrigin(req);
      res.json({
        config: cfg,
        domain: org?.domain || '',
        domainVerified: Boolean(org?.domainVerified),
        oidcSecretConfigured: hasEnv('OIDC_CLIENT_SECRET'),
        spMetadata: {
          entityId: `${origin}/saml/metadata/${actor.organizationId}`,
          acsUrl: `${origin}/api/auth/saml/acs/${actor.organizationId}`,
          scimBaseUrl: `${origin}/api/scim/v2`,
        },
      });
    } catch {
      res.status(500).json({ error: 'Unable to load SSO configuration.' });
    }
  });

  router.patch('/org/sso', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        providerType: z.enum(['none', 'saml', 'oidc']).optional(),
        enabled: z.boolean().optional(),
        enforceForDomain: z.boolean().optional(),
        allowAdminBypass: z.boolean().optional(),
        jitProvisioning: z.boolean().optional(),
        defaultRole: z.enum(['member', 'relationship_manager', 'org_admin']).optional(),
        idpEntityId: z.string().max(300).optional(),
        idpSsoUrl: z.string().max(400).optional(),
        idpCertificate: z.string().max(4000).optional(),
        oidcIssuerUrl: z.string().max(400).optional(),
        oidcClientId: z.string().max(240).optional(),
        allowedDomains: z.array(z.string().max(120)).max(10).optional(),
        domain: z.string().max(120).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid SSO settings.' });
        return;
      }
      const d = parsed.data;
      if (d.idpSsoUrl && d.idpSsoUrl.trim()) {
        const check = validateExternalUrl(d.idpSsoUrl.trim());
        if (!check.ok) {
          res.status(400).json({ error: `IdP SSO URL: ${check.reason}` });
          return;
        }
      }
      if (d.oidcIssuerUrl && d.oidcIssuerUrl.trim()) {
        const check = validateExternalUrl(d.oidcIssuerUrl.trim());
        if (!check.ok) {
          res.status(400).json({ error: `OIDC Issuer URL: ${check.reason}` });
          return;
        }
      }
      // Entitlement: SSO/OIDC/SCIM readiness is priced per plan (pricing row).
      if (d.providerType === 'saml' && !(await featureGate(res, actor.organizationId, 'samlScim'))) return;
      if (d.providerType === 'oidc' && !(await featureGate(res, actor.organizationId, 'oidcSso'))) return;

      if (d.domain !== undefined) {
        await db
          .update(s.organizations)
          .set({ domain: d.domain.trim().toLowerCase() || null, updatedAt: new Date() })
          .where(eq(s.organizations.id, actor.organizationId));
      }

      const { domain: _d, ...ssoFields } = d;
      const [updated] = await db
        .update(s.ssoConfigs)
        .set({ ...ssoFields, updatedAt: new Date() })
        .where(eq(s.ssoConfigs.organizationId, actor.organizationId))
        .returning();

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'security.sso_updated',
        resourceType: 'sso_config',
        resourceId: updated?.id || actor.organizationId,
        summary: `Updated SSO settings (provider=${updated?.providerType}, enabled=${updated?.enabled}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ config: updated });
    } catch {
      res.status(500).json({ error: 'Unable to save SSO configuration.' });
    }
  });

  router.get('/org/sso/metadata.xml', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    const actor = req.actor!;
    if (!(await featureGate(res, actor.organizationId, 'samlScim'))) return;
    const origin = getAppOrigin(req);
    const xml = buildSamlSpMetadataXml({
      entityId: `${origin}/saml/metadata/${actor.organizationId}`,
      acsUrl: `${origin}/api/auth/saml/acs/${actor.organizationId}`,
    });
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tessera-sp-metadata-${actor.organizationId}.xml"`);
    res.send(xml);
  });

  router.post('/org/domain/verify', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      if (!org?.domain) {
        res.status(400).json({ error: 'Set a primary organization domain before verifying.' });
        return;
      }
      if (actor.isSandbox) {
        const next = !org.domainVerified;
        await db.update(s.organizations).set({ domainVerified: next, updatedAt: new Date() }).where(eq(s.organizations.id, org.id));
        res.json({ domainVerified: next, message: `Sandbox domain verification set to ${next ? 'verified' : 'unverified'}.` });
        return;
      }
      res.json({
        domainVerified: org.domainVerified,
        message: 'Publish the DNS TXT record on your domain zone; automated DNS lookup requires customer resolver access or enterprise support confirmation.',
      });
    } catch {
      res.status(500).json({ error: 'Unable to check domain verification.' });
    }
  });

  router.get('/org/scim', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'samlScim'))) return;
      const [tokens, logs] = await Promise.all([
        db.select({
          id: s.scimTokens.id,
          label: s.scimTokens.label,
          tokenPrefix: s.scimTokens.tokenPrefix,
          revoked: s.scimTokens.revoked,
          lastUsedAt: s.scimTokens.lastUsedAt,
          createdAt: s.scimTokens.createdAt,
        }).from(s.scimTokens).where(eq(s.scimTokens.organizationId, actor.organizationId)).orderBy(desc(s.scimTokens.createdAt)),
        db.select().from(s.scimSyncLogs).where(eq(s.scimSyncLogs.organizationId, actor.organizationId)).orderBy(desc(s.scimSyncLogs.createdAt)).limit(25),
      ]);
      res.json({ tokens, logs, baseUrl: `${getAppOrigin(req)}/api/scim/v2` });
    } catch {
      res.status(500).json({ error: 'Unable to load SCIM configuration.' });
    }
  });

  router.post('/org/scim/tokens', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'samlScim'))) return;
      const label = String((req.body as { label?: string })?.label || 'Directory Sync Token').trim().slice(0, 100);
      const tok = generatePrefixedToken(actor.isSandbox ? 'scim_demo_' : 'scim_live_');
      const [created] = await db
        .insert(s.scimTokens)
        .values({
          id: `scim_tok_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          label,
          tokenPrefix: tok.prefix,
          tokenHash: tok.hash,
          createdByUserId: actor.userId,
          revoked: false,
          isDemo: actor.isSandbox,
        })
        .returning({
          id: s.scimTokens.id,
          label: s.scimTokens.label,
          tokenPrefix: s.scimTokens.tokenPrefix,
          revoked: s.scimTokens.revoked,
          createdAt: s.scimTokens.createdAt,
        });
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'security.scim_token_created',
        resourceType: 'scim_token',
        resourceId: created.id,
        summary: `Issued SCIM 2.0 bearer token "${label}" (${tok.prefix}...).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(201).json({ token: created, rawToken: tok.raw });
    } catch {
      res.status(500).json({ error: 'Unable to issue SCIM token.' });
    }
  });

  router.delete('/org/scim/tokens/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      if (!(await featureGate(res, req.actor!.organizationId, 'samlScim'))) return;
      await db
        .update(s.scimTokens)
        .set({ revoked: true })
        .where(and(eq(s.scimTokens.id, String(req.params.id)), eq(s.scimTokens.organizationId, req.actor!.organizationId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to revoke SCIM token.' });
    }
  });

  // --- COMPLIANCE & GOVERNANCE ---
  router.get('/org/compliance', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'complianceWorkbench'))) return;
      await seedComplianceControlsForOrg(actor.organizationId, actor.isSandbox);
      const [controls, requests] = await Promise.all([
        db.select().from(s.complianceControls).where(eq(s.complianceControls.organizationId, actor.organizationId)),
        db.select().from(s.complianceRequests).where(eq(s.complianceRequests.organizationId, actor.organizationId)).orderBy(desc(s.complianceRequests.createdAt)),
      ]);
      const frameworks = ['SOC 2', 'ISO 27001', 'GDPR', 'NDPR'].map((fw) => {
        const list = controls.filter((c) => c.framework === fw);
        const implemented = list.filter((c) => c.status === 'implemented').length;
        const inProgress = list.filter((c) => c.status === 'in_progress').length;
        return {
          framework: fw,
          total: list.length,
          implemented,
          inProgress,
          readinessPercent: list.length ? Math.round(((implemented + inProgress * 0.5) / list.length) * 100) : 0,
        };
      });
      res.json({
        controls,
        frameworks,
        subprocessors: SUBPROCESSORS,
        requests,
        notice: 'Self-assessment readiness tracker only. Tessera does not claim independent third-party SOC 2, ISO 27001, or regulatory certification.',
      });
    } catch {
      res.status(500).json({ error: 'Unable to load compliance workbench.' });
    }
  });

  router.patch('/org/compliance/controls/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'complianceWorkbench'))) return;
      const schema = z.object({
        status: z.enum(['implemented', 'in_progress', 'planned', 'customer_responsibility']).optional(),
        owner: z.string().max(100).optional(),
        evidenceNote: z.string().max(800).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid control update.' });
        return;
      }
      const [updated] = await db
        .update(s.complianceControls)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(
          and(
            eq(s.complianceControls.id, String(req.params.id)),
            eq(s.complianceControls.organizationId, actor.organizationId),
          ),
        )
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Control not found.' });
        return;
      }
      res.json({ control: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update control.' });
    }
  });

  router.get('/org/compliance/questionnaire', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'complianceWorkbench'))) return;
      await seedComplianceControlsForOrg(actor.organizationId, actor.isSandbox);
      const controls = await db
        .select()
        .from(s.complianceControls)
        .where(eq(s.complianceControls.organizationId, actor.organizationId));
      const format = String(req.query['format'] || 'json').toLowerCase();
      if (format === 'csv') {
        const csv = serializeCsvSafe(
          ['Framework', 'Code', 'Control', 'Status', 'Owner', 'Evidence Note'],
          controls.map((c) => [c.framework, c.code, c.title, c.status, c.owner, c.evidenceNote]),
        );
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="tessera-security-questionnaire.csv"');
        res.send(csv);
        return;
      }
      res.setHeader('Content-Disposition', 'attachment; filename="tessera-security-questionnaire.json"');
      res.json({
        generatedAt: new Date().toISOString(),
        disclaimer: 'Self-assessment security questionnaire (SIG-Lite style). No third-party compliance certification is claimed.',
        subprocessors: SUBPROCESSORS,
        controls,
      });
    } catch {
      res.status(500).json({ error: 'Unable to export questionnaire.' });
    }
  });

  router.post('/compliance/requests', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'complianceWorkbench'))) return;
      const schema = z.object({
        requestType: z.enum(['dpa', 'security_pack', 'dsar_export', 'dsar_delete']),
        notes: z.string().max(1000).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid compliance request.' });
        return;
      }
      const [org] = await db.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      const [created] = await db
        .insert(s.complianceRequests)
        .values({
          id: `creq_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          requestType: parsed.data.requestType,
          requesterName: actor.displayName,
          requesterEmail: actor.email,
          companyName: org?.name || '',
          notes: parsed.data.notes,
          status: 'received',
          isDemo: actor.isSandbox,
        })
        .returning();
      const label =
        ({ dpa: 'DPA', security_pack: 'Security architecture pack', dsar_export: 'Data subject access export', dsar_delete: 'Data subject deletion' } as Record<string, string>)[parsed.data.requestType] || parsed.data.requestType;
      fireAndForget('compliance-user', () =>
        sendComplianceRequestConfirmationEmail(actor.email, actor.displayName, label, created.id),
      );
      fireAndForget('compliance-founder', () =>
        sendOpsNotificationEmail(
          supportOpsEmail(),
          `Compliance request ${label} from ${org?.name || 'a workspace'}`,
          created.id,
          [
            ['Type', label],
            ['Requester', actor.displayName],
            ['Email', actor.email],
            ['Workspace', org?.name || '—'],
          ],
          parsed.data.notes || undefined,
        ),
      );
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'compliance.request_submitted',
        resourceType: 'compliance_request',
        resourceId: created.id,
        outcome: 'allowed',
        summary: `Compliance request ${label} submitted via compliance workbench.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      }).catch((e) => console.error('Compliance request audit insert failed:', e instanceof Error ? e.message : e));
      res.status(201).json({ request: created });
    } catch {
      res.status(500).json({ error: 'Unable to create compliance request.' });
    }
  });

  router.patch('/org/compliance/requests/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      if (!(await featureGate(res, req.actor!.organizationId, 'complianceWorkbench'))) return;
      const status = String((req.body as { status?: string })?.status || '');
      if (!['received', 'in_review', 'fulfilled'].includes(status)) {
        res.status(400).json({ error: 'Invalid status.' });
        return;
      }
      const [updated] = await db
        .update(s.complianceRequests)
        .set({ status })
        .where(
          and(
            eq(s.complianceRequests.id, String(req.params.id)),
            eq(s.complianceRequests.organizationId, req.actor!.organizationId),
          ),
        )
        .returning();
      res.json({ request: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update request.' });
    }
  });

  // --- SUPPRESSION RULES ---
  router.get('/org/suppressions', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const rows = await db
        .select()
        .from(s.suppressionRules)
        .where(eq(s.suppressionRules.organizationId, req.actor!.organizationId))
        .orderBy(desc(s.suppressionRules.createdAt));
      res.json({ rules: rows });
    } catch {
      res.status(500).json({ error: 'Unable to load suppression rules.' });
    }
  });

  router.post('/org/suppressions', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        subjectKey: z.string().min(2).max(120).default('organization'),
        counterpartyKey: z.string().min(2).max(160),
        ruleReason: z.enum(['user_block', 'repeated_decline', 'org_policy', 'abuse_report']).default('org_policy'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid counterparty domain, company, or identifier.' });
        return;
      }
      const [created] = await db
        .insert(s.suppressionRules)
        .values({
          id: `sup_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          ...parsed.data,
          active: true,
        })
        .returning();
      res.status(201).json({ rule: created });
    } catch {
      res.status(500).json({ error: 'Unable to create suppression rule.' });
    }
  });

  router.delete('/org/suppressions/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      await db
        .delete(s.suppressionRules)
        .where(
          and(
            eq(s.suppressionRules.id, String(req.params.id)),
            eq(s.suppressionRules.organizationId, req.actor!.organizationId),
          ),
        );
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete suppression rule.' });
    }
  });

  // --- DEVELOPERS (API KEYS & OUTBOUND WEBHOOKS) ---
  router.get('/org/developers', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'apiKeysWebhooks'))) return;
      const [keys, endpoints, deliveries, inbound] = await Promise.all([
        db.select({
          id: s.apiKeys.id,
          name: s.apiKeys.name,
          keyPrefix: s.apiKeys.keyPrefix,
          scopes: s.apiKeys.scopes,
          revoked: s.apiKeys.revoked,
          expiresAt: s.apiKeys.expiresAt,
          lastUsedAt: s.apiKeys.lastUsedAt,
          createdAt: s.apiKeys.createdAt,
        }).from(s.apiKeys).where(eq(s.apiKeys.organizationId, actor.organizationId)).orderBy(desc(s.apiKeys.createdAt)),
        db.select({
          id: s.webhookEndpoints.id,
          url: s.webhookEndpoints.url,
          description: s.webhookEndpoints.description,
          events: s.webhookEndpoints.events,
          secretPrefix: s.webhookEndpoints.secretPrefix,
          active: s.webhookEndpoints.active,
          createdAt: s.webhookEndpoints.createdAt,
        }).from(s.webhookEndpoints).where(eq(s.webhookEndpoints.organizationId, actor.organizationId)).orderBy(desc(s.webhookEndpoints.createdAt)),
        db.select().from(s.webhookDeliveries).where(eq(s.webhookDeliveries.organizationId, actor.organizationId)).orderBy(desc(s.webhookDeliveries.createdAt)).limit(30),
        db.select().from(s.webhookEvents).where(eq(s.webhookEvents.organizationId, actor.organizationId)).orderBy(desc(s.webhookEvents.createdAt)).limit(20),
      ]);
      res.json({ apiKeys: keys, webhookEndpoints: endpoints, deliveries, inboundEvents: inbound });
    } catch {
      res.status(500).json({ error: 'Unable to load developer console.' });
    }
  });

  router.post('/org/api-keys', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'apiKeysWebhooks'))) return;
      const schema = z.object({
        name: z.string().min(2).max(100),
        scopes: z.array(z.string().max(40)).min(1).max(10).default(['read:intents', 'read:introductions']),
        expiresInDays: z.number().int().min(7).max(730).default(180),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid API key settings.' });
        return;
      }
      const tok = generatePrefixedToken(actor.isSandbox ? 'tsk_demo_' : 'tsk_live_');
      const [created] = await db
        .insert(s.apiKeys)
        .values({
          id: `ak_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          name: parsed.data.name,
          keyPrefix: tok.prefix,
          keyHash: tok.hash,
          scopes: parsed.data.scopes,
          revoked: false,
          expiresAt: new Date(Date.now() + parsed.data.expiresInDays * 86_400_000),
          isDemo: actor.isSandbox,
        })
        .returning({
          id: s.apiKeys.id,
          name: s.apiKeys.name,
          keyPrefix: s.apiKeys.keyPrefix,
          scopes: s.apiKeys.scopes,
          revoked: s.apiKeys.revoked,
          expiresAt: s.apiKeys.expiresAt,
          createdAt: s.apiKeys.createdAt,
        });
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'developer.api_key_created',
        resourceType: 'api_key',
        resourceId: created.id,
        summary: `Issued API key "${created.name}" (${tok.prefix}...).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(201).json({ apiKey: created, rawKey: tok.raw });
    } catch {
      res.status(500).json({ error: 'Unable to create API key.' });
    }
  });

  router.delete('/org/api-keys/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      if (!(await featureGate(res, req.actor!.organizationId, 'apiKeysWebhooks'))) return;
      await db
        .update(s.apiKeys)
        .set({ revoked: true })
        .where(and(eq(s.apiKeys.id, String(req.params.id)), eq(s.apiKeys.organizationId, req.actor!.organizationId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to revoke API key.' });
    }
  });

  router.post('/org/webhooks', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'apiKeysWebhooks'))) return;
      const schema = z.object({
        url: z.string().url().max(400),
        description: z.string().max(240).optional().default(''),
        events: z.array(z.string().max(60)).min(1).max(20),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid HTTPS webhook URL and at least one event.' });
        return;
      }
      const check = validateExternalUrl(parsed.data.url);
      if (!check.ok) {
        res.status(400).json({ error: check.reason || 'Webhook URL must be a public HTTPS endpoint.' });
        return;
      }
      const sec = generatePrefixedToken('whsec_');
      const [created] = await db
        .insert(s.webhookEndpoints)
        .values({
          id: `whe_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          url: parsed.data.url,
          description: parsed.data.description,
          events: parsed.data.events,
          signingSecret: encryptWebhookSecret(sec.raw),
          secretPrefix: sec.prefix,
          active: true,
          isDemo: actor.isSandbox,
        })
        .returning({
          id: s.webhookEndpoints.id,
          url: s.webhookEndpoints.url,
          description: s.webhookEndpoints.description,
          events: s.webhookEndpoints.events,
          secretPrefix: s.webhookEndpoints.secretPrefix,
          active: s.webhookEndpoints.active,
          createdAt: s.webhookEndpoints.createdAt,
        });
      res.status(201).json({ endpoint: created, signingSecret: sec.raw });
    } catch {
      res.status(500).json({ error: 'Unable to create webhook endpoint.' });
    }
  });

  router.patch('/org/webhooks/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      if (!(await featureGate(res, req.actor!.organizationId, 'apiKeysWebhooks'))) return;
      const active = Boolean((req.body as { active?: boolean })?.active);
      const [updated] = await db
        .update(s.webhookEndpoints)
        .set({ active })
        .where(and(eq(s.webhookEndpoints.id, String(req.params.id)), eq(s.webhookEndpoints.organizationId, req.actor!.organizationId)))
        .returning({ id: s.webhookEndpoints.id, active: s.webhookEndpoints.active });
      res.json({ endpoint: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update webhook endpoint.' });
    }
  });

  router.delete('/org/webhooks/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      if (!(await featureGate(res, req.actor!.organizationId, 'apiKeysWebhooks'))) return;
      await db
        .delete(s.webhookEndpoints)
        .where(and(eq(s.webhookEndpoints.id, String(req.params.id)), eq(s.webhookEndpoints.organizationId, req.actor!.organizationId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete webhook endpoint.' });
    }
  });

  router.post('/org/webhooks/:id/rotate-secret', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      if (!(await featureGate(res, req.actor!.organizationId, 'apiKeysWebhooks'))) return;
      const sec = generatePrefixedToken('whsec_');
      const [updated] = await db
        .update(s.webhookEndpoints)
        .set({ signingSecret: encryptWebhookSecret(sec.raw), secretPrefix: sec.prefix })
        .where(and(eq(s.webhookEndpoints.id, String(req.params.id)), eq(s.webhookEndpoints.organizationId, req.actor!.organizationId)))
        .returning({ id: s.webhookEndpoints.id, secretPrefix: s.webhookEndpoints.secretPrefix });
      if (!updated) {
        res.status(404).json({ error: 'Webhook endpoint not found.' });
        return;
      }
      res.json({ endpoint: updated, signingSecret: sec.raw });
    } catch {
      res.status(500).json({ error: 'Unable to rotate signing secret.' });
    }
  });

  router.post('/org/webhooks/:id/test', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'apiKeysWebhooks'))) return;
      const [ep] = await db
        .select()
        .from(s.webhookEndpoints)
        .where(and(eq(s.webhookEndpoints.id, String(req.params.id)), eq(s.webhookEndpoints.organizationId, actor.organizationId)));
      if (!ep) {
        res.status(404).json({ error: 'Webhook endpoint not found.' });
        return;
      }
      const payload = JSON.stringify({
        event: 'webhook.test',
        timestamp: new Date().toISOString(),
        organizationId: actor.organizationId,
        data: { message: 'Signed test ping from Tessera.' },
      });
      const secret = decryptWebhookSecret(ep.signingSecret);
      const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');

      if (actor.isSandbox) {
        const [delivery] = await db
          .insert(s.webhookDeliveries)
          .values({
            id: `whd_${crypto.randomBytes(6).toString('hex')}`,
            endpointId: ep.id,
            organizationId: actor.organizationId,
            eventType: 'webhook.test',
            statusCode: 200,
            success: true,
            latencyMs: 64,
            responsePreview: `Simulated 200 OK in sandbox (X-Tessera-Signature: sha256=${sig.slice(0, 16)}...)`,
            payloadSummary: 'webhook.test ping (sandbox)',
            isDemo: true,
          })
          .returning();
        res.json({ delivery });
        return;
      }

      const check = validateExternalUrl(ep.url);
      if (!check.ok) {
        res.status(400).json({ error: check.reason });
        return;
      }
      const safeCheck = await assertSafeOutboundUrl(ep.url, { allowDnsFailure: true });
      if (!safeCheck.ok) {
        res.status(400).json({ error: safeCheck.reason });
        return;
      }
      const started = Date.now();
      let statusCode = 0;
      let success = false;
      let preview = '';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const resp = await fetch(ep.url, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'Content-Type': 'application/json',
            'X-Tessera-Signature': `sha256=${sig}`,
            'X-Tessera-Event': 'webhook.test',
          },
          body: payload,
          signal: controller.signal,
        });
        statusCode = resp.status;
        success = resp.ok;
        preview = (await resp.text()).slice(0, 240);
      } catch (err) {
        preview = err instanceof Error ? err.message : 'Request failed';
      } finally {
        clearTimeout(timer);
      }

      const [delivery] = await db
        .insert(s.webhookDeliveries)
        .values({
          id: `whd_${crypto.randomBytes(6).toString('hex')}`,
          endpointId: ep.id,
          organizationId: actor.organizationId,
          eventType: 'webhook.test',
          statusCode,
          success,
          latencyMs: Date.now() - started,
          responsePreview: preview,
          payloadSummary: 'webhook.test ping',
          isDemo: false,
        })
        .returning();
      res.json({ delivery });
    } catch {
      res.status(500).json({ error: 'Unable to send webhook test.' });
    }
  });

  // --- AUDIT EXPORT ---
  router.get('/org/audit/export', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const rows = await db
        .select()
        .from(s.auditEvents)
        .where(eq(s.auditEvents.organizationId, req.actor!.organizationId))
        .orderBy(desc(s.auditEvents.createdAt))
        .limit(500);
      const format = String(req.query['format'] || 'csv').toLowerCase();
      if (format === 'json') {
        res.setHeader('Content-Disposition', 'attachment; filename="tessera-audit-ledger.json"');
        res.json({ exportedAt: new Date().toISOString(), count: rows.length, events: rows });
        return;
      }
      const csv = serializeCsvSafe(
        ['Timestamp', 'Actor', 'Action', 'Resource', 'Outcome', 'Summary', 'Correlation ID', 'Event Hash'],
        rows.map((r) => [r.createdAt.toISOString(), r.actorLabel, r.action, `${r.resourceType}:${r.resourceId}`, r.outcome, r.summary, r.correlationId, r.eventHash]),
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="tessera-audit-ledger.csv"');
      res.send(csv);
    } catch {
      res.status(500).json({ error: 'Unable to export audit log.' });
    }
  });

  // --- OAUTH READINESS & CSV/VCARD IMPORTS & EXPORTS ---
  router.get('/integrations/readiness', async (req: AuthedRequest, res) => {
    const origin = getAppOrigin(req);
    const providers = Object.entries(OAUTH_PROVIDERS).map(([key, p]) => ({
      providerKey: key,
      name: p.name,
      configured: hasEnv(p.clientIdEnv) && hasEnv(p.clientSecretEnv),
      requiredEnvVars: [p.clientIdEnv, p.clientSecretEnv],
      redirectUri: `${origin}/api/v1/integrations/${key}/callback`,
      scopes: p.scopes,
    }));
    res.json({ providers });
  });

  router.get('/integrations/:providerKey/oauth-url', async (req: AuthedRequest, res) => {
    const key = String(req.params.providerKey || '');
    const def = OAUTH_PROVIDERS[key];
    if (!def) {
      res.status(404).json({ error: 'Unknown OAuth provider.' });
      return;
    }
    const origin = getAppOrigin(req);
    const redirectUri = `${origin}/api/v1/integrations/${key}/callback`;
    if (!hasEnv(def.clientIdEnv) || !hasEnv(def.clientSecretEnv)) {
      res.json({
        configured: false,
        providerName: def.name,
        requiredEnvVars: [def.clientIdEnv, def.clientSecretEnv],
        redirectUri,
        scopes: def.scopes,
        message: `Configure ${def.clientIdEnv} and ${def.clientSecretEnv} in server environment secrets to launch live OAuth.`,
      });
      return;
    }
    const state = crypto.randomBytes(16).toString('base64url');
    const url = new URL(def.authUrl);
    url.searchParams.set('client_id', (process.env[def.clientIdEnv] || '').trim());
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', def.scopes.join(' '));
    url.searchParams.set('state', state);
    res.json({ configured: true, authorizationUrl: url.toString(), redirectUri });
  });

  router.patch('/integrations/scopes/:scopeId', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const scopeId = String(req.params.scopeId);
      const granted = Boolean((req.body as { granted?: boolean })?.granted);
      const [scope] = await db.select().from(s.integrationScopes).where(eq(s.integrationScopes.id, scopeId));
      if (!scope) {
        res.status(404).json({ error: 'Scope not found.' });
        return;
      }
      const [integration] = await db
        .select()
        .from(s.connectedIntegrations)
        .where(
          and(
            eq(s.connectedIntegrations.id, scope.integrationId),
            eq(s.connectedIntegrations.organizationId, actor.organizationId),
          ),
        );
      if (!integration) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      const [updated] = await db
        .update(s.integrationScopes)
        .set({ granted })
        .where(eq(s.integrationScopes.id, scopeId))
        .returning();
      res.json({ scope: updated });
    } catch {
      res.status(500).json({ error: 'Unable to toggle integration scope.' });
    }
  });

  router.post('/imports/contacts', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = contactImportRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide valid contact data and processing authority attestation.' });
        return;
      }
      if (!(await featureGate(res, actor.organizationId, 'csvVcardImport'))) return;
      const { rows, skipped } =
        parsed.data.format === 'vcard'
          ? { rows: parseVCardContacts(parsed.data.content), skipped: 0 }
          : parseCsvContacts(parsed.data.content);

      const existingPeople = await db
        .select({ email: s.people.email, fullName: s.people.fullName })
        .from(s.people)
        .where(eq(s.people.organizationId, actor.organizationId));
      const existingEmails = new Set(existingPeople.map((p) => (p.email || '').toLowerCase()).filter(Boolean));

      const toImport = rows.filter((r) => !r.email || !existingEmails.has(r.email.toLowerCase()));
      const duplicates = rows.length - toImport.length;

      if (parsed.data.dryRun) {
        res.json({
          dryRun: true,
          totalParsed: rows.length,
          readyToImport: toImport.length,
          duplicates,
          skipped,
          preview: toImport.slice(0, 15),
        });
        return;
      }

      let imported = 0;
      await db.transaction(async (tx) => {
        for (const r of toImport) {
          const companyPart = r.company ? ` in ${r.industry}` : '';
          await tx.insert(s.people).values({
            id: `per_imp_${crypto.randomBytes(6).toString('hex')}`,
            organizationId: actor.organizationId,
            fullName: r.fullName,
            anonymizedDescriptor: `${r.title}${companyPart} (${r.region})`,
            title: r.title,
            email: r.email || null,
            industry: r.industry,
            region: r.region,
            visibilityScope: parsed.data.visibilityScope,
            ownerUserId: actor.userId,
            source: `import_${parsed.data.format}`,
            verificationStatus: 'user_declared',
            isDemo: actor.isSandbox,
          });
          imported++;
        }
      });

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'contacts.imported',
        resourceType: 'people',
        resourceId: actor.organizationId,
        summary: `Imported ${imported} contact(s) via ${parsed.data.format.toUpperCase()} (skipped ${duplicates} duplicate(s), scope=${parsed.data.visibilityScope}, authority_attestation=${parsed.data.authorityAttestation.version}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      res.status(201).json({ dryRun: false, imported, duplicates, skipped });
    } catch (err) {
      const failActor = (req as AuthedRequest).actor;
      await appendAuditEvent({
        organizationId: failActor?.organizationId ?? '',
        actorUserId: failActor?.userId ?? null,
        actorLabel: failActor?.displayName ?? 'unknown',
        action: 'contacts.import_failed',
        resourceType: 'people',
        resourceId: failActor?.organizationId ?? '',
        outcome: 'error',
        summary: 'Bulk contact import failed before completion; batch rolled back with no partial rows.',
        correlationId: req.correlationId,
        isDemo: failActor?.isSandbox ?? false,
      }).catch((e) => console.error('Failed-import audit insert failed:', e instanceof Error ? e.message : e));
      console.error('Bulk import failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to import contacts.' });
    }
  });

  router.get('/exports/contacts-template.csv', (_req, res) => {
    const csv = serializeCsvSafe(
      ['Full Name', 'Email', 'Title', 'Company', 'Industry', 'Region'],
      [
        ['Amara Okafor', 'amara@example.com', 'Managing Partner', 'Helios Ventures', 'Climate Tech', 'Nigeria'],
        ['Lukas Weber', 'lukas@example.com', 'VP Engineering', 'Nordic Grid', 'Energy Software', 'Switzerland'],
      ],
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tessera-contacts-template.csv"');
    res.send(csv);
  });

  router.get('/exports/contacts.csv', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const rows = await db
        .select()
        .from(s.people)
        .where(eq(s.people.organizationId, actor.organizationId));
      const visible = rows.filter(
        (p) => (p.visibilityScope !== 'private_agent' && p.visibilityScope !== 'never_match') || p.ownerUserId === actor.userId,
      );
      const csv = serializeCsvSafe(
        ['Full Name', 'Title', 'Email', 'Industry', 'Region', 'Visibility', 'Source'],
        visible.map((p) => [p.fullName, p.title, p.ownerUserId === actor.userId ? p.email || '' : '', p.industry, p.region, p.visibilityScope, p.source]),
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="tessera-contacts-export.csv"');
      res.send(csv);
    } catch {
      res.status(500).json({ error: 'Unable to export contacts.' });
    }
  });

  return router;
}
