import { friendlyReason } from './introductions.ts';
import crypto from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { Router, type Request, type Response } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { localDevOrigin } from '../devOrigin.ts';
import { db, scopeRequestTenant, bypassScope, bypassLookup } from '../../db/index.ts';
import { buildOauthState } from './oauthCallback.ts';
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
  safeOutboundFetch,
} from '../../domain/securityGuards.ts';
import { confidentialEnterpriseAuthorized } from '../../domain/policyEngine.ts';
import { encryptWebhookSecret } from '../services/webhookSecrets.ts';
import { secretRotationGraceMs, signingSecretFor } from '../services/webhookDispatcher.ts';
import type { WebhookEndpointLike } from '../services/webhookDispatcher.ts';
import { contactImportRequestSchema } from '../services/contactImport.ts';
import { decryptComplianceRequestRow, encryptPiiField } from '../services/piiFieldEncryption.ts';
import { mintEmailVerificationToken } from '../services/localAuth.ts';
import { requireRole, sessionStillValid, type AuthedRequest } from '../middleware/auth.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { fireAndForget, sendComplianceRequestConfirmationEmail, sendInvitationAcceptedEmail, sendInvitationEmail, sendOpsNotificationEmail, sendVerificationEmail, supportOpsEmail } from '../services/email.ts';
import { featureGate, seatRoom, syncSeatsUsed, SeatRoomClaimError, SeatRoomWriteFailed } from '../services/entitlements.ts';
import { roleConsumesSeat } from '../../domain/entitlements.ts';

const idParam = z
  .string()
  .min(1, 'Invalid identifier.')
  .max(256, 'Invalid identifier.')
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Invalid identifier.');

function headerValue(req: Request, name: string): string {
  const raw = req.headers[name];
  const single = Array.isArray(raw) ? raw[0] : raw;
  return single ?? '';
}

