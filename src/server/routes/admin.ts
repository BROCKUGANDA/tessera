import crypto from 'node:crypto';
import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, asc, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { db, platformQuery, pool } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { enforceSupportGrant } from './supportAccess.ts';
import { parsePageQuery } from '../pagination.ts';
import { requestCounters } from '../middleware/metrics.ts';
import { appendAuditEvent, verifyOrgAuditChain } from '../services/audit.ts';
import { isAiConfigured } from '../services/ai.ts';
import {
  BILLING_PLANS,
  CONTACT_REQUEST_STATUSES,
  COMPLIANCE_REQUEST_STATUSES,
  isOpenContactStatus,
  isOpenComplianceStatus,
  type PlanKey,
} from '../../domain/billingAndTools.ts';
import { clampRetentionDays, planRetentionCapDays } from '../../domain/entitlements.ts';
import { AI_MODEL_PRICES, DEFAULT_AI_MODEL } from '../../domain/aiPricing.ts';
import { SUPPORT_CATEGORIES, supportSla } from '../../domain/supportSla.ts';
import { fireAndForget, sendOpsNotificationEmail, sendSupportCaseEmail, supportOpsEmail } from '../services/email.ts';
import { loadEntitlement, listUsage, seatUsage as seatUsageService, syncUsageLimits } from '../services/entitlements.ts';
import { scheduledDeletionAt } from '../services/lifecycle.ts';
import {
  decryptComplianceRequestRow,
  decryptContactRequestRow,
  decryptSupportCaseRow,
  encryptPiiField,
} from '../services/piiFieldEncryption.ts';
import {
  customDomainSchema,
  optionalHttpsUrlSchema,
  supportedCurrencySchema,
} from './commercialAdmin.ts';

const idParamSchema = z.object({
  id: z.string().min(1).max(256).refine((v) => !/[\x00-\x1f\x7f]/.test(v), { message: 'Identifier contains invalid characters.' }),
});

