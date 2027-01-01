import crypto from 'node:crypto';
import type { NextFunction, Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import * as s from '../../db/schema.ts';
import { db, platformQuery } from '../../db/index.ts';
import { requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { firstFieldMessage } from '../zodFriendly.ts';
import { sendOpsNotificationEmail, supportOpsEmail } from '../services/email.ts';
import {
  effectiveSupportGrantStatus,
  findSupportGrantOutcome,
  normalizeSupportAccessScope,
  resolveSupportAccessDuration,
  type SupportAccessDenialCode,
  type SupportAccessScopeMode,
} from '../services/supportAccess.ts';

/**
 * SG-05 productized support-access workflow (privileged access product):
 *   POST /platform/support-access/requests               platform_admin  request a time-boxed grant
 *   POST /platform/support-access/requests/:id/approve   platform_admin  approve (never requester unless emergency)
 *   POST /platform/support-access/requests/:id/deny      platform_admin  deny
 *   POST /platform/support-access/grants/:id/revoke      platform_admin  revoke active grant
 *   POST /platform/support-access/grants/:id/post-review platform_admin  post-hoc review of emergency use
 *   GET  /platform/support-access/grants                 platform_admin  list grants (effective status)
 *   GET  /platform/support-access/review                 platform_admin  quarterly review export
 *   GET  /platform/support-access/orgs/:organizationId/context   grant-gated cross-tenant read
 *   POST /platform/support-access/orgs/:organizationId/notes     grant-gated cross-tenant write
 *   GET  /org/support-access                             org_admin       customer visibility
 *   POST /org/support-access/:id/decision                org_admin       optional customer approve/deny
 */

const createRequestSchema = z.object({
  organizationId: z.string().trim().min(1).max(120),
  purpose: z.string().trim().min(3).max(500),
  scope: z.unknown(),
  ticketRef: z.string().trim().min(1).max(200),
  customerConsentRef: z.string().trim().max(200).optional(),
  durationHours: z.number().int().optional(),
  emergency: z.boolean().optional(),
  incidentRef: z.string().trim().max(200).optional(),
});

const noteSchema = z.object({
  note: z.string().trim().min(1).max(500),
});

const decisionSchema = z.object({
  decision: z.enum(['approved', 'denied']),
});

/**
 * Programmatic grant enforcement for platform routes where the target organization
 * is known only after loading the resource (support/contact/compliance rows).
 * Returns true when access is allowed; sends a 401/403/500 response and returns
 * false otherwise. Same-org access passes; sandbox cross-org is denied; real
 * cross-tenant access requires an active, unexpired grant covering `mode`.
 */
export async function enforceSupportGrant(
  req: AuthedRequest,
  res: Response,
  expected: { organizationId: string; mode: SupportAccessScopeMode; resourceType?: string; resourceId?: string },
): Promise<boolean> {
  const actor = req.actor;
  if (!actor) {
    res.status(401).json({ error: 'Authentication required.' });
    return false;
  }
  const organizationId = expected.organizationId.trim();
  if (!organizationId) {
    // Ownerless records have no tenant boundary to bind a grant to; standing
    // platform_admin auth (enforced by the route) is the control.
    return true;
  }
  if (actor.organizationId === organizationId) {
    // Same-organization access is covered by the route's standing role guard;
    // sandbox actors are additionally constrained by the route's own demo/org filters.
    return true;
  }
  if (actor.isSandbox) {
    res.status(403).json({ error: 'Sandbox preview cannot access other organizations.', code: 'GRANT_REQUIRED' });
    return false;
  }
  const outcome = await platformQuery(async () => {
    const [requester] = await db
      .select({ platformRole: s.users.platformRole, status: s.users.status })
      .from(s.users)
      .where(eq(s.users.id, actor.userId))
      .limit(1);
    // Role removal/deactivation invalidates every grant the requester holds.
    if (!requester || requester.platformRole !== 'platform_admin' || requester.status !== 'active') {
      return { ok: false as const, code: 'GRANT_REVOKED' as const, message: 'Requester is not an active platform administrator; grants are invalid.' };
    }
    const found = await findSupportGrantOutcome({ organizationId, requesterUserId: actor.userId, mode: expected.mode });
    if (!found.ok) return found;
    await appendAuditEvent({
      organizationId,
      actorUserId: actor.userId,
      actorLabel: actor.displayName,
      action: expected.mode === 'write' ? 'platform.support_access_org_write' : 'platform.support_access_org_read',
      resourceType: 'support_access_grant',
      resourceId: found.grant.id,
      summary: `Support access (${expected.mode}) used on ${expected.resourceType ?? 'organization'} ${expected.resourceId ?? organizationId} under grant ${found.grant.id} (ticket ${found.grant.ticketRef}).`,
      correlationId: req.correlationId,
    });
    (res.locals as Record<string, unknown>)['supportAccessGrantId'] = found.grant.id;
    return { ok: true as const };
  });
  if (!outcome.ok) {
    res.status(403).json({ error: outcome.message, code: outcome.code });
    return false;
  }
  return true;
}

/**
 * Middleware for platform routes that act on a specific organization's data.
 * Same-organization access passes untouched. Cross-tenant access requires an active,
 * unexpired grant for the target organization whose scope covers the requested mode;
 * every allowed access is audit-logged against the grant. Expiry is enforced here and
 * at the database (status/expires_at constraints + CHECK).
 */
export function requireSupportGrant(mode: SupportAccessScopeMode) {
  return async (req: AuthedRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const organizationId = String((req.params as Record<string, string | undefined>)['organizationId'] ?? '').trim();
      if (!organizationId) {
        res.status(400).json({ error: 'Target organization is required.' });
        return;
      }
      const allowed = await enforceSupportGrant(req, res, { organizationId, mode });
      if (allowed) next();
    } catch (err) {
      console.error('Support access grant check failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to verify support access grant.' });
    }
  };
}