function getAppOrigin(req: Request): string {
  const hostHeader = headerValue(req, 'host').trim();
  const hostname = hostHeader.split(':')[0].toLowerCase();
  const isLocalDev =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost');
  // Local dev follows the host the browser is actually on so spare-port
  // journeys (checkout callback, OAuth redirect_uri, invitation links) stay on
  // the booted origin; APP_URL still wins for production hostnames.
  if (isLocalDev && hostHeader) {
    const proto = headerValue(req, 'x-forwarded-proto') || req.protocol || 'http';
    return `${proto}://${hostHeader}`;
  }
  const configured = (process.env['APP_URL'] || '').trim().replace(/\/$/, '');
  if (configured && configured.startsWith('http')) return configured;
  const proto = headerValue(req, 'x-forwarded-proto') || req.protocol || 'http';
  const host = headerValue(req, 'host') || 'localhost:3000';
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
  const router = createSafeRouter();

  // Directory role attribute -> workspace RoleKey mapping for SCIM provisioning
  // (W-16). A directory user carrying a known role is provisioned with it; an
  // unknown role is rejected explicitly instead of silently falling back to member.
  const DIRECTORY_ROLE_ALIASES: Record<string, string[]> = {
    org_admin: ['org_admin', 'admin', 'administrator', 'owner', 'super_admin'],
    member: ['member', 'user', 'employee', 'staff', ''],
    relationship_manager: ['relationship_manager', 'relationship manager', 'rm'],
    external_participant: ['external_participant', 'external', 'guest', 'contractor'],
  };
  function scimDirectoryRole(payload: Record<string, unknown>): { roleKey: string; rejected?: string } {
    const rawRoles: unknown[] = Array.isArray(payload['roles']) ? (payload['roles'] as unknown[]) : [];
    const values: string[] = [];
    for (const r of rawRoles) {
      if (r && typeof r === 'object' && typeof (r as { value?: unknown }).value === 'string') values.push(String((r as { value: unknown }).value));
      else if (typeof r === 'string') values.push(r);
    }
    const top = typeof payload['role'] === 'string' ? payload['role'] : '';
    const ext = payload['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'];
    if (ext && typeof ext === 'object' && typeof (ext as { role?: unknown }).role === 'string') values.push(String((ext as { role: unknown }).role));
    if (top) values.push(top);
    const seen = values.map((v) => String(v ?? '').trim().toLowerCase()).filter((v) => v.length > 0);
    if (seen.length === 0) return { roleKey: 'member' };
    let mapped: string | null = null;
    for (const v of seen) {
      const hit = Object.entries(DIRECTORY_ROLE_ALIASES).find(([, aliases]) => aliases.includes(v));
      if (!hit) return { roleKey: 'member', rejected: `Unsupported directory role ${v}; supported roles: org_admin, member, relationship_manager, external_participant.` };
      if (mapped === null) mapped = hit[0];
      else if (mapped !== hit[0]) return { roleKey: 'member', rejected: `Conflicting directory roles ${seen.join(', ')}; provision one role per user.` };
    }
    return { roleKey: mapped ?? 'member' };
  }

  // Verifies signed JWT bearer tokens (FortiOS-style gen-token):
  //   - HS256/384/512 with SCIM_JWT_SECRET (pre-shared key)
  //   - RS256/384/512 with SCIM_JWT_PUBLIC_KEY (certificate public key)
  // The token is only honored when its iss/aud/sub/tenant_id claims all match
  // the configured SCIM tenant (SCIM_JWT_TENANT_ID), so a token minted by
  // another service sharing the secret or certificate cannot provision a
  // different tenant scope. iat/nbf are enforced: future-dated tokens reject.
  function verifyScimJwt(raw: string, tenantId: string): { ok: boolean; reason?: string; tenantId?: string } {
    const parts = raw.split('.');
    if (parts.length !== 3) return { ok: false, reason: 'The provisioning token is malformed.' };
    let header: { alg?: string };
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      return { ok: false, reason: 'The provisioning token segments are malformed.' };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= 0) return { ok: false, reason: 'Token missing expiry.' };
    if (payload.exp * 1000 < Date.now()) return { ok: false, reason: 'Token expired.' };
    const nowSec = Date.now() / 1000;
    const skewSec = 30;
    if (typeof payload.iat === 'number' && payload.iat > nowSec + skewSec) return { ok: false, reason: 'Token issued in the future.' };
    if (typeof payload.nbf === 'number' && payload.nbf > nowSec + skewSec) return { ok: false, reason: 'Token not yet valid.' };
    // Claim pinning: iss/aud/sub/tenant_id must be the configured SCIM tenant.
    const tenantMatches = (value: unknown): boolean =>
      value === tenantId || (Array.isArray(value) && value.includes(tenantId));
    for (const name of ['iss', 'aud', 'sub', 'tenant_id'] as const) {
      if (!tenantMatches(payload[name])) {
        return { ok: false, reason: 'The token does not match the configured SCIM tenant.' };
      }
    }
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], 'base64url');
    const alg = header.alg || '';
    try {
      if (alg.startsWith('HS')) {
        const secret = (process.env['SCIM_JWT_SECRET'] || '').trim();
        if (!secret) return { ok: false, reason: 'The SCIM signing secret is not configured.' };
        const expected = crypto.createHmac(alg === 'HS384' ? 'sha384' : alg === 'HS512' ? 'sha512' : 'sha256', secret).update(signingInput).digest();
        if (expected.length !== signature.length || !crypto.timingSafeEqual(expected, signature)) {
          return { ok: false, reason: 'Invalid signature.' };
        }
        return { ok: true, tenantId: String(payload.tenant_id) };
      }
      if (alg.startsWith('RS')) {
        const publicKey = scimPublicKeyPem();
        if (!publicKey) return { ok: false, reason: 'The SCIM public key is not configured.' };
        const hash = alg === 'RS384' ? 'sha384' : alg === 'RS512' ? 'sha512' : 'sha256';
        if (!crypto.verify(hash, signingInput, publicKey, signature)) return { ok: false, reason: 'Invalid signature.' };
        return { ok: true, tenantId: String(payload.tenant_id) };
      }
      return { ok: false, reason: 'The token signing algorithm is not supported.' };
    } catch {
      return { ok: false, reason: 'Signature verification failed.' };
    }
  }

  // SCIM_JWT_PUBLIC_KEY PEM: env files escape newlines as literal \n sequences
  // while other deployments set real newlines; accept both forms instead of
  // assuming one escaping (the old replace-everything hack broke real-newline PEMs).
  function scimPublicKeyPem(): string {
    const raw = (process.env['SCIM_JWT_PUBLIC_KEY'] || '').trim();
    if (!raw) return '';
    if (!raw.includes('\n') && raw.includes('\\n')) return raw.replace(/\\n/g, '\n').trim();
    return raw;
  }

  async function authScim(req: Request, res: Response): Promise<typeof s.scimTokens.$inferSelect | null> {
    const header = headerValue(req, 'authorization');
    if (!header.startsWith('Bearer ')) {
      res.status(401).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Bearer SCIM token required.', status: '401' });
      return null;
    }
    const raw = header.slice(7).trim();

    // Signed JWT bearer token path (FortiOS / enterprise IdP generated).
    if (raw.split('.').length === 3 && (process.env['SCIM_JWT_SECRET'] || process.env['SCIM_JWT_PUBLIC_KEY'])) {
      // JWT bearer is trusted for the configured SCIM tenant only: every claim is
      // pinned to SCIM_JWT_TENANT_ID before the token scopes anything.
      const tenantId = (process.env['SCIM_JWT_TENANT_ID'] || '').trim();
      if (!tenantId) {
        res.status(500).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'The SCIM tenant ID is not configured.', status: '500' });
        return null;
      }
      const jwt = verifyScimJwt(raw, tenantId);
      if (!jwt.ok) {
        res.status(401).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: jwt.reason || 'Invalid bearer token.', status: '401' });
        return null;
      }
      // Tenant-scoped: the request runs under the tenant the token itself claims.
      await scopeRequestTenant(jwt.tenantId ?? tenantId);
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
    const tokRows = await bypassScope(
      () =>
        db
          .select()
          .from(s.scimTokens)
          .where(and(eq(s.scimTokens.tokenHash, hash), eq(s.scimTokens.revoked, false))),
      { strictOrg: true },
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
      // SCIM 2.0 pagination: startIndex is 1-based, count is page size (absent = all).
      const scimListQuerySchema = z.object({
        startIndex: z
          .preprocess((v) => (v === undefined || v === '' ? 1 : Number(v)), z.number())
          .refine((n) => Number.isInteger(n) && n >= 1, { message: 'startIndex must be a positive integer (1-based).' }),
        count: z
          .preprocess((v) => (v === undefined || v === '' ? null : Number(v)), z.number().nullable())
          .refine((n) => n === null || (Number.isInteger(n) && n >= 0), { message: 'count must be a non-negative integer.' }),
        filter: z
          .preprocess((v) => (typeof v === 'string' ? v.trim() : ''), z.string())
          .refine(
            (f) => f === '' || /^userName\s+eq\s+"([^"]*)"$/i.test(f) || /^userName\s+eq\s+([^\s"]+)$/i.test(f),
            { message: 'This SCIM filter is not supported; only simple user name lookups work.' },
          ),
      });
      const parsedQ = scimListQuerySchema.safeParse(req.query);
      if (!parsedQ.success) {
        const field = String(parsedQ.error.issues[0]?.path[0] ?? '');
        const detail =
          field === 'startIndex'
            ? 'startIndex must be a positive integer (1-based).'
            : field === 'count'
              ? 'count must be a non-negative integer.'
              : 'This SCIM filter is not supported; only simple user name lookups work.';
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail, status: '400' });
        return;
      }
      const startIndex = parsedQ.data.startIndex;
      const count = parsedQ.data.count === null ? null : Math.floor(parsedQ.data.count);
      const filter = parsedQ.data.filter;
      // filter=userName eq "<value>" (case-insensitive email match); anything else is rejected.
      let userNameEq: string | null = null;
      if (filter) {
        const quoted = /^userName\s+eq\s+"([^"]*)"$/i.exec(filter);
        const bare = /^userName\s+eq\s+([^\s"]+)$/i.exec(filter);
        if (!quoted && !bare) {
          res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'This SCIM filter is not supported; only simple user name lookups work.', status: '400' });
          return;
        }
        userNameEq = (quoted ? quoted[1] : bare![1]).trim();
      }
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
      let page = resources;
      if (userNameEq !== null) {
        const needle = userNameEq.toLowerCase();
        page = resources.filter((r) => String(r.userName ?? '').toLowerCase() === needle);
      }
      const totalResults = page.length;
      const from = Math.max(0, startIndex - 1);
      const sliced = count === null ? page.slice(from) : page.slice(from, from + count);
      await db.insert(s.scimSyncLogs).values({
        id: `scim_log_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tok.organizationId,
        method: 'GET',
        resourcePath: '/api/scim/v2/Users',
        statusCode: 200,
        summary: `Listed ${sliced.length} directory user(s).`,
        isDemo: tok.isDemo,
      });
      res.setHeader('Content-Type', 'application/scim+json');
      res.json({
        schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
        totalResults,
        itemsPerPage: sliced.length,
        startIndex,
        Resources: sliced,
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
      const scimUserSchema = z.object({
        userName: z
          .string()
          .min(1)
          .refine((v) => {
            const e = v.trim().toLowerCase();
            return !!e && e.includes('@');
          }, 'A valid user name (email) is required.'),
        displayName: z.string().optional().nullable(),
        active: z.boolean().optional().nullable(),
      });
      const parsedScimUser = scimUserSchema.safeParse(req.body);
      if (!parsedScimUser.success) {
        const field = String(parsedScimUser.error.issues[0]?.path[0] ?? '');
        const detail =
          field === 'userName'
            ? 'A valid user name (email) is required.'
            : firstFieldMessage(parsedScimUser.error, 'Invalid SCIM user.');
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail, status: '400' });
        return;
      }
      const body = parsedScimUser.data;
      const email = String(body.userName || '').trim().toLowerCase();
      const displayName = String(body.displayName || email.split('@')[0] || 'Provisioned User').trim().slice(0, 120);
      // W-16: the directory role attribute maps to a workspace roleKey; an
      // unmappable role is rejected explicitly instead of silently provisioning member.
      const directoryRole = scimDirectoryRole(req.body as Record<string, unknown>);
      if (directoryRole.rejected) {
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: directoryRole.rejected, status: '400' });
        return;
      }
      // Re-provisioning guard: users.email is unique, so an existing row for this
      // userName is reused instead of creating a duplicate shadow account. A
      // provisioned user never becomes the tenant org's activeOrganizationId owner
      // without verification: ownership stays null until the account verifies.
      const [existing] = await db
        .select()
        .from(s.users)
        .where(sql`lower(${s.users.email}) = ${email}`)
        .orderBy(asc(s.users.createdAt))
        .limit(1);
      const [existingMember] = existing
        ? await db
            .select({ status: s.organizationMembers.status, roleKey: s.organizationMembers.roleKey })
            .from(s.organizationMembers)
            .where(and(eq(s.organizationMembers.organizationId, tok.organizationId), eq(s.organizationMembers.userId, existing.id)))
            .limit(1)
        : [];
      if (existing && !existingMember) {
        res.status(409).json({
          schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
          detail: 'A user with this userName exists outside this workspace. SCIM cannot attach or modify another tenant’s user.',
          status: '409',
        });
        return;
      }
      const alreadySeated = Boolean(existingMember && existingMember.status === 'active' && roleConsumesSeat(existingMember.roleKey));
      // W-06: seat-consuming writes run inside seatRoom's advisory-locked
      // callback so check-and-reserve and the membership insert/update commit in
      // one transaction; concurrent SCIM creates cannot oversell seats.
      let created: { id: string; email: string; displayName: string } | null = null;
      let scimVerifyToken: string | null = null;
      const seatWrites = async (tx: typeof db): Promise<void> => {
        if (existing) {
          created = { id: existing.id, email: existing.email ?? email, displayName: existing.displayName ?? displayName };
          // B-01: never mutate the global identity row for an existing user from
          // tenant SCIM. Only the membership in this workspace changes.
          if (existingMember) {
            await tx
              .update(s.organizationMembers)
              .set({ status: body.active === false ? 'suspended' : 'active' })
              .where(and(eq(s.organizationMembers.organizationId, tok.organizationId), eq(s.organizationMembers.userId, existing.id)));
          } else {
            await tx.insert(s.organizationMembers).values({
              id: `om_${crypto.randomBytes(6).toString('hex')}`,
              organizationId: tok.organizationId,
              userId: existing.id,
              roleKey: directoryRole.roleKey,
              department: 'Directory Synced',
              status: body.active === false ? 'suspended' : 'active',
            });
          }
        } else {
          const userId = `usr_scim_${crypto.randomBytes(8).toString('hex')}`;
          const [row] = await tx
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
              isDemo: tok.isDemo,
            })
            .returning();
          created = { id: row.id, email: row.email ?? email, displayName: row.displayName ?? displayName };
          await tx.insert(s.organizationMembers).values({
            id: `om_${crypto.randomBytes(6).toString('hex')}`,
            organizationId: tok.organizationId,
            userId: row.id,
            roleKey: directoryRole.roleKey,
            department: 'Directory Synced',
            status: body.active === false ? 'suspended' : 'active',
          });
          if (!tok.isDemo) {
            const token = mintEmailVerificationToken(row.id, email);
            if (token) scimVerifyToken = token;
          }
        }
      };
      if (body.active !== false && !alreadySeated) {
        if (!(await seatRoom(res, tok.organizationId, 1, seatWrites))) return;
      } else {
        await seatWrites(db);
      }
      if (scimVerifyToken) {
        const base = localDevOrigin(req) ?? (process.env['APP_URL'] || 'https://tessera.aiazimara.com').replace(/\/$/, '');
        const link = `${base}/auth/verify?token=${encodeURIComponent(scimVerifyToken)}`;
        fireAndForget('scim-verify', () => sendVerificationEmail(email, link));
      }
      await appendAuditEvent({
        organizationId: tok.organizationId,
        actorUserId: null,
        actorLabel: 'SCIM Provisioning',
        action: body.active === false ? 'scim.user_suspended' : existing ? 'scim.user_reactivated' : 'scim.user_provisioned',
        resourceType: 'organization_member',
        resourceId: created!.id,
        summary: `SCIM ${body.active === false ? 'suspended' : existing ? 'reactivated' : 'provisioned'} directory user ${email} as member.`,
        correlationId: (req as { correlationId?: string }).correlationId,
        isDemo: tok.isDemo,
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
        id: created!.id,
        userName: created!.email,
        displayName: created!.displayName,
        active: body.active !== false,
      });
    } catch {
      res.status(500).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Unable to provision user.', status: '500' });
    }
  });

  // RFC 7644 required endpoints: fetch, replace, and delete a directory user.
  async function scimUserResource(organizationId: string, userId: string) {
    const [member] = await db
      .select({ status: s.organizationMembers.status, roleKey: s.organizationMembers.roleKey })
      .from(s.organizationMembers)
      .where(and(eq(s.organizationMembers.organizationId, organizationId), eq(s.organizationMembers.userId, userId)))
      .limit(1);
    if (!member) return null;
    const [u] = await db.select().from(s.users).where(eq(s.users.id, userId)).limit(1);
    return {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      id: userId,
      userName: u?.email || userId,
      displayName: u?.displayName || 'Member',
      active: member.status === 'active',
      emails: u?.email ? [{ value: u.email, primary: true }] : [],
      meta: { resourceType: 'User' },
    };
  }

  router.get('/Users/:id', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: firstFieldMessage(parsedParams.error, 'Invalid identifier.'), status: '400' });
        return;
      }
      const resource = await scimUserResource(tok.organizationId, parsedParams.data.id);
      if (!resource) {
        res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'User not found in tenant.', status: '404' });
        return;
      }
      await db.insert(s.scimSyncLogs).values({
        id: `scim_log_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tok.organizationId,
        method: 'GET',
        resourcePath: `/api/scim/v2/Users/${parsedParams.data.id}`,
        statusCode: 200,
        summary: `Fetched directory user ${parsedParams.data.id}.`,
        isDemo: tok.isDemo,
      });
      res.setHeader('Content-Type', 'application/scim+json').json(resource);
    } catch {
      res.status(500).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Unable to fetch user.', status: '500' });
    }
  });

  router.put('/Users/:id', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: firstFieldMessage(parsedParams.error, 'Invalid identifier.'), status: '400' });
        return;
      }
      const targetUserId = parsedParams.data.id;
      const scimReplaceSchema = z.object({
        displayName: z.string().optional().nullable(),
        active: z.boolean().optional().nullable(),
      });
      const parsedBody = scimReplaceSchema.safeParse(req.body);
      if (!parsedBody.success) {
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: firstFieldMessage(parsedBody.error, 'Invalid SCIM user.'), status: '400' });
        return;
      }
      const body = parsedBody.data;
      const [before] = await db
        .select({ status: s.organizationMembers.status, roleKey: s.organizationMembers.roleKey })
        .from(s.organizationMembers)
        .where(and(eq(s.organizationMembers.organizationId, tok.organizationId), eq(s.organizationMembers.userId, targetUserId)))
        .limit(1);
      if (!before) {
        res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'User not found in tenant.', status: '404' });
        return;
      }
      const activating = body.active !== false && before.status !== 'active' && roleConsumesSeat(before.roleKey);
      // W-06: reactivation's seat-consuming status writes run inside the locked
      // callback so concurrent reactivations cannot oversell seats.
      const seatWrites = async (tx: typeof db): Promise<void> => {
        // B-01: SCIM only changes this tenant's membership status. Global users.status
        // and users.displayName are shared across tenants and must never be rewritten
        // from a single tenant's directory token.
        await tx
          .update(s.organizationMembers)
          .set({ status: body.active === false ? 'suspended' : 'active' })
          .where(and(eq(s.organizationMembers.organizationId, tok.organizationId), eq(s.organizationMembers.userId, targetUserId)));
      };
      if (activating) {
        if (!(await seatRoom(res, tok.organizationId, 1, seatWrites))) return;
      } else {
        await seatWrites(db);
      }
      if (body.active === false) {
        await syncSeatsUsed(tok.organizationId).catch((e) => console.error('Seat sync after SCIM deactivate failed:', e instanceof Error ? e.message : e));
      }
      await appendAuditEvent({
        organizationId: tok.organizationId,
        actorUserId: null,
        actorLabel: 'SCIM Provisioning',
        action: body.active === false ? 'scim.user_suspended' : before.status === 'active' ? 'scim.user_updated' : 'scim.user_reactivated',
        resourceType: 'organization_member',
        resourceId: targetUserId,
        summary: `SCIM replaced directory user ${targetUserId} (active=${body.active !== false}).`,
        correlationId: (req as { correlationId?: string }).correlationId,
        isDemo: tok.isDemo,
      });
      await db.insert(s.scimSyncLogs).values({
        id: `scim_log_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tok.organizationId,
        method: 'PUT',
        resourcePath: `/api/scim/v2/Users/${targetUserId}`,
        statusCode: 200,
        summary: `Replaced directory user ${targetUserId}.`,
        isDemo: tok.isDemo,
      });
      const resource = await scimUserResource(tok.organizationId, targetUserId);
      res.setHeader('Content-Type', 'application/scim+json').json(resource ?? { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], id: targetUserId, active: body.active !== false });
    } catch {
      res.status(500).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Unable to replace user.', status: '500' });
    }
  });

  router.delete('/Users/:id', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: firstFieldMessage(parsedParams.error, 'Invalid identifier.'), status: '400' });
        return;
      }
      const targetUserId = parsedParams.data.id;
      const [before] = await db
        .select({ status: s.organizationMembers.status })
        .from(s.organizationMembers)
        .where(and(eq(s.organizationMembers.organizationId, tok.organizationId), eq(s.organizationMembers.userId, targetUserId)))
        .limit(1);
      if (!before) {
        res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'User not found in tenant.', status: '404' });
        return;
      }
      await db
        .delete(s.organizationMembers)
        .where(and(eq(s.organizationMembers.organizationId, tok.organizationId), eq(s.organizationMembers.userId, targetUserId)));
      // Deprovision frees the seat symmetrically with activation.
      await syncSeatsUsed(tok.organizationId).catch((e) => console.error('Seat sync after SCIM delete failed:', e instanceof Error ? e.message : e));
      await appendAuditEvent({
        organizationId: tok.organizationId,
        actorUserId: null,
        actorLabel: 'SCIM Provisioning',
        action: 'scim.user_deprovisioned',
        resourceType: 'organization_member',
        resourceId: targetUserId,
        summary: `SCIM deprovisioned directory user ${targetUserId}; membership removed and seat freed.`,
        correlationId: (req as { correlationId?: string }).correlationId,
        isDemo: tok.isDemo,
      });
      await db.insert(s.scimSyncLogs).values({
        id: `scim_log_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tok.organizationId,
        method: 'DELETE',
        resourcePath: `/api/scim/v2/Users/${targetUserId}`,
        statusCode: 204,
        summary: `Deprovisioned directory user ${targetUserId}.`,
        isDemo: tok.isDemo,
      });
      res.status(204).end();
    } catch {
      res.status(500).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Unable to delete user.', status: '500' });
    }
  });

  router.patch('/Users/:id', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: firstFieldMessage(parsedParams.error, 'Invalid identifier.'), status: '400' });
        return;
      }
      const targetUserId = parsedParams.data.id;
      const scimPatchSchema = z.object({
        active: z.boolean().optional().nullable(),
        Operations: z.array(z.object({ path: z.string().optional().nullable(), value: z.unknown().optional() })).optional(),
      });
      const parsedBody = scimPatchSchema.safeParse(req.body);
      if (!parsedBody.success) {
        res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: firstFieldMessage(parsedBody.error, 'Invalid SCIM patch.'), status: '400' });
        return;
      }
      const body = parsedBody.data;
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
      // W-06: reactivation's seat-consuming status write runs inside the locked
      // callback so concurrent reactivations cannot oversell seats.
      const seatResult: { row?: { status: string } } = {};
      const seatWrites = async (tx: typeof db): Promise<void> => {
        const rows = await tx
          .update(s.organizationMembers)
          .set({ status: active === false ? 'suspended' : 'active' })
          .where(
            and(
              eq(s.organizationMembers.organizationId, tok.organizationId),
              eq(s.organizationMembers.userId, targetUserId),
            ),
          )
          .returning({ status: s.organizationMembers.status });
        seatResult.row = rows[0] ?? undefined;
      };
      if (activating) {
        if (!(await seatRoom(res, tok.organizationId, 1, seatWrites))) return;
      } else {
        await seatWrites(db);
      }
      const updated: { status: string } | null = seatResult.row ?? null;
      if (!updated) {
        res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'User not found in tenant.', status: '404' });
        return;
      }
      // Deactivate frees the seat symmetrically: activation checked seatRoom, so
      // suspension/deprovision re-syncs seatsUsed instead of leaking the seat.
      if (active === false) {
        await syncSeatsUsed(tok.organizationId).catch((e) => console.error('Seat sync after SCIM deactivate failed:', e instanceof Error ? e.message : e));
      }
      await appendAuditEvent({
        organizationId: tok.organizationId,
        actorUserId: null,
        actorLabel: 'SCIM Provisioning',
        action: active === false ? 'scim.user_suspended' : before?.status === 'active' ? 'scim.user_updated' : 'scim.user_reactivated',
        resourceType: 'organization_member',
        resourceId: targetUserId,
        summary: `SCIM updated directory user ${targetUserId} status to ${String(updated.status ?? '').replace(/_/g, ' ')}.`,
        correlationId: (req as { correlationId?: string }).correlationId,
        isDemo: tok.isDemo,
      });
      await db.insert(s.scimSyncLogs).values({
        id: `scim_log_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tok.organizationId,
        method: 'PATCH',
        resourcePath: `/api/scim/v2/Users/${targetUserId}`,
        statusCode: 200,
        summary: `Updated user ${targetUserId} status to ${String(updated.status).replace(/_/g, ' ')}.`,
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

  // RFC 7644 Groups surface (W-16): directory group -> role sync is not
  // supported; the endpoints answer explicitly so SCIM discovery never 404s.
  router.get('/Groups', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    res.setHeader('Content-Type', 'application/scim+json').json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: 0,
      startIndex: 1,
      itemsPerPage: 0,
      Resources: [],
    });
  });
  router.post('/Groups', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    res.status(501).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Group provisioning is not supported; provision directory users and map roles per user.', status: '501' });
  });
  router.get('/Groups/:id', async (req, res) => {
    const tok = await authScim(req, res);
    if (!tok) return;
    if (!(await featureGate(res, tok.organizationId, 'samlScim'))) return;
    res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Group not found in tenant.', status: '404' });
  });

  return router;
}

// ============================================================================
// PROTECTED ENTERPRISE ROUTER (/api/v1/*)
// ============================================================================
export function createEnterpriseRouter(): Router {
  const router = createSafeRouter();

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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid invitation details.') });
        return;
      }
      // Entitlement: every seat-consuming invitation reserves one of the plan's seats.
      const tok = generatePrefixedToken('inv_');
      let created: any;
      if (roleConsumesSeat(parsed.data.roleKey)) {
        const room = await seatRoom(res, actor.organizationId, 1, async (tx) => {
          const [row] = await tx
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
          created = row;
        });
        if (!room) return;
      } else {
        const [row] = await db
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
        created = row;
      }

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
      let invitationEmailQueued = false;
      if (!actor.isSandbox) {
        const [orgRow] = await db
          .select({ name: s.organizations.name })
          .from(s.organizations)
          .where(eq(s.organizations.id, actor.organizationId))
          .limit(1);
        const orgName = orgRow?.name || 'Tessera Workspace';
        const roleLabel = created.roleKey.replace(/_/g, ' ');
        // R3-E-11: await the durable outbox enqueue instead of hiding a failed
        // enqueue in fireAndForget; the response states whether mail was queued.
        invitationEmailQueued = await sendInvitationEmail(created.email, orgName, inviteUrl, actor.displayName, roleLabel);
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
      res.status(201).json({ invitation: created, inviteUrl, emailQueued: invitationEmailQueued });
    } catch {
      res.status(500).json({ error: 'Unable to create invitation.' });
    }
  });

  router.delete('/org/invitations/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid invitation.') });
        return;
      }
      const [updated] = await db
        .update(s.workspaceInvitations)
        .set({ status: 'revoked' })
        .where(
          and(
            eq(s.workspaceInvitations.id, parsedParams.data.id),
            eq(s.workspaceInvitations.organizationId, actor.organizationId),
            // B1: only a still-pending invitation can be revoked; an accepted or
            // expired one must never flip backwards.
            eq(s.workspaceInvitations.status, 'pending'),
          ),
        )
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Invitation not found or no longer pending.' });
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
      const membersQuerySchema = z.object({
        limit: z.preprocess((v) => {
          if (v === undefined || v === '') return undefined;
          const n = Number(v);
          return Number.isFinite(n) ? n : undefined;
        }, z.number().optional()),
        offset: z.preprocess((v) => {
          if (v === undefined || v === '') return undefined;
          const n = Number(v);
          return Number.isFinite(n) ? n : undefined;
        }, z.number().optional()),
      });
      const parsedQ = membersQuerySchema.safeParse(req.query);
      if (!parsedQ.success) {
        res.status(400).json({ error: firstFieldMessage(parsedQ.error, 'Invalid members query.') });
        return;
      }
      const rawLimit = parsedQ.data.limit ?? 500;
      const rawOffset = parsedQ.data.offset ?? 0;
      const limit = Number.isFinite(rawLimit) ? Math.min(1000, Math.max(1, Math.floor(rawLimit))) : 500;
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
      const memberRows = await db
        .select()
        .from(s.organizationMembers)
        .where(eq(s.organizationMembers.organizationId, actor.organizationId))
        .limit(limit)
        .offset(offset);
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
      const [{ totalMembers }] = await db
        .select({ totalMembers: sql<number>`count(*)` })
        .from(s.organizationMembers)
        .where(eq(s.organizationMembers.organizationId, actor.organizationId));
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
        limit,
        offset,
        total: Number(totalMembers ?? 0),
        truncated: offset + memberRows.length < Number(totalMembers ?? 0),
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid member update.') });
        return;
      }
      const paramsSchema = z.object({ memberId: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid member update.') });
        return;
      }
      // Entitlement: reactivating a seat-consuming member (or converting an
      // external participant into a paid seat) must fit the plan's seats.
      let updated: typeof s.organizationMembers.$inferSelect | null = null;
      const [before] = await db
        .select({ roleKey: s.organizationMembers.roleKey, status: s.organizationMembers.status })
        .from(s.organizationMembers)
        .where(
          and(
            eq(s.organizationMembers.id, parsedParams.data.memberId),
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
        // W-06: a seat-granting role change writes inside the locked callback so
        // concurrent role changes cannot oversell seats.
        const seatWrites = async (tx: typeof db): Promise<void> => {
          const rows = await tx
            .update(s.organizationMembers)
            .set(parsed.data)
            .where(
              and(
                eq(s.organizationMembers.id, parsedParams.data.memberId),
                eq(s.organizationMembers.organizationId, actor.organizationId),
              ),
            )
            .returning();
          updated = rows[0] ?? null;
        };
        if (!wasSeat && willSeat) {
          if (!(await seatRoom(res, actor.organizationId, 1, seatWrites))) return;
        } else {
          await seatWrites(db);
        }
      } else {
        const rows = await db
          .update(s.organizationMembers)
          .set(parsed.data)
          .where(
            and(
              eq(s.organizationMembers.id, parsedParams.data.memberId),
              eq(s.organizationMembers.organizationId, actor.organizationId),
            ),
          )
          .returning();
        updated = rows[0] ?? null;
      }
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
        summary: `Updated member ${updated.id} (role=${String(updated.roleKey).replace(/_/g, ' ')}, status=${String(updated.status).replace(/_/g, ' ')}).`,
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
      const paramsSchema = z.object({ token: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid invitation token.') });
        return;
      }
      const hash = hashSecretToken(parsedParams.data.token);
      // B2: single-flight per invitation token - two devices accepting the same
      // token serialize here so the second accept observes the first's terminal
      // compare-and-set instead of racing it.
      const flightKey = `inv-accept:${hash}`;
      await db.execute(sql`SELECT pg_advisory_lock(hashtext(${flightKey}))`);
      try {
      const [invRow] = await bypassLookup(() =>
        db
          .select()
          .from(s.workspaceInvitations)
          .where(eq(s.workspaceInvitations.tokenHash, hash)),
      );
      if (!invRow) {
        res.status(404).json({ error: 'Invitation is invalid or no longer pending.' });
        return;
      }
      // Re-scope to the inviting tenant before any membership/seat write; the hash
      // lookup itself ran org-blind inside the bypassLookup tenant-less window.
      await scopeRequestTenant(invRow.organizationId);
      // Re-read the invitation under the inviting tenant's scope instead of trusting
      // the org-blind snapshot: fails closed on stale rows (concurrent accept, admin
      // revoke, expiry sweep) and re-validates status/expiry/email re-scoped.
      const [fresh] = await db
        .select()
        .from(s.workspaceInvitations)
        .where(eq(s.workspaceInvitations.tokenHash, hash))
        .limit(1);
      if (!fresh || fresh.status !== 'pending' || fresh.isDemo) {
        res.status(404).json({ error: 'Invitation is invalid or no longer pending.' });
        return;
      }
      if (fresh.expiresAt.getTime() < Date.now()) {
        // B1: the sweep only expires a still-pending invitation.
        await db
          .update(s.workspaceInvitations)
          .set({ status: 'expired' })
          .where(and(eq(s.workspaceInvitations.id, fresh.id), eq(s.workspaceInvitations.status, 'pending')));
        res.status(410).json({ error: 'Invitation has expired.' });
        return;
      }
      if (actor.email.toLowerCase() !== fresh.email.toLowerCase()) {
        res.status(403).json({
          error: `This invitation was issued for ${fresh.email}. Sign in with that email address to accept it.`,
        });
        return;
      }
      const inv = fresh;
      // Entitlement: accepting a seat-consuming invitation must fit the plan's seats.
      if (roleConsumesSeat(inv.roleKey)) {
        const [alreadyOutside] = await bypassScope(() =>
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
        const acceptWrites = async (tx: typeof db): Promise<unknown> => {
            // B1: the terminal accept is the compare-and-set INSIDE the locked seat
            // room and BEFORE any membership write, so a concurrent revoke/expiry can
            // never flip the invitation after seats were granted.
            const [claimed] = await tx
              .update(s.workspaceInvitations)
              .set({ status: 'accepted', acceptedAt: new Date() })
              .where(
                and(
                  eq(s.workspaceInvitations.id, inv.id),
                  eq(s.workspaceInvitations.status, 'pending'),
                  sql`${s.workspaceInvitations.expiresAt} > now()`,
                ),
              )
              .returning({ id: s.workspaceInvitations.id });
            if (!claimed) {
              const [stale] = await tx
                .select({ status: s.workspaceInvitations.status, expiresAt: s.workspaceInvitations.expiresAt })
                .from(s.workspaceInvitations)
                .where(eq(s.workspaceInvitations.id, inv.id))
                .limit(1);
              const expired = !stale || stale.expiresAt.getTime() <= Date.now();
              throw new SeatRoomClaimError(
                expired ? 410 : 409,
                expired ? 'Invitation has expired.' : 'Invitation was already accepted or is no longer pending.',
              );
            }
            // B2: membership re-check lives inside the locked room tx; a member who
            // accepts again needs no new seat and no duplicate membership row.
            const [already] = await tx
              .select({ id: s.organizationMembers.id })
              .from(s.organizationMembers)
              .where(
                and(
                  eq(s.organizationMembers.organizationId, inv.organizationId),
                  eq(s.organizationMembers.userId, actor.userId),
                ),
              )
              .limit(1);
            if (already) return true;
            const [inserted] = await tx
              .insert(s.organizationMembers)
              .values({
                id: `om_${crypto.randomBytes(6).toString('hex')}`,
                organizationId: inv.organizationId,
                userId: actor.userId,
                teamId: inv.teamId,
                roleKey: inv.roleKey === 'platform_admin' ? 'member' : inv.roleKey,
                status: 'active',
              })
              .onConflictDoNothing()
              .returning({ id: s.organizationMembers.id });
            // B2: an unexpected conflict means the seat was not reserved by this accept.
            if (!inserted) return false;
            return true;
          };
        let room: boolean;
        try {
          room = alreadyOutside
            ? await db.transaction(async (tx) => {
                await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${inv.organizationId}))`);
                const w = await acceptWrites(tx);
                if (w === false) throw new SeatRoomWriteFailed();
                return true;
              })
            : await seatRoom(res, inv.organizationId, 1, acceptWrites);
        } catch (err) {
          if (err instanceof SeatRoomClaimError) {
            res.status(err.statusCode).json({ error: err.message });
            return;
          }
          if (err instanceof SeatRoomWriteFailed) {
            room = false;
          } else {
            throw err;
          }
        }
        if (!room) return;
      }
      if (!roleConsumesSeat(inv.roleKey)) {
        try {
          await db.transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${inv.organizationId}))`);
            // B1: the compare-and-set flip precedes any membership write here too.
            const [c] = await tx
              .update(s.workspaceInvitations)
              .set({ status: 'accepted', acceptedAt: new Date() })
              .where(
                and(
                  eq(s.workspaceInvitations.id, inv.id),
                  eq(s.workspaceInvitations.status, 'pending'),
                  sql`${s.workspaceInvitations.expiresAt} > now()`,
                ),
              )
              .returning({ id: s.workspaceInvitations.id });
            if (!c) {
              const [stale] = await tx
                .select({ status: s.workspaceInvitations.status, expiresAt: s.workspaceInvitations.expiresAt })
                .from(s.workspaceInvitations)
                .where(eq(s.workspaceInvitations.id, inv.id))
                .limit(1);
              const expired = !stale || stale.expiresAt.getTime() <= Date.now();
              throw new SeatRoomClaimError(
                expired ? 410 : 409,
                expired ? 'Invitation has expired.' : 'Invitation was already accepted or is no longer pending.',
              );
            }
            await tx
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
          });
        } catch (err) {
          if (err instanceof SeatRoomClaimError) {
            res.status(err.statusCode).json({ error: err.message });
            return;
          }
          throw err;
        }
      }
      await db
        .update(s.users)
        .set({ activeOrganizationId: inv.organizationId, updatedAt: new Date() })
        .where(eq(s.users.id, actor.userId));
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
      } finally {
        await db.execute(sql`SELECT pg_advisory_unlock(hashtext(${flightKey}))`).catch(() => undefined);
      }
    } catch {
      res.status(500).json({ error: 'Unable to accept invitation.' });
    }
  });

  // --- SSO, DOMAIN VERIFICATION & SCIM ---
  router.get('/org/sso', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      // R3-F-19: GET must not write. Missing config is represented as an unsaved
      // default; PATCH creates the row and its DNS verification token.
      const [cfg] = await db.select().from(s.ssoConfigs).where(eq(s.ssoConfigs.organizationId, actor.organizationId));
      const effective = cfg ?? {
        id: '',
        organizationId: actor.organizationId,
        providerType: 'none',
        enabled: false,
        enforceForDomain: false,
        allowAdminBypass: true,
        jitProvisioning: false,
        defaultRole: 'member',
        idpEntityId: '',
        idpSsoUrl: '',
        idpCertificate: '',
        oidcIssuerUrl: '',
        oidcClientId: '',
        allowedDomains: org?.domain ? [org.domain] : [],
        domainVerifyToken: '',
        isDemo: actor.isSandbox,
        updatedAt: new Date(),
      };
      const origin = getAppOrigin(req);
      res.json({
        config: effective,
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid SSO settings.') });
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
      let updated = (
        await db
          .update(s.ssoConfigs)
          .set({ ...ssoFields, updatedAt: new Date() })
          .where(eq(s.ssoConfigs.organizationId, actor.organizationId))
          .returning()
      )[0];
      if (!updated) {
        // R3-F-19: create the row on the explicit write, not on GET, and mint the
        // DNS verification token at the same time.
        [updated] = await db
          .insert(s.ssoConfigs)
          .values({
            id: `sso_${crypto.randomBytes(6).toString('hex')}`,
            organizationId: actor.organizationId,
            ...ssoFields,
            allowedDomains: ssoFields.allowedDomains ?? (d.domain ? [d.domain.trim().toLowerCase()] : []),
            domainVerifyToken: `tessera-verify=${crypto.randomBytes(10).toString('hex')}`,
            isDemo: actor.isSandbox,
          })
          .returning();
      }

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
      // R3-F-20: verify the published DNS TXT token for live workspaces.
      const [cfg] = await db.select().from(s.ssoConfigs).where(eq(s.ssoConfigs.organizationId, actor.organizationId));
      if (!cfg?.domainVerifyToken) {
        res.status(409).json({ error: 'Save SSO configuration first so a DNS verification token is generated.' });
        return;
      }
      const domain = org.domain.trim().toLowerCase();
      if (!/^[a-z0-9.-]+$/.test(domain)) {
        res.status(400).json({ error: 'The organization domain contains unsupported characters.' });
        return;
      }
      let verified = false;
      try {
        const records = await Promise.race([
          resolveTxt(`_tessera-verify.${domain}`),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('DNS lookup timed out')), 5000)),
        ]);
        verified = records.some((parts) => parts.join('') === cfg.domainVerifyToken);
      } catch {
        verified = false;
      }
      if (verified) {
        await db.update(s.organizations).set({ domainVerified: true, updatedAt: new Date() }).where(eq(s.organizations.id, org.id));
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'security.domain_verified',
          resourceType: 'organization',
          resourceId: org.id,
          summary: `Verified DNS TXT ownership for ${domain}.`,
          correlationId: req.correlationId,
          isDemo: actor.isSandbox,
        });
      }
      res.json({
        domainVerified: verified,
        message: verified
          ? `DNS TXT record verified for ${domain}.`
          : `No matching TXT record found at _tessera-verify.${domain}. Publish "${cfg.domainVerifyToken}" and retry.`,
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
      const scimTokenSchema = z.object({ label: z.string().optional().nullable() });
      const parsedScimToken = scimTokenSchema.safeParse(req.body);
      if (!parsedScimToken.success) {
        res.status(400).json({ error: firstFieldMessage(parsedScimToken.error, 'Invalid SCIM token settings.') });
        return;
      }
      const label = String(parsedScimToken.data.label || 'Directory Sync Token').trim().slice(0, 100);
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
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid SCIM token.') });
        return;
      }
      await db
        .update(s.scimTokens)
        .set({ revoked: true })
        .where(and(eq(s.scimTokens.id, parsedParams.data.id), eq(s.scimTokens.organizationId, req.actor!.organizationId)));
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
        requests: requests.map(decryptComplianceRequestRow),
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid control update.') });
        return;
      }
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid control update.') });
        return;
      }
      const [updated] = await db
        .update(s.complianceControls)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(
          and(
            eq(s.complianceControls.id, parsedParams.data.id),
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
      const formatQuerySchema = z.object({ format: z.preprocess((v) => String(v ?? 'json'), z.string()) });
      const parsedFormatQuery = formatQuerySchema.safeParse(req.query);
      if (!parsedFormatQuery.success) {
        res.status(400).json({ error: firstFieldMessage(parsedFormatQuery.error, 'Invalid questionnaire export.') });
        return;
      }
      const format = String(parsedFormatQuery.data.format || 'json').toLowerCase();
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid compliance request.') });
        return;
      }
      const [org] = await db.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      const complianceRequestId = `creq_${crypto.randomBytes(6).toString('hex')}`;
      const [created] = await db
        .insert(s.complianceRequests)
        .values({
          id: complianceRequestId,
          organizationId: actor.organizationId,
          requestType: parsed.data.requestType,
          requesterName: actor.displayName,
          requesterEmail: actor.email,
          companyName: org?.name || '',
          // notes is encrypted at rest; AAD binds to the compliance request row id.
          notes: encryptPiiField('complianceRequest.notes', complianceRequestId, parsed.data.notes),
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
      res.status(201).json({ request: decryptComplianceRequestRow(created) });
    } catch {
      res.status(500).json({ error: 'Unable to create compliance request.' });
    }
  });

  router.patch('/org/compliance/requests/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      if (!(await featureGate(res, req.actor!.organizationId, 'complianceWorkbench'))) return;
      const complianceStatusSchema = z.object({ status: z.enum(['received', 'in_review', 'fulfilled']) });
      const parsedStatus = complianceStatusSchema.safeParse(req.body);
      if (!parsedStatus.success) {
        res.status(400).json({ error: firstFieldMessage(parsedStatus.error, 'Invalid status.') });
        return;
      }
      const status = parsedStatus.data.status;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid status.') });
        return;
      }
      const [updated] = await db
        .update(s.complianceRequests)
        .set({ status })
        .where(
          and(
            eq(s.complianceRequests.id, parsedParams.data.id),
            eq(s.complianceRequests.organizationId, req.actor!.organizationId),
          ),
        )
        .returning();
      res.json({ request: decryptComplianceRequestRow(updated) });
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid counterparty domain, company, or identifier.') });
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
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid suppression rule.') });
        return;
      }
      await db
        .delete(s.suppressionRules)
        .where(
          and(
            eq(s.suppressionRules.id, parsedParams.data.id),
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid API key settings.') });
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
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid API key.') });
        return;
      }
      await db
        .update(s.apiKeys)
        .set({ revoked: true })
        .where(and(eq(s.apiKeys.id, parsedParams.data.id), eq(s.apiKeys.organizationId, req.actor!.organizationId)));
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid HTTPS webhook URL and at least one event.') });
        return;
      }
      const check = validateExternalUrl(parsed.data.url);
      if (!check.ok) {
        res.status(400).json({ error: friendlyReason(check.reason) || 'Webhook URL must be a public HTTPS endpoint.' });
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
      const webhookPatchSchema = z.object({ active: z.boolean().optional() });
      const parsedPatch = webhookPatchSchema.safeParse(req.body);
      if (!parsedPatch.success) {
        res.status(400).json({ error: firstFieldMessage(parsedPatch.error, 'Invalid webhook update.') });
        return;
      }
      const active = parsedPatch.data.active ?? false;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid webhook update.') });
        return;
      }
      const [updated] = await db
        .update(s.webhookEndpoints)
        .set({ active })
        .where(and(eq(s.webhookEndpoints.id, parsedParams.data.id), eq(s.webhookEndpoints.organizationId, req.actor!.organizationId)))
        .returning({ id: s.webhookEndpoints.id, active: s.webhookEndpoints.active });
      res.json({ endpoint: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update webhook endpoint.' });
    }
  });

  router.delete('/org/webhooks/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      if (!(await featureGate(res, req.actor!.organizationId, 'apiKeysWebhooks'))) return;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid webhook endpoint.') });
        return;
      }
      await db
        .delete(s.webhookEndpoints)
        .where(and(eq(s.webhookEndpoints.id, parsedParams.data.id), eq(s.webhookEndpoints.organizationId, req.actor!.organizationId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete webhook endpoint.' });
    }
  });

  router.post('/org/webhooks/:id/rotate-secret', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      if (!(await featureGate(res, req.actor!.organizationId, 'apiKeysWebhooks'))) return;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid webhook endpoint.') });
        return;
      }
      const sec = generatePrefixedToken('whsec_');
      // Rotation grace: the previous secret stays honoured for
      // WEBHOOK_SECRET_ROTATION_GRACE_MS so receivers still verifying the old
      // secret keep working while their configuration is in flight.
      const [ep] = await db
        .select({ signingSecret: s.webhookEndpoints.signingSecret })
        .from(s.webhookEndpoints)
        .where(and(eq(s.webhookEndpoints.id, parsedParams.data.id), eq(s.webhookEndpoints.organizationId, req.actor!.organizationId)))
        .limit(1);
      const [updated] = await db
        .update(s.webhookEndpoints)
        .set({ signingSecret: encryptWebhookSecret(sec.raw), secretPrefix: sec.prefix })
        .where(and(eq(s.webhookEndpoints.id, parsedParams.data.id), eq(s.webhookEndpoints.organizationId, req.actor!.organizationId)))
        .returning({ id: s.webhookEndpoints.id, secretPrefix: s.webhookEndpoints.secretPrefix });
      if (!updated) {
        res.status(404).json({ error: 'Webhook endpoint not found.' });
        return;
      }
      if (ep) {
        await db.execute(sql`UPDATE webhook_endpoints SET previous_signing_secret = ${ep.signingSecret}, secret_rotated_at = now() WHERE id = ${parsedParams.data.id}`);
      }
      res.json({ endpoint: updated, signingSecret: sec.raw, graceMs: secretRotationGraceMs() });
    } catch {
      res.status(500).json({ error: 'Unable to rotate signing secret.' });
    }
  });

  router.post('/org/webhooks/:id/test', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'apiKeysWebhooks'))) return;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid webhook endpoint.') });
        return;
      }
      const [epRow] = await db
        .select({
          id: s.webhookEndpoints.id,
          organizationId: s.webhookEndpoints.organizationId,
          url: s.webhookEndpoints.url,
          events: s.webhookEndpoints.events,
          active: s.webhookEndpoints.active,
          signingSecret: s.webhookEndpoints.signingSecret,
          isDemo: s.webhookEndpoints.isDemo,
          previousSigningSecret: sql<string | null>`previous_signing_secret`,
          secretRotatedAt: sql<Date | null>`secret_rotated_at`,
        })
        .from(s.webhookEndpoints)
        .where(and(eq(s.webhookEndpoints.id, parsedParams.data.id), eq(s.webhookEndpoints.organizationId, actor.organizationId)));
      if (!epRow) {
        res.status(404).json({ error: 'Webhook endpoint not found.' });
        return;
      }
      const ep: WebhookEndpointLike = epRow;
      const payload = JSON.stringify({
        event: 'webhook.test',
        timestamp: new Date().toISOString(),
        organizationId: actor.organizationId,
        data: { message: 'Signed test ping from Tessera.' },
      });
      const secret = signingSecretFor(ep);
      if (!secret) {
        res.status(503).json({ configured: false, error: 'Unable to decrypt the webhook signing secret.' });
        return;
      }
      const timestamp = Date.now();
      const nonce = crypto.randomBytes(12).toString('hex');
      const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');

      const check = validateExternalUrl(ep.url);
      if (!check.ok) {
        res.status(400).json({ error: friendlyReason(check.reason) });
        return;
      }
      const safeCheck = await assertSafeOutboundUrl(ep.url);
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
        const resp = await safeOutboundFetch(ep.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Tessera-Signature': `sha256=${sig}`,
            'X-Tessera-Timestamp': String(timestamp),
            'X-Tessera-Nonce': nonce,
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
          isDemo: Boolean(actor.isSandbox),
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
      // DSAR-safe export: no silent cap. limit/offset paginate newest-first;
      // absent limit exports the full ledger, and total+truncated always tell the
      // requester whether the page is complete.
      const auditExportQuerySchema = z.object({
        limit: z.preprocess((v) => (v === undefined || v === '' ? null : Number(v)), z.number().nullable()).refine(
          (n) => n === null || (Number.isFinite(n) && n >= 0),
          { message: 'limit and offset must be non-negative integers.' },
        ),
        offset: z.preprocess((v) => (v === undefined || v === '' ? 0 : Number(v)), z.number()).refine((n) => Number.isFinite(n) && n >= 0, {
          message: 'limit and offset must be non-negative integers.',
        }),
        days: z.preprocess((v) => {
          if (v === undefined || v === '') return null;
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        }, z.number().nullable()),
        format: z.preprocess((v) => String(v ?? 'csv'), z.string()),
      });
      const parsedAuditQuery = auditExportQuerySchema.safeParse(req.query);
      if (!parsedAuditQuery.success) {
        res.status(400).json({ error: firstFieldMessage(parsedAuditQuery.error, 'limit and offset must be non-negative integers.') });
        return;
      }
      const rawLimit = parsedAuditQuery.data.limit;
      const rawOffset = parsedAuditQuery.data.offset;
      const limit = rawLimit === null ? null : Math.floor(rawLimit);
      const offset = Math.floor(rawOffset);
      const orgId = req.actor!.organizationId;
      // Governance retention: export only rows inside the org's bought retention
      // window (plan pricing row 90/365/730 days, Enterprise custom). An explicit
      // days param narrows further but never widens past the window.
      const [orgRow] = await db.select({ retentionDays: s.organizations.retentionDays }).from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1);
      const orgWindowDays = Math.max(30, orgRow?.retentionDays ?? 365);
      const rawDays = parsedAuditQuery.data.days;
      const daysNum = rawDays === null ? null : Number.isFinite(rawDays) && rawDays > 0 ? Math.floor(rawDays) : null;
      const windowDays = daysNum === null ? orgWindowDays : Math.min(daysNum, orgWindowDays);
      const cutoff = new Date(Date.now() - windowDays * 86_400_000);
      const baseQuery = db
        .select()
        .from(s.auditEvents)
        .where(and(eq(s.auditEvents.organizationId, orgId), gte(s.auditEvents.createdAt, cutoff)))
        .orderBy(desc(s.auditEvents.createdAt));
      const rows = limit === null ? await baseQuery : await baseQuery.limit(limit).offset(offset);
      const [{ total }] = await db
        .select({ total: sql<number>`count(*)` })
        .from(s.auditEvents)
        .where(and(eq(s.auditEvents.organizationId, orgId), gte(s.auditEvents.createdAt, cutoff)));
      const totalCount = Number(total ?? 0);
      const truncated = limit !== null && offset + rows.length < totalCount;
      const format = String(parsedAuditQuery.data.format || 'csv').toLowerCase();
      res.setHeader('X-Tessera-Export-Total', String(totalCount));
      res.setHeader('X-Tessera-Export-Truncated', truncated ? 'true' : 'false');
      res.setHeader('X-Tessera-Export-Offset', String(offset));
      res.setHeader('X-Tessera-Export-Limit', limit === null ? 'full' : String(limit));
      res.setHeader('X-Tessera-Export-Window-Days', String(windowDays));
      if (format === 'json') {
        res.setHeader('Content-Disposition', 'attachment; filename="tessera-audit-ledger.json"');
        res.json({ exportedAt: new Date().toISOString(), count: rows.length, total: totalCount, offset, limit, truncated, windowDays, events: rows });
        return;
      }
      const csv = serializeCsvSafe(
        ['Timestamp', 'Actor', 'Action', 'Resource', 'Outcome', 'Summary', 'Correlation ID', 'Event Hash'],
        rows.map((r) => [r.createdAt.toISOString(), r.actorLabel, r.action, `${r.resourceType}:${r.resourceId}`, r.outcome, r.summary, r.correlationId, r.eventHash]),
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="tessera-audit-ledger.csv"');
      res.send(`${csv}\r\n# export metadata: total=${totalCount} offset=${offset} limit=${limit === null ? 'full' : limit} truncated=${truncated ? 'true' : 'false'} windowDays=${windowDays}`);
    } catch {
      res.status(500).json({ error: 'Unable to export audit log.' });
    }
  });

  // --- OAUTH READINESS & CSV/VCARD IMPORTS & EXPORTS ---
  router.get('/integrations/readiness', async (req: AuthedRequest, res) => {
    try {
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
    } catch {
      res.status(500).json({ error: 'Unable to read integration readiness.' });
    }
  });

  router.get('/integrations/:providerKey/oauth-url', async (req: AuthedRequest, res) => {
    const paramsSchema = z.object({ providerKey: idParam });
    const parsedParams = paramsSchema.safeParse(req.params);
    if (!parsedParams.success) {
      res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid OAuth provider.') });
      return;
    }
    const key = parsedParams.data.providerKey;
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
        message: 'Configure the provider client ID and client secret in server environment secrets to launch live OAuth.',
      });
      return;
    }
    // State is HMAC-signed and binds the org + issuing session so the callback can
    // refuse unsigned or replayed states before any provider exchange or write.
    const actorForState = req.actor;
    if (!actorForState || !actorForState.organizationId) {
      res.status(400).json({ error: 'A workspace is required to connect integrations.' });
      return;
    }
    const state = buildOauthState(actorForState.organizationId, actorForState.userId);
    const url = new URL(def.authUrl);
    url.searchParams.set('client_id', (process.env[def.clientIdEnv] || '').trim());
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', def.scopes.join(' '));
    url.searchParams.set('state', state);
    res.json({ configured: true, authorizationUrl: url.toString(), redirectUri });
  });

  router.patch('/integrations/scopes/:scopeId', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsSchema = z.object({ scopeId: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid integration scope.') });
        return;
      }
      const scopeId = parsedParams.data.scopeId;
      const scopeGrantSchema = z.object({ granted: z.boolean().optional().nullable() });
      const parsedGrant = scopeGrantSchema.safeParse(req.body);
      if (!parsedGrant.success) {
        res.status(400).json({ error: firstFieldMessage(parsedGrant.error, 'Invalid integration scope.') });
        return;
      }
      const granted = parsedGrant.data.granted ?? false;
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide valid contact data and processing authority attestation.') });
        return;
      }
      if (!(await featureGate(res, actor.organizationId, 'csvVcardImport'))) return;
      const { rows, skipped } =
        parsed.data.format === 'vcard'
          ? { rows: parseVCardContacts(parsed.data.content), skipped: 0 }
          : parseCsvContacts(parsed.data.content);

      const existingPeople = await db
        .select({ id: s.people.id, email: s.people.email, fullName: s.people.fullName })
        .from(s.people)
        .where(eq(s.people.organizationId, actor.organizationId));
      const existingEmails = new Set(existingPeople.map((p) => (p.email || '').toLowerCase()).filter(Boolean));

      // Suppression (CR-010 remainder): honoured blocks and suppression rules
      // are filtered out before dedupe/persist, in dry-run too, so a blocked
      // contact can never re-enter the workspace through bulk import.
      const suppressedEmails = new Set<string>();
      const suppressedCompanies = new Set<string>();
      const [blockRows, ruleRows] = await Promise.all([
        db.select({ targetType: s.blocks.targetType, targetValue: s.blocks.targetValue })
          .from(s.blocks)
          .where(eq(s.blocks.organizationId, actor.organizationId)),
        db.select({ subjectKey: s.suppressionRules.subjectKey, counterpartyKey: s.suppressionRules.counterpartyKey, ruleReason: s.suppressionRules.ruleReason, expiresAt: s.suppressionRules.expiresAt })
          .from(s.suppressionRules)
          .where(and(eq(s.suppressionRules.organizationId, actor.organizationId), eq(s.suppressionRules.active, true))),
      ]);
      for (const block of blockRows) {
        const value = (block.targetValue || '').trim().toLowerCase();
        if (!value) continue;
        if (block.targetType === 'email') suppressedEmails.add(value);
        if (block.targetType === 'company') suppressedCompanies.add(value);
      }
      const suppressionNow = new Date();
      const suppressedPersonIds = new Set(
        ruleRows
          .filter((rule) => (rule.subjectKey === actor.userId || rule.ruleReason === 'org_policy'))
          .filter((rule) => !rule.expiresAt || rule.expiresAt > suppressionNow)
          .map((rule) => rule.counterpartyKey),
      );
      for (const person of existingPeople) {
        if (person.email && suppressedPersonIds.has(person.id)) suppressedEmails.add(person.email.toLowerCase());
      }
      const isSuppressed = (r: (typeof rows)[number]) =>
        (r.email ? suppressedEmails.has(r.email.toLowerCase()) : false)
        || (r.company ? suppressedCompanies.has(r.company.trim().toLowerCase()) : false);
      const suppressed = rows.filter(isSuppressed).length;

      const toImport = rows.filter((r) => !isSuppressed(r) && (!r.email || !existingEmails.has(r.email.toLowerCase())));
      const duplicates = rows.length - toImport.length - suppressed;

      if (parsed.data.dryRun) {
        res.json({
          dryRun: true,
          totalParsed: rows.length,
          readyToImport: toImport.length,
          duplicates,
          suppressed,
          skipped,
          preview: toImport.slice(0, 15),
        });
        return;
      }

      // D4: the auth-time session re-check can be minutes stale on this long
      // handler; re-verify the presenting session cheaply before any write.
      if (!(await sessionStillValid(req))) {
        res.status(401).json({ error: 'Your session is no longer valid; sign in again.' });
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
        summary: `Imported ${imported} contact(s) via ${parsed.data.format.toUpperCase()} (skipped ${duplicates} duplicate(s), suppressed ${suppressed}, scope=${parsed.data.visibilityScope}, authority_attestation=${parsed.data.authorityAttestation.version}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      res.status(201).json({ dryRun: false, imported, duplicates, suppressed, skipped });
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
        (p) =>
          ((p.visibilityScope !== 'private_agent' && p.visibilityScope !== 'never_match') || p.ownerUserId === actor.userId) &&
          (p.visibilityScope !== 'confidential_enterprise' || confidentialEnterpriseAuthorized(actor)),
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