export function createAdminRouter(): Router {
  const router = createSafeRouter();

  // ============================================================================
  // ENTERPRISE ADMINISTRATION (/api/v1/org/*)
  // ============================================================================
  router.get('/org/overview', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const page = parsePageQuery(req.query, { defaultLimit: 100, maxLimit: 500 });
      if (!page.ok) {
        res.status(400).json({ error: page.error });
        return;
      }
      const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      const memberRows = await db
        .select()
        .from(s.organizationMembers)
        .where(eq(s.organizationMembers.organizationId, actor.organizationId))
        .orderBy(asc(s.organizationMembers.joinedAt), asc(s.organizationMembers.id))
        .limit(page.limit)
        .offset(page.offset);
      const memberUserIds = memberRows.map((m) => m.userId);
      const [teamRows, userRows, subRows, usage, invoiceRows, caseRows, secRows] =
        await Promise.all([
          db.select().from(s.teams).where(eq(s.teams.organizationId, actor.organizationId)),
          memberUserIds.length > 0
            ? db
                .select({ id: s.users.id, email: s.users.email, displayName: s.users.displayName })
                .from(s.users)
                .where(inArray(s.users.id, memberUserIds))
            : Promise.resolve([]),
          db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, actor.organizationId)),
          listUsage(actor.organizationId),
          db
            .select()
            .from(s.invoices)
            .where(eq(s.invoices.organizationId, actor.organizationId))
            .orderBy(desc(s.invoices.issuedAt), desc(s.invoices.id))
            .limit(page.limit)
            .offset(page.offset),
          db
            .select()
            .from(s.supportCases)
            .where(eq(s.supportCases.organizationId, actor.organizationId))
            .orderBy(desc(s.supportCases.createdAt), desc(s.supportCases.id))
            .limit(page.limit)
            .offset(page.offset),
          db.select().from(s.securityEvents).where(eq(s.securityEvents.organizationId, actor.organizationId)).orderBy(desc(s.securityEvents.createdAt)).limit(15),
        ]);
      const uMap = new Map(userRows.map((u) => [u.id, u]));
      const tMap = new Map(teamRows.map((t) => [t.id, t.name]));
      const seatUsage = await seatUsageService(actor.organizationId);
      res.json({
        organization: org ?? null,
        teams: teamRows,
        members: memberRows.map((m) => ({
          ...m,
          email: uMap.get(m.userId)?.email || 'invited@example.com',
          displayName: uMap.get(m.userId)?.displayName || 'Invited member',
          teamName: (m.teamId && tMap.get(m.teamId)) || 'Unassigned',
        })),
        subscription: subRows[0] ?? null,
        seatUsage,
        usage,
        invoices: invoiceRows,
        supportCases: caseRows.map(decryptSupportCaseRow),
        securityEvents: secRows,
        pagination: { limit: page.limit, offset: page.offset },
      });
    } catch {
      res.status(500).json({ error: 'Unable to load organization workspace.' });
    }
  });

  router.get('/org/procurement', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const orgId = req.actor!.organizationId;
      const [purchaseOrders, costCenters, spendingApprovals, workspaceLicenses, whiteLabelLicenses, enterpriseContracts] = await Promise.all([
        db.select().from(s.purchaseOrders).where(eq(s.purchaseOrders.organizationId, orgId)).orderBy(desc(s.purchaseOrders.receivedAt)),
        db.select().from(s.costCenters).where(eq(s.costCenters.organizationId, orgId)).orderBy(desc(s.costCenters.name)),
        db.select().from(s.spendingApprovals).where(eq(s.spendingApprovals.organizationId, orgId)).orderBy(desc(s.spendingApprovals.createdAt)),
        db.select().from(s.workspaceLicenses).where(eq(s.workspaceLicenses.organizationId, orgId)).orderBy(desc(s.workspaceLicenses.startsAt)),
        db.select().from(s.whiteLabelLicenses).where(eq(s.whiteLabelLicenses.organizationId, orgId)).orderBy(desc(s.whiteLabelLicenses.brandName)),
        db.select().from(s.enterpriseContracts).where(eq(s.enterpriseContracts.organizationId, orgId)).orderBy(desc(s.enterpriseContracts.createdAt)),
      ]);
      res.json({ purchaseOrders, costCenters, spendingApprovals, workspaceLicenses, whiteLabelLicenses, enterpriseContracts });
    } catch {
      res.status(500).json({ error: 'Unable to load organization procurement.' });
    }
  });

  router.post('/org/procurement/cost-centers', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = z.object({ name: z.string().trim().min(2).max(160), budgetMinor: z.number().int().min(0).default(0), currency: supportedCurrencySchema.default('USD'), active: z.boolean().default(true) }).safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid cost center.') }); return; }
      const [center] = await db.insert(s.costCenters).values({ id: `cc_${crypto.randomBytes(6).toString('hex')}`, organizationId: actor.organizationId, name: parsed.data.name, budgetMinor: parsed.data.budgetMinor, currency: parsed.data.currency.toUpperCase(), active: parsed.data.active }).returning();
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'org.cost_center_created', resourceType: 'cost_center', resourceId: center.id, summary: `Created cost center ${center.name}.`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.status(201).json({ costCenter: center });
    } catch {
      res.status(500).json({ error: 'Unable to create cost center.' });
    }
  });

  router.post('/org/procurement/spending-approvals', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = z.object({ costCenterId: z.string().max(200).nullable().optional(), amountMinor: z.number().int().positive(), currency: supportedCurrencySchema.default('USD'), reason: z.string().trim().min(2).max(400) }).safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid spending approval.') }); return; }
      if (parsed.data.costCenterId) {
        const [center] = await db.select({ id: s.costCenters.id }).from(s.costCenters).where(and(eq(s.costCenters.id, parsed.data.costCenterId), eq(s.costCenters.organizationId, actor.organizationId))).limit(1);
        if (!center) { res.status(400).json({ error: 'Cost center not found in this organization.' }); return; }
      }
      const [approval] = await db.insert(s.spendingApprovals).values({ id: `sa_${crypto.randomBytes(6).toString('hex')}`, organizationId: actor.organizationId, costCenterId: parsed.data.costCenterId ?? null, requestedByUserId: actor.userId, amountMinor: parsed.data.amountMinor, currency: parsed.data.currency.toUpperCase(), status: 'pending', reason: parsed.data.reason }).returning();
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'org.spending_approval_created', resourceType: 'spending_approval', resourceId: approval.id, summary: `Requested spending approval ${approval.currency} ${approval.amountMinor}.`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.status(201).json({ spendingApproval: approval });
    } catch {
      res.status(500).json({ error: 'Unable to create spending approval.' });
    }
  });

  router.patch('/org/procurement/spending-approvals/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = z.object({ status: z.enum(['approved', 'rejected']) }).safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Provide approved or rejected.' }); return; }
      const [existing] = await db.select().from(s.spendingApprovals).where(and(eq(s.spendingApprovals.id, String(req.params.id)), eq(s.spendingApprovals.organizationId, actor.organizationId))).limit(1);
      if (!existing) { res.status(404).json({ error: 'Spending approval not found.' }); return; }
      if (existing.status !== 'pending') {
        res.status(409).json({ error: 'Only pending spending approvals can be decided.', code: 'INVALID_STATE_TRANSITION', current: existing.status });
        return;
      }
      if (existing.requestedByUserId === actor.userId) {
        res.status(403).json({ error: 'You cannot approve or reject your own spending request.', code: 'SELF_APPROVAL_FORBIDDEN' });
        return;
      }
      // Conditional update makes the pending -> decided transition atomic: a concurrent
      // decision loses the race instead of silently overwriting the first decision.
      const [approval] = await db
        .update(s.spendingApprovals)
        .set({ status: parsed.data.status, approvedByUserId: parsed.data.status === 'approved' ? actor.userId : null })
        .where(and(eq(s.spendingApprovals.id, existing.id), eq(s.spendingApprovals.organizationId, actor.organizationId), eq(s.spendingApprovals.status, 'pending')))
        .returning();
      if (!approval) {
        res.status(409).json({ error: 'Spending approval changed concurrently; refresh and retry.', code: 'STATE_CHANGED' });
        return;
      }
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'org.spending_approval_updated', resourceType: 'spending_approval', resourceId: approval.id, summary: `Spending approval ${approval.status}.`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.json({ spendingApproval: approval });
    } catch {
      res.status(500).json({ error: 'Unable to update spending approval.' });
    }
  });

  router.post('/org/procurement/purchase-orders', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = z.object({ poNumber: z.string().trim().min(1).max(120), amountMinor: z.number().int().positive(), currency: supportedCurrencySchema.default('USD'), contractId: z.string().max(200).nullable().optional() }).safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid purchase order.') }); return; }
      if (parsed.data.contractId) {
        const [contract] = await db.select({ id: s.enterpriseContracts.id }).from(s.enterpriseContracts).where(and(eq(s.enterpriseContracts.id, parsed.data.contractId), eq(s.enterpriseContracts.organizationId, actor.organizationId))).limit(1);
        if (!contract) { res.status(400).json({ error: 'Contract not found in this organization.' }); return; }
      }
      const [po] = await db.insert(s.purchaseOrders).values({ id: `po_${crypto.randomBytes(6).toString('hex')}`, organizationId: actor.organizationId, contractId: parsed.data.contractId ?? null, poNumber: parsed.data.poNumber, amountMinor: parsed.data.amountMinor, currency: parsed.data.currency.toUpperCase(), status: 'received' }).returning();
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'org.purchase_order_created', resourceType: 'purchase_order', resourceId: po.id, summary: `Recorded purchase order ${po.poNumber}.`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.status(201).json({ purchaseOrder: po });
    } catch {
      res.status(500).json({ error: 'Unable to create purchase order.' });
    }
  });

  router.post('/org/procurement/workspace-licenses', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = z.object({ parentOrganizationId: z.string().max(200).optional(), seats: z.number().int().positive().max(2_147_483_647), priceMinor: z.number().int().min(0), currency: supportedCurrencySchema.default('USD'), startsAt: z.string().datetime().optional(), endsAt: z.string().datetime().nullable().optional() }).safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid workspace license.') }); return; }
      // An organization admin may license for their own organization only; a caller
      // cannot nominate an unrelated organization as the license parent.
      if (parsed.data.parentOrganizationId && parsed.data.parentOrganizationId !== actor.organizationId) {
        res.status(403).json({ error: 'Parent organization must be your own organization.', code: 'CROSS_TENANT_REFERENCE' });
        return;
      }
      const startsAt = parsed.data.startsAt ? new Date(parsed.data.startsAt) : new Date();
      const endsAt = parsed.data.endsAt ? new Date(parsed.data.endsAt) : null;
      if (endsAt && endsAt.getTime() <= startsAt.getTime()) {
        res.status(400).json({ error: 'Workspace license end must be after its start.' });
        return;
      }
      const [license] = await db.insert(s.workspaceLicenses).values({ id: `wl_${crypto.randomBytes(6).toString('hex')}`, organizationId: actor.organizationId, parentOrganizationId: actor.organizationId, seats: parsed.data.seats, status: 'active', priceMinor: parsed.data.priceMinor, currency: parsed.data.currency, startsAt, endsAt }).returning();
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'org.workspace_license_created', resourceType: 'workspace_license', resourceId: license.id, summary: `Created workspace license (${license.seats} seats).`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.status(201).json({ workspaceLicense: license });
    } catch {
      res.status(500).json({ error: 'Unable to create workspace license.' });
    }
  });

  router.post('/org/procurement/white-label-licenses', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = z.object({ brandName: z.string().trim().min(2).max(160), customDomain: customDomainSchema.default(''), logoUrl: optionalHttpsUrlSchema(400).default(''), annualFeeMinor: z.number().int().min(0), currency: supportedCurrencySchema.default('USD') }).safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid white-label license.') }); return; }
      const [license] = await db.insert(s.whiteLabelLicenses).values({ id: `wll_${crypto.randomBytes(6).toString('hex')}`, organizationId: actor.organizationId, brandName: parsed.data.brandName, customDomain: parsed.data.customDomain, logoUrl: parsed.data.logoUrl, status: 'pending', annualFeeMinor: parsed.data.annualFeeMinor, currency: parsed.data.currency.toUpperCase() }).returning();
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'org.white_label_license_requested', resourceType: 'white_label_license', resourceId: license.id, summary: `Requested white-label license ${license.brandName}.`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.status(201).json({ whiteLabelLicense: license });
    } catch {
      res.status(500).json({ error: 'Unable to request white-label license.' });
    }
  });

  router.post('/org/teams', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        name: z.string().min(2).max(100),
        department: z.string().min(2).max(80).default('General'),
        description: z.string().max(400).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid team name.') });
        return;
      }
      const [created] = await db
        .insert(s.teams)
        .values({
          id: `team_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          ...parsed.data,
          isDemo: actor.isSandbox,
        })
        .returning();
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'org.team_created',
        resourceType: 'team',
        resourceId: created.id,
        summary: `Created team "${created.name}" (${created.department}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(201).json({ team: created });
    } catch {
      res.status(500).json({ error: 'Unable to create team.' });
    }
  });

  router.patch('/org/policies', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        policies: z.record(z.string(), z.unknown()).optional(),
        retentionDays: z.number().int().min(30).max(3653).optional(),
        domain: z.string().max(120).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid policy payload.') });
        return;
      }
      const [existing] = await db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      const ent = await loadEntitlement(actor.organizationId);
      const planKey = ent ? ent.planKey : ((existing?.planTier as PlanKey) || 'professional');
      if (typeof parsed.data.retentionDays === 'number') {
        parsed.data.retentionDays = clampRetentionDays(planKey, parsed.data.retentionDays);
      }
      const mergedPolicies = { ...(existing?.policies ?? {}), ...(parsed.data.policies ?? {}) };
      if (typeof mergedPolicies['maxAgentAutonomy'] === 'number') {
        // Entitlement: only Enterprise sells a configurable autonomy ceiling;
        // every other plan's ceiling is fixed at Levels 0-3.
        mergedPolicies['maxAgentAutonomy'] =
          planKey === 'enterprise' ? Math.min(3, Math.max(0, mergedPolicies['maxAgentAutonomy'])) : 3;
      }
      const [updated] = await db
        .update(s.organizations)
        .set({
          policies: mergedPolicies,
          ...(parsed.data.retentionDays ? { retentionDays: parsed.data.retentionDays } : {}),
          ...(parsed.data.domain ? { domain: parsed.data.domain } : {}),
          updatedAt: new Date(),
        })
        .where(eq(s.organizations.id, actor.organizationId))
        .returning();
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'organization.policy_updated',
        resourceType: 'organization',
        resourceId: actor.organizationId,
        summary: `Updated organizational governance policies (retention=${updated.retentionDays}d).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ organization: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update policies.' });
    }
  });

  router.get('/org/audit', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const auditQuery = z.object({
        limit: z.preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.union([z.number(), z.nan()]).optional()),
        offset: z.preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.union([z.number(), z.nan()]).optional()),
      });
      const qParsed = auditQuery.safeParse(req.query);
      if (!qParsed.success) {
        res.status(400).json({ error: firstFieldMessage(qParsed.error, 'Invalid pagination parameters.') });
        return;
      }
      const rawLimit = qParsed.data.limit ?? 100;
      const rawOffset = qParsed.data.offset ?? 0;
      const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.floor(rawLimit))) : 100;
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
      const orgId = req.actor!.organizationId;
      const [orgRow] = await db.select({ retentionDays: s.organizations.retentionDays }).from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1);
      const windowDays = Math.max(30, orgRow?.retentionDays ?? 365);
      const cutoff = new Date(Date.now() - windowDays * 86_400_000);
      const rows = await db
        .select()
        .from(s.auditEvents)
        .where(and(eq(s.auditEvents.organizationId, orgId), gte(s.auditEvents.createdAt, cutoff)))
        .orderBy(desc(s.auditEvents.createdAt))
        .limit(limit)
        .offset(offset);
      const [{ total }] = await db
        .select({ total: sql<number>`count(*)` })
        .from(s.auditEvents)
        .where(and(eq(s.auditEvents.organizationId, orgId), gte(s.auditEvents.createdAt, cutoff)));
      const totalCount = Number(total ?? 0);
      res.json({ events: rows, limit, offset, total: totalCount, truncated: offset + rows.length < totalCount, windowDays });
    } catch {
      res.status(500).json({ error: 'Unable to load audit ledger.' });
    }
  });

  router.post('/org/audit/verify', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const verification = await verifyOrgAuditChain(req.actor!.organizationId);
      res.json({ verification });
    } catch {
      res.status(500).json({ error: 'Unable to verify audit hash chain.' });
    }
  });

  router.post('/org/billing/plan', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      // Live workspaces must settle plan changes through Paystack checkout or
      // Paystack webhooks; retiering a live org without payment reprises sold
      // seats at the new plan's rate without consent, so even platform operators
      // need a settled payment or receipt before entitlement tiers switch.
      if (!actor.isSandbox) {
        res.status(403).json({
          error: 'Plan changes for live workspaces must be completed through Paystack checkout with a settled payment or receipt.',
          code: 'USE_BILLING_CHECKOUT',
        });
        return;
      }
      const schema = z.object({
        planKey: z.enum(['free', 'professional', 'team', 'network', 'enterprise']),
        billingCycle: z.enum(['monthly', 'annual']).default('annual'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Select a valid commercial plan.') });
        return;
      }
      const planDef = BILLING_PLANS[(parsed.data.planKey as PlanKey)];
      const [activeVersion] = await db
        .select({
          id: s.planVersions.id,
          includedSeats: s.planVersions.includedSeats,
          monthlyPriceUsd: s.planVersions.monthlyPriceUsd,
          extraSeatMonthlyUsd: s.planVersions.extraSeatMonthlyUsd,
          maxExtraSeats: s.planVersions.maxExtraSeats,
        })
        .from(s.planVersions)
        .where(and(eq(s.planVersions.planKey, parsed.data.planKey), eq(s.planVersions.active, true)))
        .orderBy(desc(s.planVersions.version))
        .limit(1);
      const [retentionFeature] = activeVersion
        ? await db
            .select({ limitValue: s.planFeatures.limitValue })
            .from(s.planFeatures)
            .where(and(eq(s.planFeatures.planVersionId, activeVersion.id), eq(s.planFeatures.featureKey, 'retention_days')))
            .limit(1)
        : [];
      const [planRow] = await db
        .select({ name: s.plans.name })
        .from(s.plans)
        .where(eq(s.plans.key, parsed.data.planKey))
        .limit(1);
      const planName = planRow?.name ?? planDef.name;
      const includedSeats = activeVersion?.includedSeats ?? planDef.includedSeats;
      const monthlyUsd = activeVersion?.monthlyPriceUsd ?? planDef.monthlyUsd;
      const extraSeatMonthlyUsd = activeVersion?.extraSeatMonthlyUsd ?? planDef.extraSeatMonthlyUsd;
      // Enterprise is custom-quote only: no self-serve price, no retier price.
      if (monthlyUsd == null) {
        res.status(400).json({
          error: `Enterprise is custom-quote only - contact sales for a custom quote (${supportOpsEmail()}).`,
          code: 'ENTERPRISE_CUSTOM_QUOTE',
        });
        return;
      }
      const catalog = {
        name: planName,
        seats: includedSeats,
        monthly: monthlyUsd,
      };

      // E1: retier reads and writes inside one advisory org lock with the row
      // re-read under FOR UPDATE, so a concurrent seat-purchase settlement can
      // neither lose purchased extras nor race the downgrade guard.
      const retiered = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${actor.organizationId}))`);
        const [currentSub] = await tx
          .select({ extraSeats: s.subscriptions.extraSeats, seatLimit: s.subscriptions.seatLimit })
          .from(s.subscriptions)
          .where(eq(s.subscriptions.organizationId, actor.organizationId))
          .limit(1)
          .for('update');
        // Entitlement: paid extra seats survive a plan change; seatLimit is
        // included seats plus purchased extras, clamped to the new plan's cap.
        const maxExtra = activeVersion?.maxExtraSeats ?? planDef.maxExtraSeats;
        const keptExtraSeats = Math.min(
          maxExtra,
          Math.max(0, typeof currentSub?.extraSeats === 'number' ? currentSub.extraSeats : 0),
        );
        const seatUsageNow = await seatUsageService(actor.organizationId);
        if (catalog.seats + keptExtraSeats < seatUsageNow.activeSeats + seatUsageNow.pendingSeats) {
          return { updated: null as typeof s.subscriptions.$inferSelect | null, downgrade: true as const, raced: false as const, activeSeats: seatUsageNow.activeSeats, pendingSeats: seatUsageNow.pendingSeats };
        }
        const monthlyPriceUsd = catalog.monthly + keptExtraSeats * extraSeatMonthlyUsd;
        const [updated] = await tx
          .update(s.subscriptions)
          .set({
            planKey: parsed.data.planKey,
            planName: catalog.name,
            planVersionId: activeVersion?.id ?? null,
            billingCycle: parsed.data.billingCycle,
            seatLimit: catalog.seats + keptExtraSeats,
            extraSeats: keptExtraSeats,
            monthlyPriceUsd,
            status: 'active',
          // Retiering to a paid plan activates the subscription: clear any trial
          // window so no trial columns outlive activation. Free has no renewal
          // period or provider subscription reference.
          trialStartAt: null,
          trialEndsAt: null,
          ...(parsed.data.planKey === 'free'
            ? { renewsAt: null, cancelAtPeriodEnd: false, cancelledReason: null, paystackSubscriptionCode: null, paystackEmailTokenEnc: null, paystackEmailTokenHash: null, paystackCustomerCode: null, providerSubscriptionId: null, providerCustomerId: null }
            : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(s.subscriptions.organizationId, actor.organizationId),
            // E1 CAS: only retier the row exactly as re-read inside the lock.
            ...(currentSub
              ? [
                  eq(s.subscriptions.seatLimit, currentSub.seatLimit ?? sql`${s.subscriptions.seatLimit}`),
                  eq(s.subscriptions.extraSeats, currentSub.extraSeats ?? sql`${s.subscriptions.extraSeats}`),
                ]
              : []),
          ),
        )
        .returning();
        if (!updated) return { updated: null, downgrade: false as const, raced: true as const, activeSeats: 0, pendingSeats: 0 };
        return { updated, downgrade: false as const, raced: false as const, activeSeats: 0, pendingSeats: 0 };
      });
      if (retiered.downgrade) {
        res.status(400).json({
          error: `Downgrade would drop seats below ${retiered.activeSeats + retiered.pendingSeats} seats already committed; purchase extra seats or upgrade instead.`,
        });
        return;
      }
      if (retiered.raced) {
        res.status(409).json({ error: 'Retier raced with a concurrent seat change; retry.' });
        return;
      }
      const updated = retiered.updated;
      const [orgBefore] = await db
        .select({ planTier: s.organizations.planTier, retentionDays: s.organizations.retentionDays })
        .from(s.organizations)
        .where(eq(s.organizations.id, actor.organizationId))
        .limit(1);
      await db
        .update(s.organizations)
        .set({ planTier: parsed.data.planKey, updatedAt: new Date() })
        .where(eq(s.organizations.id, actor.organizationId));
      // Audit-log retention is part of what the plan sells: retiering moves the
      // org to the bought window (90/365/730 days, Enterprise custom up to 10
      // years) instead of leaving the previous plan's retention in place.
      if (orgBefore && orgBefore.planTier !== parsed.data.planKey) {
        const currentDays = orgBefore.retentionDays ?? 365;
        const planKey = parsed.data.planKey as PlanKey;
        const tierDays =
          typeof retentionFeature?.limitValue === 'number' && retentionFeature.limitValue > 0
            ? retentionFeature.limitValue
            : planRetentionCapDays(planKey, new Date());
        let nextDays = clampRetentionDays(planKey, currentDays);
        if (tierDays > currentDays) nextDays = Math.min(tierDays, planRetentionCapDays(planKey, new Date()));
        else if (tierDays < currentDays) nextDays = Math.max(30, Math.min(nextDays, tierDays));
        if (nextDays !== currentDays) {
          await db
            .update(s.organizations)
            .set({ retentionDays: nextDays, updatedAt: new Date() })
            .where(eq(s.organizations.id, actor.organizationId));
        }
      }
      if (parsed.data.planKey === 'free') {
        await db
          .update(s.agents)
          .set({ status: 'paused', updatedAt: new Date() })
          .where(and(eq(s.agents.organizationId, actor.organizationId), eq(s.agents.status, 'active')));
      }
      // Align usage meters and allowances to the newly selected plan version immediately.
      const usage = await syncUsageLimits(actor.organizationId);
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'billing.plan_changed',
        resourceType: 'subscription',
        resourceId: updated?.id || actor.organizationId,
        summary: `Updated entitlement tier to ${catalog.name} (${parsed.data.billingCycle}). Payment processor requires customer billing integration.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ subscription: updated, usage });
    } catch {
      res.status(500).json({ error: 'Unable to update subscription plan.' });
    }
  });

  router.get('/org/support', requireRole('org_admin', 'platform_admin', 'member', 'relationship_manager'), async (req: AuthedRequest, res) => {
    try {
      const rows = await db.select().from(s.supportCases).where(eq(s.supportCases.organizationId, req.actor!.organizationId)).orderBy(desc(s.supportCases.createdAt)).limit(100);
      res.json({ supportCases: rows.map((r) => ({ ...decryptSupportCaseRow(r), sla: supportSla(r) })), categories: SUPPORT_CATEGORIES, priorities: ['low', 'normal', 'high', 'urgent'] });
    } catch { res.status(500).json({ error: 'Unable to load support cases.' }); }
  });

  router.post('/org/support', requireRole('org_admin', 'platform_admin', 'member', 'relationship_manager'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({ subject: z.string().min(4).max(160), category: z.enum(SUPPORT_CATEGORIES).default('governance'), priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'), description: z.string().min(10).max(2000) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid support case.') }); return; }
      const supportCaseId = `supc_${crypto.randomBytes(6).toString('hex')}`;
      const [created] = await db.insert(s.supportCases).values({
        id: supportCaseId,
        organizationId: actor.organizationId,
        createdByUserId: actor.userId,
        ...parsed.data,
        // description is encrypted at rest; AAD binds to the case row id.
        description: encryptPiiField('supportCase.description', supportCaseId, parsed.data.description),
        isDemo: actor.isSandbox,
      }).returning();
      const sla = supportSla(created);
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'support.case_created', resourceType: 'support_case', resourceId: created.id, summary: `Opened support case "${created.subject}" (${created.category}, ${created.priority}); target ${sla.targetHours}h.`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      if (!actor.isSandbox) {
        const [orgRow] = await db.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, actor.organizationId)).limit(1);
        fireAndForget('support-user', () => sendSupportCaseEmail(actor.email, created.subject, created.id));
        fireAndForget('support-founder', () =>
          sendOpsNotificationEmail(
            supportOpsEmail(),
            `Support case ${created.priority}: ${created.subject}`,
            created.id,
            [
              ['Workspace', orgRow?.name || '—'],
              ['Opened by', actor.displayName],
              ['Email', actor.email],
              ['Category', created.category],
              ['Priority', created.priority],
              ['SLA target', `${sla.targetHours}h`],
            ],
            parsed.data.description,
          ),
        );
      }
      res.status(201).json({ supportCase: decryptSupportCaseRow(created), sla });
    } catch { res.status(500).json({ error: 'Unable to create support case.' }); }
  });

  router.post('/org/deletion/request', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (actor.isSandbox) { res.status(403).json({ error: 'Organization deletion is disabled in the shared demonstration sandbox.' }); return; }
      const parsed = z.object({ confirmName: z.string().min(2).max(160), reason: z.string().max(500).optional().default('') }).safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide the organization name to confirm offboarding.') }); return; }
      const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      if (!org) { res.status(404).json({ error: 'Organization not found.' }); return; }
      if (parsed.data.confirmName.trim() !== org.name.trim()) { res.status(400).json({ error: 'Organization name does not match. Offboarding cancelled.' }); return; }
      const now = new Date();
      const scheduledFor = scheduledDeletionAt(now);
      const [updated] = await db.update(s.organizations).set({ status: 'pending_deletion', updatedAt: now }).where(eq(s.organizations.id, actor.organizationId)).returning();
      await db.update(s.apiKeys).set({ revoked: true }).where(eq(s.apiKeys.organizationId, actor.organizationId));
      await db.update(s.webhookEndpoints).set({ active: false }).where(eq(s.webhookEndpoints.organizationId, actor.organizationId));
      await db.update(s.workspaceInvitations).set({ status: 'revoked' }).where(and(eq(s.workspaceInvitations.organizationId, actor.organizationId), eq(s.workspaceInvitations.status, 'pending')));
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'organization.offboarding_requested', resourceType: 'organization', resourceId: actor.organizationId, outcome: 'allowed', summary: `Offboarding requested; writes locked, API keys revoked, webhooks paused. Purge scheduled for ${scheduledFor.toISOString()}.${parsed.data.reason ? ` Reason: ${parsed.data.reason}` : ''}`, correlationId: req.correlationId });
      if (!actor.isSandbox) {
        fireAndForget('offboarding-founder', () =>
          sendOpsNotificationEmail(
            supportOpsEmail(),
            `Organization offboarding requested: ${org.name}`,
            actor.organizationId,
            [
              ['Organization', org.name],
              ['Requested by', actor.displayName],
              ['Email', actor.email],
              ['Purge scheduled', scheduledFor.toISOString()],
            ],
            parsed.data.reason || undefined,
          ),
        );
      }
      res.json({ organization: updated, scheduledDeletionAt: scheduledFor.toISOString() });
    } catch { res.status(500).json({ error: 'Unable to request organization offboarding.' }); }
  });

  router.post('/org/deletion/cancel', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [updated] = await db.update(s.organizations).set({ status: 'active', updatedAt: new Date() }).where(and(eq(s.organizations.id, actor.organizationId), eq(s.organizations.status, 'pending_deletion'))).returning();
      if (!updated) { res.status(409).json({ error: 'No pending offboarding request exists for this organization.' }); return; }
      // Reverse what the request changed where possible (R3-F-10): re-activate webhook
      // endpoints. Revoked API keys and invitations are hashed/revoked irreversibly -
      // admins must reissue and re-invite; the response says so instead of pretending.
      const restoredWebhooks = await db
        .update(s.webhookEndpoints)
        .set({ active: true })
        .where(and(eq(s.webhookEndpoints.organizationId, actor.organizationId), eq(s.webhookEndpoints.active, false)))
        .returning({ id: s.webhookEndpoints.id });
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'organization.offboarding_cancelled', resourceType: 'organization', resourceId: actor.organizationId, summary: `Cancelled pending organization offboarding before purge. Restored ${restoredWebhooks.length} webhook endpoint(s); revoked API keys and invitations remain revoked and must be reissued.`, correlationId: req.correlationId });
      res.json({ organization: updated, restoredWebhooks: restoredWebhooks.length, note: 'Revoked API keys and invitations are not restorable; reissue them after cancelling.' });
    } catch { res.status(500).json({ error: 'Unable to cancel organization offboarding.' }); }
  });

  router.get('/org/export', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [orgRows, teamRows, memberRows, subRows, invoiceRows, auditRows, txRows, adjustmentRows, profileRows] = await Promise.all([
        db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId)),
        db.select().from(s.teams).where(eq(s.teams.organizationId, actor.organizationId)),
        db.select().from(s.organizationMembers).where(eq(s.organizationMembers.organizationId, actor.organizationId)),
        db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, actor.organizationId)),
        db.select().from(s.invoices).where(eq(s.invoices.organizationId, actor.organizationId)),
        db.select().from(s.auditEvents).where(eq(s.auditEvents.organizationId, actor.organizationId)).orderBy(asc(s.auditEvents.createdAt), asc(s.auditEvents.id)),
        db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.organizationId, actor.organizationId)),
        db.select().from(s.billingAdjustments).where(eq(s.billingAdjustments.organizationId, actor.organizationId)),
        db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId)),
      ]);
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'organization.data_exported', resourceType: 'organization', resourceId: actor.organizationId, summary: 'Exported organization configuration, membership, billing and audit records.', correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.setHeader('Content-Disposition', 'attachment; filename="tessera-organization-export.json"');
      res.json({ exportedAt: new Date().toISOString(), organization: orgRows[0] ? { id: orgRows[0].id, slug: orgRows[0].slug, name: orgRows[0].name, domain: orgRows[0].domain, planTier: orgRows[0].planTier, status: orgRows[0].status, retentionDays: orgRows[0].retentionDays, policies: orgRows[0].policies } : null, teams: teamRows, members: memberRows, subscription: subRows[0] ?? null, invoices: invoiceRows, paystackTransactions: txRows, billingAdjustments: adjustmentRows, billingProfiles: profileRows, auditEvents: auditRows });
    } catch { res.status(500).json({ error: 'Unable to export organization data.' }); }
  });

  // ============================================================================
  // PLATFORM OPERATIONS (/api/v1/platform/*) — Aggregates only, zero private graphs!
  // ============================================================================
  router.get('/platform/overview', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    return await platformQuery(async () => {
    try {
      const actor = req.actor!;
      // Sandbox platform_admin preview strictly sees demo tenants only!
      // Sandbox previews stay inside the sandbox's own demo tenant only: the
      // is_demo flag alone would still reach other demo tenants, so the org id is
      // pinned too (tenant_isolation RLS enforces the same boundary).
      const ownDemo = eq(s.organizations.id, actor.organizationId);
      const orgRows = actor.isSandbox
        ? await db.select().from(s.organizations).where(and(eq(s.organizations.isDemo, true), ownDemo))
        : await db.select().from(s.organizations);
      const subRows = actor.isSandbox
        ? await db.select().from(s.subscriptions).where(and(eq(s.subscriptions.isDemo, true), eq(s.subscriptions.organizationId, actor.organizationId)))
        : await db.select().from(s.subscriptions);
      const caseRows = actor.isSandbox
        ? await db.select().from(s.supportCases).where(and(eq(s.supportCases.isDemo, true), eq(s.supportCases.organizationId, actor.organizationId))).orderBy(desc(s.supportCases.createdAt))
        : await db.select().from(s.supportCases).orderBy(desc(s.supportCases.createdAt));
      const secRows = actor.isSandbox
        ? await db.select().from(s.securityEvents).where(and(eq(s.securityEvents.isDemo, true), eq(s.securityEvents.organizationId, actor.organizationId))).orderBy(desc(s.securityEvents.createdAt))
        : await db.select().from(s.securityEvents).orderBy(desc(s.securityEvents.createdAt)).limit(30);
      const flags = await db.select().from(s.featureFlags);
      const contactRows = actor.isSandbox
        ? await db.select().from(s.contactRequests).where(and(eq(s.contactRequests.isDemo, true), eq(s.contactRequests.organizationId, actor.organizationId))).orderBy(desc(s.contactRequests.createdAt)).limit(50)
        : await db.select().from(s.contactRequests).orderBy(desc(s.contactRequests.createdAt)).limit(100);
      const complianceRows = actor.isSandbox
        ? await db.select().from(s.complianceRequests).where(and(eq(s.complianceRequests.isDemo, true), eq(s.complianceRequests.organizationId, actor.organizationId))).orderBy(desc(s.complianceRequests.createdAt)).limit(50)
        : await db.select().from(s.complianceRequests).orderBy(desc(s.complianceRequests.createdAt)).limit(100);
      const orgNameMap = new Map(orgRows.map((o) => [o.id, o.name]));

      res.json({
        aggregates: {
          tenantCount: orgRows.length,
          activeTenants: orgRows.filter((o) => o.status === 'active').length,
          totalMrrUsd: subRows.reduce((sum, sb) => sum + sb.monthlyPriceUsd, 0),
          openSupportCases: caseRows.filter((c) => c.status !== 'resolved').length,
          openContactRequests: contactRows.filter((r) => isOpenContactStatus(r.status)).length,
          openComplianceRequests: complianceRows.filter((r) => isOpenComplianceStatus(r.status)).length,
          unresolvedSecurityEvents: secRows.filter((e) => !e.resolved).length,
          uptimeSeconds: Math.floor(process.uptime()),
          aiConfigured: isAiConfigured(),
        },
        tenants: orgRows.map((o) => ({
          id: o.id,
          name: o.name,
          domain: o.domain,
          planTier: o.planTier,
          status: o.status,
          region: o.region,
          domainVerified: o.domainVerified,
          isDemo: o.isDemo,
          createdAt: o.createdAt,
        })),
        subscriptions: subRows,
        supportCases: caseRows.map(decryptSupportCaseRow),
        securityEvents: secRows,
        featureFlags: flags,
        contactRequests: contactRows.map(decryptContactRequestRow),
        complianceRequests: complianceRows.map((r) => ({
          ...decryptComplianceRequestRow(r),
          organizationName: r.organizationId ? orgNameMap.get(r.organizationId) ?? r.companyName : null,
        })),
        privacyNotice: 'Platform operations displays tenant-level aggregates and explicit inbound requests only. Private agent memories, introduction messages, and contact graphs are excluded.',
      });
    } catch {
      res.status(500).json({ error: 'Unable to load platform overview.' });
    }
    });
  });

  // Platform unit economics: MRR from subscriptions vs recorded AI spend and
  // fixed monthly cost, plus the plan/pricing reference table.
  router.get('/platform/costs', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    return await platformQuery(async () => {
      try {
        const actor = req.actor!;
        const now = new Date();
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        const monthLabel = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        const sandbox = actor.isSandbox;

        const subRows = sandbox
          ? await db.select().from(s.subscriptions).where(and(eq(s.subscriptions.isDemo, true), eq(s.subscriptions.organizationId, actor.organizationId)))
          : await db.select().from(s.subscriptions).where(eq(s.subscriptions.isDemo, false));
        const paidSubs = subRows.filter((sb) => sb.status === 'active' || sb.status === 'past_due');
        const mrrUsd = paidSubs.reduce((sum, sb) => sum + (Number(sb.monthlyPriceUsd) || 0), 0);
        const activePaidSubscriptions = paidSubs.length;
        const trialingSubscriptions = subRows.filter((sb) => sb.status === 'trialing').length;

        const costScope = sandbox
          ? and(eq(s.aiCostEvents.isDemo, true), eq(s.aiCostEvents.organizationId, actor.organizationId))
          : eq(s.aiCostEvents.isDemo, false);
        const monthWhere = and(costScope, gte(s.aiCostEvents.createdAt, monthStart));

        const [monthTotals] = await db
          .select({
            calls: sql<number>`count(*)::int`,
            inputTokens: sql<number>`coalesce(sum(${s.aiCostEvents.inputTokens}), 0)::int`,
            cachedTokens: sql<number>`coalesce(sum(${s.aiCostEvents.cachedTokens}), 0)::int`,
            outputTokens: sql<number>`coalesce(sum(${s.aiCostEvents.outputTokens}), 0)::int`,
            thoughtTokens: sql<number>`coalesce(sum(${s.aiCostEvents.thoughtTokens}), 0)::int`,
            costUsd: sql<number>`coalesce(sum(${s.aiCostEvents.costUsd}), 0)::float`,
          })
          .from(s.aiCostEvents)
          .where(monthWhere);
        const [allTime] = await db
          .select({ costUsd: sql<number>`coalesce(sum(${s.aiCostEvents.costUsd}), 0)::float` })
          .from(s.aiCostEvents)
          .where(costScope);
        const aiCostByFeature = await db
          .select({
            feature: s.aiCostEvents.feature,
            calls: sql<number>`count(*)::int`,
            inputTokens: sql<number>`coalesce(sum(${s.aiCostEvents.inputTokens}), 0)::int`,
            cachedTokens: sql<number>`coalesce(sum(${s.aiCostEvents.cachedTokens}), 0)::int`,
            outputTokens: sql<number>`coalesce(sum(${s.aiCostEvents.outputTokens}), 0)::int`,
            thoughtTokens: sql<number>`coalesce(sum(${s.aiCostEvents.thoughtTokens}), 0)::int`,
            costUsd: sql<number>`coalesce(sum(${s.aiCostEvents.costUsd}), 0)::float`,
          })
          .from(s.aiCostEvents)
          .where(monthWhere)
          .groupBy(s.aiCostEvents.feature)
          .orderBy(desc(sql`coalesce(sum(${s.aiCostEvents.costUsd}), 0)`));
        const aiCostByTenant = await db
          .select({
            organizationId: s.aiCostEvents.organizationId,
            organizationName: s.organizations.name,
            calls: sql<number>`count(*)::int`,
            costUsd: sql<number>`coalesce(sum(${s.aiCostEvents.costUsd}), 0)::float`,
          })
          .from(s.aiCostEvents)
          .innerJoin(s.organizations, eq(s.organizations.id, s.aiCostEvents.organizationId))
          .where(monthWhere)
          .groupBy(s.aiCostEvents.organizationId, s.organizations.name)
          .orderBy(desc(sql`coalesce(sum(${s.aiCostEvents.costUsd}), 0)`))
          .limit(10);

        const fixedRaw = Number(process.env['PLATFORM_MONTHLY_FIXED_COST_USD'] || '0');
        const fixedMonthlyCostUsd = Number.isFinite(fixedRaw) && fixedRaw > 0 ? fixedRaw : 0;
        const aiSpendMonthUsd = Number(monthTotals?.costUsd ?? 0);
        const grossMarginUsd = mrrUsd - aiSpendMonthUsd - fixedMonthlyCostUsd;
        const grossMarginPercent = mrrUsd > 0 ? Math.round((grossMarginUsd / mrrUsd) * 1000) / 10 : null;

        res.json({
          generatedAt: now.toISOString(),
          monthLabel,
          mrrUsd,
          activePaidSubscriptions,
          trialingSubscriptions,
          aiSpendMonthUsd,
          aiSpendAllTimeUsd: Number(allTime?.costUsd ?? 0),
          aiCallsMonth: Number(monthTotals?.calls ?? 0),
          tokensMonth: {
            input: Number(monthTotals?.inputTokens ?? 0),
            cached: Number(monthTotals?.cachedTokens ?? 0),
            output: Number(monthTotals?.outputTokens ?? 0),
            thought: Number(monthTotals?.thoughtTokens ?? 0),
          },
          fixedMonthlyCostUsd,
          grossMarginUsd,
          grossMarginPercent,
          aiCostByFeature: aiCostByFeature.map((row) => ({
            feature: row.feature,
            calls: Number(row.calls ?? 0),
            inputTokens: Number(row.inputTokens ?? 0),
            cachedTokens: Number(row.cachedTokens ?? 0),
            outputTokens: Number(row.outputTokens ?? 0),
            thoughtTokens: Number(row.thoughtTokens ?? 0),
            costUsd: Number(row.costUsd ?? 0),
          })),
          aiCostByTenant: aiCostByTenant.map((row) => ({
            organizationId: row.organizationId,
            organizationName: row.organizationName,
            calls: Number(row.calls ?? 0),
            costUsd: Number(row.costUsd ?? 0),
          })),
          aiPricing: [{ model: DEFAULT_AI_MODEL, ...AI_MODEL_PRICES[DEFAULT_AI_MODEL] }],
          plans: Object.values(BILLING_PLANS).map((p) => ({
            key: p.key,
            name: p.name,
            monthlyUsd: p.monthlyUsd,
            includedSeats: p.includedSeats,
            extraSeatMonthlyUsd: p.extraSeatMonthlyUsd,
            maxExtraSeats: p.maxExtraSeats,
          })),
          pricingNote: 'AI spend = recorded Gemini token usage × list prices ($1.50/1M input, $0.075/1M cached input, $7.50/1M output incl. thinking). Fixed cost = PLATFORM_MONTHLY_FIXED_COST_USD (Render Starter $7 + Postgres Basic 256MB $6 + domain ~$1). MRR = active/past_due non-demo subscriptions monthlyPriceUsd. Payment processing fees are variable and not included.',
        });
      } catch (err) {
        console.error('GET /platform/costs failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to load platform costs.' });
      }
    });
  });

  router.patch('/platform/support/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    return await platformQuery(async () => {
    try {
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const id = idParsed.data.id;
      const schema = z.object({
        status: z.enum(['open', 'in_progress', 'resolved']),
        resolutionNote: z.string().max(1000).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid status.') });
        return;
      }
      const whereClause = req.actor!.isSandbox
        ? and(eq(s.supportCases.id, id), eq(s.supportCases.isDemo, true), eq(s.supportCases.organizationId, req.actor!.organizationId))
        : eq(s.supportCases.id, id);
      // Load first so the grant check can bind to the target organization before mutation.
      const [existing] = await db.select().from(s.supportCases).where(whereClause).limit(1);
      if (!existing) { res.status(404).json({ error: 'Support case not found.' }); return; }
      const granted = await enforceSupportGrant(req, res, {
        organizationId: existing.organizationId,
        mode: 'write',
        resourceType: 'support_case',
        resourceId: id,
      });
      if (!granted) return;
      // resolution_note is encrypted at rest; AAD binds to the case row id.
      const supportUpdate: Record<string, unknown> = { ...parsed.data, updatedAt: new Date() };
      if (parsed.data.resolutionNote !== undefined) {
        supportUpdate.resolutionNote = encryptPiiField('supportCase.resolutionNote', id, parsed.data.resolutionNote);
      }
      // Mutation and its audit trail commit together: an audit failure rolls the
      // update back, so a client 500 never coexists with a committed mutation and
      // the platform.* ledger row is always written before the 200.
      const outcome = await db.transaction(async (tx) => {
        const [updated] = await tx.update(s.supportCases).set(supportUpdate).where(eq(s.supportCases.id, id)).returning();
        if (!updated) return { notFound: true } as const;
        await appendAuditEvent({ organizationId: updated.organizationId, actorUserId: req.actor!.userId, actorLabel: req.actor!.displayName, action: 'platform.support_case_updated', resourceType: 'support_case', resourceId: updated.id, summary: `Support case "${updated.subject}" moved to ${String(updated.status).replace(/_/g, ' ')}.`, correlationId: req.correlationId, isDemo: Boolean(req.actor!.isSandbox) }, tx);
        return { updated } as const;
      });
      if ('notFound' in outcome) { res.status(404).json({ error: 'Support case not found.' }); return; }
      const updated = decryptSupportCaseRow(outcome.updated);
      res.json({ supportCase: updated, sla: supportSla(updated) });
    } catch (err) {
      console.error('PATCH /platform/support/:id failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to update support case.' });
    }
    });
  });

  router.patch('/platform/contact-requests/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    return await platformQuery(async () => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const id = idParsed.data.id;
      const schema = z.object({
        status: z.enum(CONTACT_REQUEST_STATUSES).optional(),
        reviewNote: z.string().max(1000).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid status or review note.') });
        return;
      }
      if (parsed.data.status === undefined && parsed.data.reviewNote === undefined) {
        res.status(400).json({ error: 'Provide a valid status or review note.' });
        return;
      }
      const whereClause = actor.isSandbox
        ? and(eq(s.contactRequests.id, id), eq(s.contactRequests.isDemo, true), eq(s.contactRequests.organizationId, actor.organizationId))
        : eq(s.contactRequests.id, id);
      const [existing] = await db.select().from(s.contactRequests).where(whereClause).limit(1);
      if (!existing) { res.status(404).json({ error: 'Contact request not found.' }); return; }
      const granted = await enforceSupportGrant(req, res, {
        organizationId: existing.organizationId ?? '',
        mode: 'write',
        resourceType: 'contact_request',
        resourceId: id,
      });
      if (!granted) return;
      // review_note is encrypted at rest; AAD binds to the request row id.
      const reviewNote = parsed.data.reviewNote?.trim();
      const contactUpdate: Record<string, unknown> = {
        ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
        ...(reviewNote !== undefined
          ? { reviewNote: encryptPiiField('contactRequest.reviewNote', id, reviewNote) }
          : {}),
      };
      // Mutation and audit commit together (see platform/support): a failed audit
      // rolls the update back so the platform.* ledger row is always written on 200.
      const outcome = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(s.contactRequests)
          .set(contactUpdate)
          .where(eq(s.contactRequests.id, id))
          .returning();
        if (!updated) {
          return { notFound: true } as const;
        }
        await appendAuditEvent({
          organizationId: updated.organizationId || actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'platform.contact_request_updated',
          resourceType: 'contact_request',
          resourceId: updated.id,
          summary: `Updated ${updated.requestType} inquiry from ${updated.fullName} to "${String(updated.status).replace(/_/g, ' ')}".`,
          correlationId: req.correlationId,
          isDemo: actor.isSandbox,
        }, tx);
        return { updated } as const;
      });
      if ('notFound' in outcome) {
        res.status(404).json({ error: 'Contact request not found.' });
        return;
      }
      const updated = outcome.updated;
      res.json({ contactRequest: decryptContactRequestRow(updated) });
    } catch (err) {
      console.error('PATCH /platform/contact-requests/:id failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to update contact request.' });
    }
    });
  });

  router.patch('/platform/compliance-requests/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    return await platformQuery(async () => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const id = idParsed.data.id;
      const schema = z.object({
        status: z.enum(COMPLIANCE_REQUEST_STATUSES).optional(),
        reviewNote: z.string().max(1000).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid status or review note.') });
        return;
      }
      if (parsed.data.status === undefined && parsed.data.reviewNote === undefined) {
        res.status(400).json({ error: 'Provide a valid status or review note.' });
        return;
      }
      const whereClause = actor.isSandbox
        ? and(eq(s.complianceRequests.id, id), eq(s.complianceRequests.isDemo, true), eq(s.complianceRequests.organizationId, actor.organizationId))
        : eq(s.complianceRequests.id, id);
      const [existing] = await db.select().from(s.complianceRequests).where(whereClause).limit(1);
      if (!existing) { res.status(404).json({ error: 'Compliance request not found.' }); return; }
      const granted = await enforceSupportGrant(req, res, {
        organizationId: existing.organizationId ?? '',
        mode: 'write',
        resourceType: 'compliance_request',
        resourceId: id,
      });
      if (!granted) return;
      // review_note is encrypted at rest; AAD binds to the request row id.
      const reviewNote = parsed.data.reviewNote?.trim();
      const complianceUpdate: Record<string, unknown> = {
        ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
        ...(reviewNote !== undefined
          ? { reviewNote: encryptPiiField('complianceRequest.reviewNote', id, reviewNote) }
          : {}),
      };
      // Mutation and audit commit together (see platform/support): a failed audit
      // rolls the update back so the platform.* ledger row is always written on 200.
      const outcome = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(s.complianceRequests)
          .set(complianceUpdate)
          .where(eq(s.complianceRequests.id, id))
          .returning();
        if (!updated) {
          return { notFound: true } as const;
        }
        await appendAuditEvent({
          organizationId: updated.organizationId || actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'platform.compliance_request_updated',
          resourceType: 'compliance_request',
          resourceId: updated.id,
          summary: `Updated ${updated.requestType} request from ${updated.requesterName} to "${String(updated.status).replace(/_/g, ' ')}".`,
          correlationId: req.correlationId,
          isDemo: actor.isSandbox,
        }, tx);
        return { updated } as const;
      });
      if ('notFound' in outcome) {
        res.status(404).json({ error: 'Compliance request not found.' });
        return;
      }
      const updated = outcome.updated;
      res.json({ complianceRequest: decryptComplianceRequestRow(updated) });
    } catch (err) {
      console.error('PATCH /platform/compliance-requests/:id failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to update compliance request.' });
    }
    });
  });

  router.patch('/platform/flags/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    return await platformQuery(async () => {
    try {
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const id = idParsed.data.id;
      const flagsParsed = z.object({ enabled: z.boolean().nullable().optional() }).optional().safeParse(req.body);
      if (!flagsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(flagsParsed.error, 'Invalid feature flag payload.') });
        return;
      }
      const enabled = Boolean(flagsParsed.data?.enabled ?? false);
      if (req.actor!.isSandbox) {
        const [existing] = await db.select().from(s.featureFlags).where(eq(s.featureFlags.id, id));
        if (!existing) {
          res.status(404).json({ error: 'Feature flag not found.' });
          return;
        }
        await appendAuditEvent({
          organizationId: req.actor!.organizationId,
          actorUserId: req.actor!.userId,
          actorLabel: req.actor!.displayName,
          action: 'platform.feature_flag_previewed',
          resourceType: 'feature_flag',
          resourceId: id,
          summary: `Previewed feature flag "${existing.key}" as ${enabled ? 'enabled' : 'disabled'} in sandbox.`,
          correlationId: req.correlationId,
          isDemo: true,
        });
        res.json({
          flag: { ...existing, enabled, updatedAt: new Date().toISOString() },
          sandboxSimulated: true,
          notice: 'Global feature flag changes are preview-only inside the demonstration sandbox.',
        });
        return;
      }
      const [updated] = await db
        .update(s.featureFlags)
        .set({ enabled, updatedAt: new Date() })
        .where(eq(s.featureFlags.id, id))
        .returning();
      await appendAuditEvent({
        organizationId: req.actor!.organizationId,
        actorUserId: req.actor!.userId,
        actorLabel: req.actor!.displayName,
        action: 'platform.feature_flag_updated',
        resourceType: 'feature_flag',
        resourceId: id,
        summary: `Set feature flag "${updated?.key ?? id}" to ${enabled ? 'enabled' : 'disabled'}.`,
        correlationId: req.correlationId,
        isDemo: false,
      });
      res.json({ flag: updated });
    } catch {
      res.status(500).json({ error: 'Unable to toggle feature flag.' });
    }
    });
  });

  // ============================================================================
  // OPERATIONAL METRICS (/platform/metrics) — Prometheus text exposition
  // Aggregates and counters only: no tenant rows, emails, summaries, or secrets.
  // ============================================================================
  router.get('/platform/metrics', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    return await platformQuery(async () => {
    try {
      const actor = req.actor!;
      const sandbox = Boolean(actor.isSandbox);
      const esc = (v: string): string =>
        v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
      const lines: string[] = [];
      const family = (name: string, type: string, help: string, samples: string[]): void => {
        lines.push(`# HELP ${name} ${esc(help)}`);
        lines.push(`# TYPE ${name} ${type}`);
        for (const sample of samples) lines.push(sample);
      };

      family('tessera_process_uptime_seconds', 'gauge', 'Process uptime in seconds.', [
        `tessera_process_uptime_seconds ${Math.floor(process.uptime())}`,
      ]);

      const counters = requestCounters();
      family(
        'tessera_http_requests_total',
        'counter',
        'Total HTTP requests served since process start, by route pattern and method.',
        counters.map(
          (c) =>
            `tessera_http_requests_total{route="${esc(c.route)}",method="${esc(c.method)}"} ${c.count}`,
        ),
      );

      const total = pool.totalCount;
      const idle = pool.idleCount;
      const waiting = pool.waitingCount;
      const active = Math.max(0, total - idle);
      family('tessera_db_pool_clients', 'gauge', 'PostgreSQL connection pool client counts by state.', [
        `tessera_db_pool_clients{state="total"} ${total}`,
        `tessera_db_pool_clients{state="active"} ${active}`,
        `tessera_db_pool_clients{state="idle"} ${idle}`,
        `tessera_db_pool_clients{state="waiting"} ${waiting}`,
      ]);

      const AGENT_TASK_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled', 'denied'];
      try {
        const taskRows = await db
          .select({ status: s.agentTasks.status, count: count() })
          .from(s.agentTasks)
          .where(sandbox ? and(eq(s.agentTasks.isDemo, true), eq(s.agentTasks.organizationId, actor.organizationId)) : sql`TRUE`)
          .groupBy(s.agentTasks.status);
        const byStatus = new Map(taskRows.map((r) => [r.status, Number(r.count)]));
        family(
          'tessera_agent_tasks_current',
          'gauge',
          'Current agent task count by status (platform-wide read-only aggregate).',
          AGENT_TASK_STATUSES.map(
            (st) => `tessera_agent_tasks_current{status="${st}"} ${byStatus.get(st) ?? 0}`,
          ),
        );
      } catch (err) {
        console.error('platform metrics agent tasks query failed:', err instanceof Error ? err.message : err);
      }

      const SEVERITIES = ['low', 'medium', 'high', 'critical'];
      try {
        const secRows = await db
          .select({ severity: s.securityEvents.severity, count: count() })
          .from(s.securityEvents)
          .where(
            and(
              sql`${s.securityEvents.createdAt} >= now() - interval '1 hour'`,
              sandbox ? and(eq(s.securityEvents.isDemo, true), eq(s.securityEvents.organizationId, actor.organizationId)) : sql`TRUE`,
            ),
          )
          .groupBy(s.securityEvents.severity);
        const bySeverity = new Map(secRows.map((r) => [r.severity, Number(r.count)]));
        family(
          'tessera_security_events_last_hour',
          'gauge',
          'Security events created in the last hour, by severity.',
          SEVERITIES.map(
            (sev) => `tessera_security_events_last_hour{severity="${sev}"} ${bySeverity.get(sev) ?? 0}`,
          ),
        );
      } catch (err) {
        console.error('platform metrics security events query failed:', err instanceof Error ? err.message : err);
      }

      res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.set('Cache-Control', 'no-store');
      res.status(200).send(`${lines.join('\n')}\n`);
    } catch (err) {
      console.error('platform metrics failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to render platform metrics.' });
    }
    });
  });

  return router;
}