export function createSupportAccessRouter() {
  const router = createSafeRouter();

  // ── Platform: request lifecycle ────────────────────────────────────────────
  router.post('/platform/support-access/requests', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    if (req.actor?.isSandbox) { res.status(403).json({ error: 'Sandbox preview cannot administer support access.', code: 'SANDBOX_READ_ONLY' }); return; }
    const parsed = createRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid support access request.') });
      return;
    }
    const data = parsed.data;
    const emergency = data.emergency === true;
    if (emergency && (!data.incidentRef || !data.incidentRef.trim())) {
      res.status(400).json({ error: 'Break-glass requests require an incident reference.', code: 'INCIDENT_REF_REQUIRED' });
      return;
    }
    if (!emergency && data.incidentRef) {
      res.status(400).json({ error: 'An incident reference is only valid for break-glass requests.' });
      return;
    }
    const scopeResult = normalizeSupportAccessScope(data.scope);
    if (!scopeResult.ok) {
      res.status(400).json({ error: scopeResult.error });
      return;
    }
    const duration = resolveSupportAccessDuration(data.durationHours, emergency);
    if (!duration.ok) {
      res.status(400).json({ error: duration.error });
      return;
    }
    const actor = req.actor!;
    return await platformQuery(async () => {
      try {
        const [org] = await db.select({ id: s.organizations.id }).from(s.organizations).where(eq(s.organizations.id, data.organizationId)).limit(1);
        if (!org) {
          res.status(404).json({ error: 'Organization not found.' });
          return;
        }
        // Break-glass discipline: an unreviewed prior emergency grant blocks a new emergency request.
        if (emergency) {
          const priorEmergencies = await db
            .select({ id: s.supportAccessGrants.id, postReviewedAt: s.supportAccessGrants.postReviewedAt })
            .from(s.supportAccessGrants)
            .where(and(eq(s.supportAccessGrants.requesterUserId, actor.userId), eq(s.supportAccessGrants.emergency, true)));
          if (priorEmergencies.some((row) => row.postReviewedAt === null)) {
            res.status(409).json({ error: 'A previous break-glass grant awaits mandatory post-hoc review.', code: 'EMERGENCY_REVIEW_PENDING' });
            return;
          }
        }
        const now = new Date();
        const id = `sag_${crypto.randomBytes(8).toString('hex')}`;
        const [grant] = await db
          .insert(s.supportAccessGrants)
          .values({
            id,
            organizationId: data.organizationId,
            requesterUserId: actor.userId,
            purpose: data.purpose,
            scope: scopeResult.scope,
            ticketRef: data.ticketRef,
            customerConsentRef: data.customerConsentRef ?? null,
            requestedAt: now,
            durationHours: duration.hours,
            emergency,
            incidentRef: emergency ? data.incidentRef!.trim() : null,
            status: 'pending',
          })
          .returning();
        await appendAuditEvent({
          organizationId: data.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'platform.support_access_requested',
          resourceType: 'support_access_grant',
          resourceId: id,
          summary: `Requested ${scopeResult.scope.mode} support access for ${duration.hours}h (ticket ${data.ticketRef}${emergency ? `, emergency incident ${data.incidentRef!.trim()}` : ''}).`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ grant, status: effectiveSupportGrantStatus(grant, now) });
      } catch (err) {
        console.error('POST /platform/support-access/requests failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to create support access request.' });
      }
    });
  });

  router.post('/platform/support-access/requests/:id/approve', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    if (req.actor?.isSandbox) { res.status(403).json({ error: 'Sandbox preview cannot administer support access.', code: 'SANDBOX_READ_ONLY' }); return; }
    const actor = req.actor!;
    return await platformQuery(async () => {
      try {
        const id = String(req.params['id'] ?? '');
        const [row] = await db.select().from(s.supportAccessGrants).where(eq(s.supportAccessGrants.id, id)).limit(1);
        if (!row) { res.status(404).json({ error: 'Support access request not found.' }); return; }
        if (row.status !== 'pending') { res.status(409).json({ error: 'Support access request is not pending.', code: 'INVALID_STATUS' }); return; }
        if (row.requesterUserId === actor.userId && !row.emergency) {
          res.status(403).json({ error: 'Approver must differ from requester (two-person control).', code: 'SELF_APPROVAL_DENIED' });
          return;
        }
        const now = new Date();
        const expiresAt = new Date(now.getTime() + row.durationHours * 3_600_000);
        const [updated] = await db
          .update(s.supportAccessGrants)
          .set({ status: 'active', approvedByUserId: actor.userId, approvedAt: now, expiresAt })
          .where(and(eq(s.supportAccessGrants.id, row.id), eq(s.supportAccessGrants.status, 'pending')))
          .returning();
        if (!updated) { res.status(409).json({ error: 'Support access request was already resolved.', code: 'INVALID_STATUS' }); return; }
        await appendAuditEvent({
          organizationId: row.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'platform.support_access_approved',
          resourceType: 'support_access_grant',
          resourceId: row.id,
          summary: `Approved ${(row.scope as { mode?: string } | null)?.mode ?? 'read'} support access for ${row.durationHours}h until ${expiresAt.toISOString()} (ticket ${row.ticketRef}${row.emergency ? `, emergency incident ${row.incidentRef}` : ''}).`,
          correlationId: req.correlationId,
        });
        if (row.emergency) {
          // Founder alert for every break-glass activation (fire-and-forget; audited above).
          void sendOpsNotificationEmail(supportOpsEmail(), 'Break-glass support access activated', row.id, [
            ['Organization', row.organizationId],
            ['Requester', row.requesterUserId],
            ['Approver', actor.userId],
            ['Incident', row.incidentRef],
            ['Expires', expiresAt.toISOString()],
          ], `Emergency support access granted: ${row.purpose}`).catch(() => undefined);
        }
        res.json({ grant: updated, status: effectiveSupportGrantStatus(updated, now) });
      } catch (err) {
        console.error('POST /platform/support-access/requests/:id/approve failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to approve support access request.' });
      }
    });
  });

  router.post('/platform/support-access/requests/:id/deny', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    if (req.actor?.isSandbox) { res.status(403).json({ error: 'Sandbox preview cannot administer support access.', code: 'SANDBOX_READ_ONLY' }); return; }
    const actor = req.actor!;
    return await platformQuery(async () => {
      try {
        const id = String(req.params['id'] ?? '');
        const [row] = await db.select().from(s.supportAccessGrants).where(eq(s.supportAccessGrants.id, id)).limit(1);
        if (!row) { res.status(404).json({ error: 'Support access request not found.' }); return; }
        if (row.status !== 'pending') { res.status(409).json({ error: 'Support access request is not pending.', code: 'INVALID_STATUS' }); return; }
        const [updated] = await db
          .update(s.supportAccessGrants)
          .set({ status: 'denied' })
          .where(and(eq(s.supportAccessGrants.id, row.id), eq(s.supportAccessGrants.status, 'pending')))
          .returning();
        if (!updated) { res.status(409).json({ error: 'Support access request was already resolved.', code: 'INVALID_STATUS' }); return; }
        await appendAuditEvent({
          organizationId: row.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'platform.support_access_denied',
          resourceType: 'support_access_grant',
          resourceId: row.id,
          summary: `Denied support access request (ticket ${row.ticketRef}).`,
          correlationId: req.correlationId,
        });
        res.json({ grant: updated, status: effectiveSupportGrantStatus(updated) });
      } catch (err) {
        console.error('POST /platform/support-access/requests/:id/deny failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to deny support access request.' });
      }
    });
  });

  router.post('/platform/support-access/grants/:id/revoke', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    if (req.actor?.isSandbox) { res.status(403).json({ error: 'Sandbox preview cannot administer support access.', code: 'SANDBOX_READ_ONLY' }); return; }
    const actor = req.actor!;
    return await platformQuery(async () => {
      try {
        const id = String(req.params['id'] ?? '');
        const [row] = await db.select().from(s.supportAccessGrants).where(eq(s.supportAccessGrants.id, id)).limit(1);
        if (!row) { res.status(404).json({ error: 'Support access grant not found.' }); return; }
        if (row.status === 'revoked') { res.json({ grant: row, status: 'revoked' }); return; }
        if (row.status !== 'active' && row.status !== 'pending') {
          res.status(409).json({ error: 'Only active or pending grants can be revoked.', code: 'INVALID_STATUS' });
          return;
        }
        const now = new Date();
        const [updated] = await db
          .update(s.supportAccessGrants)
          .set({ status: 'revoked', revokedByUserId: actor.userId, revokedAt: now })
          .where(and(eq(s.supportAccessGrants.id, row.id), eq(s.supportAccessGrants.status, row.status)))
          .returning();
        if (!updated) { res.status(409).json({ error: 'Support access grant was already resolved.', code: 'INVALID_STATUS' }); return; }
        await appendAuditEvent({
          organizationId: row.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'platform.support_access_revoked',
          resourceType: 'support_access_grant',
          resourceId: row.id,
          summary: `Revoked support access grant (ticket ${row.ticketRef}).`,
          correlationId: req.correlationId,
        });
        res.json({ grant: updated, status: 'revoked' });
      } catch (err) {
        console.error('POST /platform/support-access/grants/:id/revoke failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to revoke support access grant.' });
      }
    });
  });

  router.post('/platform/support-access/grants/:id/post-review', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    if (req.actor?.isSandbox) { res.status(403).json({ error: 'Sandbox preview cannot administer support access.', code: 'SANDBOX_READ_ONLY' }); return; }
    const actor = req.actor!;
    return await platformQuery(async () => {
      try {
        const id = String(req.params['id'] ?? '');
        const [row] = await db.select().from(s.supportAccessGrants).where(eq(s.supportAccessGrants.id, id)).limit(1);
        if (!row) { res.status(404).json({ error: 'Support access grant not found.' }); return; }
        if (!row.emergency) { res.status(400).json({ error: 'Post-hoc review applies only to break-glass grants.', code: 'NOT_EMERGENCY_GRANT' }); return; }
        if (row.postReviewedAt) { res.json({ grant: row, status: effectiveSupportGrantStatus(row) }); return; }
        const now = new Date();
        const [updated] = await db
          .update(s.supportAccessGrants)
          .set({ postReviewedByUserId: actor.userId, postReviewedAt: now })
          .where(eq(s.supportAccessGrants.id, row.id))
          .returning();
        await appendAuditEvent({
          organizationId: row.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'platform.support_access_post_reviewed',
          resourceType: 'support_access_grant',
          resourceId: row.id,
          summary: `Completed mandatory post-hoc review of break-glass grant (incident ${row.incidentRef}).`,
          correlationId: req.correlationId,
        });
        res.json({ grant: updated, status: effectiveSupportGrantStatus(updated, now) });
      } catch (err) {
        console.error('POST /platform/support-access/grants/:id/post-review failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to record post-hoc review.' });
      }
    });
  });

  // ── Platform: listing + quarterly review export ────────────────────────────
  router.get('/platform/support-access/grants', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    if (req.actor?.isSandbox) { res.status(403).json({ error: 'Sandbox preview cannot administer support access.', code: 'SANDBOX_READ_ONLY' }); return; }
    return await platformQuery(async () => {
      try {
        const now = new Date();
        const rows = await db.select().from(s.supportAccessGrants).orderBy(desc(s.supportAccessGrants.createdAt));
        res.json({ generatedAt: now.toISOString(), grants: rows.map((g) => ({ ...g, effectiveStatus: effectiveSupportGrantStatus(g, now) })) });
      } catch {
        res.status(500).json({ error: 'Unable to list support access grants.' });
      }
    });
  });

  router.get('/platform/support-access/review', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    if (req.actor?.isSandbox) { res.status(403).json({ error: 'Sandbox preview cannot administer support access.', code: 'SANDBOX_READ_ONLY' }); return; }
    const actor = req.actor!;
    return await platformQuery(async () => {
      try {
        const now = new Date();
        const [adminRows, grantRows] = await Promise.all([
          db
            .select({ id: s.users.id, email: s.users.email, displayName: s.users.displayName, platformRole: s.users.platformRole, status: s.users.status })
            .from(s.users)
            .where(eq(s.users.platformRole, 'platform_admin')),
          db.select().from(s.supportAccessGrants).orderBy(desc(s.supportAccessGrants.createdAt)),
        ]);
        const grants = grantRows.map((g) => ({ ...g, effectiveStatus: effectiveSupportGrantStatus(g, now) }));
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'platform.support_access_review_exported',
          resourceType: 'support_access_review',
          resourceId: `review_${now.toISOString().slice(0, 10)}`,
          summary: `Exported quarterly support access review (${grants.length} grants, ${adminRows.length} platform admins).`,
          correlationId: req.correlationId,
        });
        res.json({
          generatedAt: now.toISOString(),
          platformAdmins: adminRows.map((u) => ({ id: u.id, email: u.email, displayName: u.displayName, status: u.status })),
          grants,
          breakGlassUses: grants.filter((g) => g.emergency),
          expiredButUnrevoked: grants.filter((g) => g.status === 'active' && g.expiresAt && g.expiresAt.getTime() <= now.getTime()),
          unreviewedEmergencies: grants.filter((g) => g.emergency && g.postReviewedAt === null),
        });
      } catch {
        res.status(500).json({ error: 'Unable to build support access review.' });
      }
    });
  });

  // ── Platform: grant-gated cross-tenant org data access ─────────────────────
  router.get('/platform/support-access/orgs/:organizationId/context', requireRole('platform_admin'), requireSupportGrant('read'), async (req: AuthedRequest, res) => {
    return await platformQuery(async () => {
      try {
        const organizationId = String(req.params['organizationId'] ?? '');
        const [org] = await db
          .select({ id: s.organizations.id, name: s.organizations.name, planTier: s.organizations.planTier, status: s.organizations.status, isDemo: s.organizations.isDemo })
          .from(s.organizations)
          .where(eq(s.organizations.id, organizationId))
          .limit(1);
        if (!org) { res.status(404).json({ error: 'Organization not found.' }); return; }
        res.json({ organization: org, accessedUnderGrant: res.locals['supportAccessGrantId'] ?? null });
      } catch {
        res.status(500).json({ error: 'Unable to load organization context.' });
      }
    });
  });

  router.post('/platform/support-access/orgs/:organizationId/notes', requireRole('platform_admin'), requireSupportGrant('write'), async (req: AuthedRequest, res) => {
    const parsed = noteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid note.') });
      return;
    }
    return await platformQuery(async () => {
      try {
        const organizationId = String(req.params['organizationId'] ?? '');
        const grantId = String((res.locals as Record<string, unknown>)['supportAccessGrantId'] ?? '');
        await appendAuditEvent({
          organizationId,
          actorUserId: req.actor!.userId,
          actorLabel: req.actor!.displayName,
          action: 'platform.support_access_org_note',
          resourceType: 'organization',
          resourceId: organizationId,
          summary: `Support note recorded under grant ${grantId}: ${parsed.data.note}`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ ok: true, organizationId, note: parsed.data.note, grantId });
      } catch {
        res.status(500).json({ error: 'Unable to record support note.' });
      }
    });
  });

  // ── Customer visibility: org admins see active/past support access ─────────
  router.get('/org/support-access', requireRole('org_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const now = new Date();
      const rows = await db
        .select()
        .from(s.supportAccessGrants)
        .where(eq(s.supportAccessGrants.organizationId, actor.organizationId))
        .orderBy(desc(s.supportAccessGrants.createdAt));
      res.json({
        generatedAt: now.toISOString(),
        grants: rows.map((g) => ({
          id: g.id,
          requesterUserId: g.requesterUserId,
          purpose: g.purpose,
          scope: g.scope,
          ticketRef: g.ticketRef,
          emergency: g.emergency,
          requestedAt: g.requestedAt,
          approvedAt: g.approvedAt,
          expiresAt: g.expiresAt,
          revokedAt: g.revokedAt,
          status: effectiveSupportGrantStatus(g, now),
          customerDecision: g.customerDecision,
        })),
      });
    } catch {
      res.status(500).json({ error: 'Unable to load support access history.' });
    }
  });

  router.post('/org/support-access/:id/decision', requireRole('org_admin'), async (req: AuthedRequest, res) => {
    const parsed = decisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstFieldMessage(parsed.error, 'Decision must be approved or denied.') });
      return;
    }
    try {
      const actor = req.actor!;
      const id = String(req.params['id'] ?? '');
      const [row] = await db
        .select()
        .from(s.supportAccessGrants)
        .where(and(eq(s.supportAccessGrants.id, id), eq(s.supportAccessGrants.organizationId, actor.organizationId)))
        .limit(1);
      if (!row) { res.status(404).json({ error: 'Support access grant not found.' }); return; }
      if (row.status !== 'pending' && row.status !== 'active') {
        res.status(409).json({ error: 'Support access grant is no longer active.', code: 'INVALID_STATUS' });
        return;
      }
      const now = new Date();
      const [updated] = await db
        .update(s.supportAccessGrants)
        .set({ customerDecision: parsed.data.decision, customerDecidedByUserId: actor.userId, customerDecidedAt: now })
        .where(eq(s.supportAccessGrants.id, row.id))
        .returning();
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'org.support_access_customer_decision',
        resourceType: 'support_access_grant',
        resourceId: row.id,
        summary: `Customer organization ${parsed.data.decision} support access grant (ticket ${row.ticketRef}).`,
        correlationId: req.correlationId,
      });
      res.json({ grant: updated, status: effectiveSupportGrantStatus(updated, now) });
    } catch {
      res.status(500).json({ error: 'Unable to record support access decision.' });
    }
  });

  return router;
}
