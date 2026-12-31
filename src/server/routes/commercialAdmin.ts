import crypto from 'node:crypto';
import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, platformQuery } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { parsePageQuery } from '../pagination.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { verifyMfaStepUpCode } from '../services/mfaStepUp.ts';
import { createPlanVersion, listPublicPlans } from '../services/commercial/catalog.ts';
import { grantCredits } from '../services/commercial/credits.ts';
import { issueCreditNote, requestRefund } from '../services/commercial/invoicing.ts';
import { decideFinanceResolution, FinanceResolutionError, requestFinanceResolution } from '../services/commercial/billingCorrections.ts';
import { getPaystackMode, isPaystackConfigured } from '../services/paystack.ts';
import { getCancellationAnalytics, getCommercialAnalytics } from '../services/commercial/analytics.ts';
import { computeCustomerHealthScores } from '../services/commercial/health.ts';
import { isMarketplaceGrantableFeatureKey } from '../../domain/entitlements.ts';
import { fulfilMarketplacePurchaseInTransaction, revokeMarketplaceEntitlementInTransaction } from '../services/commercial/marketplaceFulfilment.ts';
import { isValidConnectorAdapterKey } from '../services/commercial/marketplaceConnector.ts';
import { AutoTopupResolutionError, resolveAutoTopupAttempt } from '../services/commercial/autoTopup.ts';
import { recordSubscriptionMovement } from '../services/commercial/subscriptionMovements.ts';

async function requireStepUp(req: AuthedRequest, res: { status: (code: number) => { json: (body: unknown) => void } }): Promise<boolean> {
  const actor = req.actor!;
  // Sandbox preview personas must never satisfy a financial step-up, even if the
  // demo account somehow had MFA configured.
  if (actor.isSandbox) {
    res.status(403).json({ error: 'Sandbox preview is read-only for platform administration.', code: 'SANDBOX_READ_ONLY' });
    return false;
  }
  const [user] = await db
    .select({ mfaEnabled: s.users.mfaEnabled, mfaSecret: s.users.mfaSecret })
    .from(s.users)
    .where(eq(s.users.id, actor.userId))
    .limit(1);
  if (!user?.mfaEnabled || !user.mfaSecret) {
    res.status(403).json({ error: 'Enable authenticator MFA before performing financial administration.', code: 'MFA_REQUIRED' });
    return false;
  }
  const code = String(req.headers['x-mfa-step-up'] || '');
  const outcome = await verifyMfaStepUpCode(actor.userId, user.mfaSecret, code);
  if (!outcome.ok) {
    res.status(403).json({ error: outcome.reason || 'MFA step-up required.', code: 'MFA_STEP_UP_REQUIRED' });
    return false;
  }
  return true;
}

const MAX_INT32 = 2_147_483_647;

export const SUPPORTED_CURRENCIES = ['USD', 'NGN', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR'] as const;

/** Three-letter ISO-style currency code, normalized to upper case. */
export const currencyCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{3}$/, 'Currency must be a three-letter ISO code.')
  .transform((value) => value.toUpperCase());

/** Currency that has a configured `currency_rates` row (the checkout whitelist). */
export const supportedCurrencySchema = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
  z.enum(SUPPORTED_CURRENCIES, { message: 'Unsupported currency.' }),
);

/** Integer that fits the Postgres `integer` columns used by catalog/procurement tables. */
export const int32Schema = z.number().int().min(0).max(MAX_INT32);

export function isSafeHttpsUrl(value: string): boolean {
  if (value.length === 0 || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSafeActionUrl(value: string): boolean {
  if (value.length === 0) return true;
  // Site-relative paths are what the product UI uses for notification targets.
  if (value.startsWith('/')) return !value.startsWith('//') && !/[\s\x00-\x1f\x7f]/.test(value);
  return isSafeHttpsUrl(value);
}

export function isValidCustomDomain(value: string): boolean {
  if (value.length === 0) return true;
  if (value.length > 253 || /[\s/\\:@?#]/.test(value)) return false;
  const labels = value.split('.');
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1] ?? '';
  if (!/[a-z]/i.test(tld)) return false;
  return labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

/** Empty, a single-slash site-relative path, or an https URL. */
export const actionUrlSchema = z
  .string()
  .trim()
  .max(240)
  .refine(isSafeActionUrl, { message: 'Action URL must be an https URL or a site-relative path.' });

/** Empty or https URL (used for stored document/logo links). */
export function optionalHttpsUrlSchema(maxLength: number) {
  return z
    .string()
    .trim()
    .max(maxLength)
    .refine((value) => value.length === 0 || isSafeHttpsUrl(value), { message: 'URL must use https.' });
}

/** Empty or a bare hostname (no scheme, port, path or credentials). */
export const customDomainSchema = z
  .string()
  .trim()
  .max(200)
  .refine(isValidCustomDomain, { message: 'Custom domain must be a bare hostname such as brand.example.com.' });

export function isAllowedStatusTransition(
  current: string,
  next: string,
  transitions: Record<string, readonly string[]>,
): boolean {
  if (current === next) return true;
  return transitions[current]?.includes(next) ?? false;
}

// Status machines for records whose status the commercial admin API mutates.
// Same-status PATCHes are treated as idempotent no-ops by isAllowedStatusTransition.
export const PURCHASE_ORDER_TRANSITIONS: Record<string, readonly string[]> = {
  received: ['approved', 'paid', 'cancelled'],
  approved: ['paid', 'cancelled'],
  paid: [],
  cancelled: [],
};

export const WORKSPACE_LICENSE_TRANSITIONS: Record<string, readonly string[]> = {
  active: ['suspended', 'expired'],
  suspended: ['active', 'expired'],
  expired: [],
};

export const WHITE_LABEL_LICENSE_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ['active', 'rejected'],
  active: ['suspended', 'rejected'],
  suspended: ['active', 'rejected'],
  rejected: [],
};

export const CONTRACT_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ['active', 'cancelled'],
  active: ['expired', 'cancelled'],
  expired: ['active', 'cancelled'],
  cancelled: [],
};

export const MARKETPLACE_PURCHASE_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ['active'],
  active: ['fulfilled', 'refunded'],
  fulfilled: ['refunded'],
  refunded: [],
};

// Sandbox platform_admin personas may preview the console, but their requests are not
// real operator sessions. Some catalog tables are RLS `public_access` (USING true), so
// tenant scoping alone would let a persona write them: refuse every platform write.
export function rejectSandboxPlatformWrite(
  req: AuthedRequest,
  res: { status: (code: number) => { json: (body: unknown) => void } },
): boolean {
  if (req.actor?.isSandbox) {
    res.status(403).json({ error: 'Sandbox preview is read-only for platform administration.', code: 'SANDBOX_READ_ONLY' });
    return false;
  }
  return true;
}

export function invalidTransitionBody(current: string, next: string): { error: string; code: string; current: string; requested: string } {
  return {
    error: `Cannot change status from ${current} to ${next}.`,
    code: 'INVALID_STATE_TRANSITION',
    current,
    requested: next,
  };
}

async function organizationExists(organizationId: string): Promise<boolean> {
  const [row] = await db.select({ id: s.organizations.id }).from(s.organizations).where(eq(s.organizations.id, organizationId)).limit(1);
  return Boolean(row);
}

async function contractInOrganization(contractId: string, organizationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: s.enterpriseContracts.id })
    .from(s.enterpriseContracts)
    .where(and(eq(s.enterpriseContracts.id, contractId), eq(s.enterpriseContracts.organizationId, organizationId)))
    .limit(1);
  return Boolean(row);
}

async function costCenterInOrganization(costCenterId: string, organizationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: s.costCenters.id })
    .from(s.costCenters)
    .where(and(eq(s.costCenters.id, costCenterId), eq(s.costCenters.organizationId, organizationId)))
    .limit(1);
  return Boolean(row);
}

async function activeOrganizationMember(organizationId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ userId: s.organizationMembers.userId })
    .from(s.organizationMembers)
    .where(
      and(
        eq(s.organizationMembers.organizationId, organizationId),
        eq(s.organizationMembers.userId, userId),
        eq(s.organizationMembers.status, 'active'),
      ),
    )
    .limit(1);
  return Boolean(row);
}

type ContractFeature = { featureKey: string; enabled?: boolean; limitValue?: number | null; unit?: string };
type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Feature overrides persisted in `enterprise_contracts.metadata.features`. */
export function contractFeatures(metadata: Record<string, unknown> | null | undefined): ContractFeature[] {
  const raw = metadata && Array.isArray(metadata['features']) ? metadata['features'] : [];
  const features: ContractFeature[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record['featureKey'] !== 'string' || record['featureKey'].length === 0 || record['featureKey'].length > 80) continue;
    features.push({
      featureKey: record['featureKey'],
      enabled: typeof record['enabled'] === 'boolean' ? record['enabled'] : undefined,
      limitValue: typeof record['limitValue'] === 'number' && Number.isSafeInteger(record['limitValue']) ? record['limitValue'] : null,
      unit: typeof record['unit'] === 'string' ? record['unit'].slice(0, 40) : undefined,
    });
  }
  return features.slice(0, 100);
}

/**
 * Apply an activated enterprise contract: switch the workspace subscription to the
 * enterprise plan and replace the contract-sourced entitlements. Runs inside the
 * caller's transaction so the contract status and its entitlements cannot diverge.
 */
async function activateEnterpriseContract(
  tx: DbTransaction,
  contract: typeof s.enterpriseContracts.$inferSelect,
  features: ContractFeature[],
  actorUserId: string,
): Promise<void> {
  const [enterpriseVersion] = await tx.select().from(s.planVersions).where(eq(s.planVersions.planKey, 'enterprise')).orderBy(desc(s.planVersions.version)).limit(1);
  const monthly = contract.billingCycle === 'annual' ? Math.round(contract.customPriceMinor / 100 / 12) : Math.round(contract.customPriceMinor / 100);
  const [previousSubscription] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, contract.organizationId)).limit(1).for('update');
  const [updatedSubscription] = await tx.update(s.subscriptions).set({
    planKey: 'enterprise',
    planName: 'Enterprise',
    planVersionId: enterpriseVersion?.id ?? null,
    billingCycle: contract.billingCycle,
    currency: contract.currency,
    monthlyPriceUsd: monthly,
    status: 'active',
    renewsAt: contract.endAt,
    updatedAt: new Date(),
  }).where(eq(s.subscriptions.organizationId, contract.organizationId)).returning();
  if (updatedSubscription) {
    await recordSubscriptionMovement(tx, {
      previous: previousSubscription ?? null,
      next: updatedSubscription,
      sourceReference: `enterprise-contract:${contract.contractNumber}`,
      occurredAt: new Date(),
    });
  }
  // Reactivation (expired -> active) must not stack duplicate entitlement rows.
  const reason = `Enterprise contract ${contract.contractNumber}`;
  await tx.delete(s.entitlements).where(
    and(eq(s.entitlements.organizationId, contract.organizationId), eq(s.entitlements.source, 'contract'), eq(s.entitlements.reason, reason)),
  );
  for (const feature of features) {
    await tx.insert(s.entitlements).values({
      id: `entf_${crypto.randomBytes(8).toString('hex')}`,
      organizationId: contract.organizationId,
      featureKey: feature.featureKey,
      enabled: feature.enabled ?? true,
      limitValue: feature.limitValue ?? null,
      source: 'contract',
      effectiveFrom: contract.startAt,
      effectiveTo: contract.endAt,
      createdBy: actorUserId,
      reason,
    });
  }
}

export function createCommercialAdminRouter(): Router {
  const router = createSafeRouter();

  router.get('/platform/commercial/overview', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        const actor = req.actor!;
        const page = parsePageQuery(req.query, { defaultLimit: 50, maxLimit: 200 });
        if (!page.ok) {
          res.status(400).json({ error: page.error });
          return;
        }
        const [
          plans, versions, subs, invoices, wallets, dunning, ledger, webhooks, packages, taxes, coupons, adjustments,
          enterpriseContracts, partners, marketplaceListings, partnerCommissions, partnerPayouts, marketplacePurchases,
          addons, paymentMethods, subscriptionItems, promotionRedemptions, creditAllocations, purchaseOrders,
          costCenters, spendingApprovals, workspaceLicenses, whiteLabelLicenses, acquisitionCosts, pricingRules,
          currencies, cancellationEvents, lifecycleCampaigns, referralEvents, addOnPurchases, financeResolutions, autoTopupAttempts, reconciliationRuns,
        ] = await Promise.all([
          db.select().from(s.plans).orderBy(s.plans.sortOrder),
          db.select().from(s.planVersions).orderBy(desc(s.planVersions.createdAt)),
          db.select().from(s.subscriptions).orderBy(desc(s.subscriptions.updatedAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.invoices).orderBy(desc(s.invoices.issuedAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.creditWallets).orderBy(asc(s.creditWallets.organizationId)).limit(page.limit).offset(page.offset),
          db.select().from(s.dunningAttempts).orderBy(desc(s.dunningAttempts.scheduledAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.financialLedgerEntries).orderBy(desc(s.financialLedgerEntries.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.webhookEvents).orderBy(desc(s.webhookEvents.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.creditPackages).orderBy(s.creditPackages.sortOrder),
          db.select().from(s.taxConfigurations).orderBy(desc(s.taxConfigurations.effectiveFrom)),
          db.select().from(s.promoCodes).orderBy(desc(s.promoCodes.createdAt)),
          db.select().from(s.billingAdjustments).orderBy(desc(s.billingAdjustments.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.enterpriseContracts).orderBy(desc(s.enterpriseContracts.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.partnerAccounts).orderBy(desc(s.partnerAccounts.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.marketplaceListings).orderBy(desc(s.marketplaceListings.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.partnerCommissions).orderBy(desc(s.partnerCommissions.accruedAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.partnerPayouts).orderBy(desc(s.partnerPayouts.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.marketplacePurchases).orderBy(desc(s.marketplacePurchases.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.addOns).orderBy(s.addOns.sortOrder),
          db.select({
            id: s.paymentMethods.id,
            organizationId: s.paymentMethods.organizationId,
            provider: s.paymentMethods.provider,
            brand: s.paymentMethods.brand,
            last4: s.paymentMethods.last4,
            expMonth: s.paymentMethods.expMonth,
            expYear: s.paymentMethods.expYear,
            isDefault: s.paymentMethods.isDefault,
            status: s.paymentMethods.status,
            createdAt: s.paymentMethods.createdAt,
          }).from(s.paymentMethods).orderBy(desc(s.paymentMethods.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.subscriptionItems).orderBy(desc(s.subscriptionItems.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.promotionRedemptions).orderBy(desc(s.promotionRedemptions.redeemedAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.creditAllocations).orderBy(desc(s.creditAllocations.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.purchaseOrders).orderBy(desc(s.purchaseOrders.receivedAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.costCenters).orderBy(desc(s.costCenters.name)).limit(page.limit).offset(page.offset),
          db.select().from(s.spendingApprovals).orderBy(desc(s.spendingApprovals.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.workspaceLicenses).orderBy(desc(s.workspaceLicenses.startsAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.whiteLabelLicenses).orderBy(desc(s.whiteLabelLicenses.brandName)).limit(page.limit).offset(page.offset),
          db.select().from(s.acquisitionCosts).orderBy(desc(s.acquisitionCosts.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.pricingRules).orderBy(desc(s.pricingRules.effectiveFrom)).limit(page.limit).offset(page.offset),
          db.select().from(s.currencyRates).orderBy(s.currencyRates.currency),
          db.select().from(s.cancellationEvents).orderBy(desc(s.cancellationEvents.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.lifecycleCampaigns).orderBy(desc(s.lifecycleCampaigns.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.referralEvents).orderBy(desc(s.referralEvents.occurredAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.addOnPurchases).orderBy(desc(s.addOnPurchases.startsAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.financeResolutionRequests).orderBy(desc(s.financeResolutionRequests.requestedAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.creditAutoTopupAttempts).orderBy(desc(s.creditAutoTopupAttempts.createdAt)).limit(page.limit).offset(page.offset),
          db.select().from(s.providerReconciliationRuns).orderBy(desc(s.providerReconciliationRuns.reconciledAt)).limit(20),
        ]);
        const publicPlans = await listPublicPlans();
        res.json({
          plans,
          versions,
          publicPlans,
          subscriptions: subs,
          invoices,
          wallets,
          dunning,
          ledger,
          webhooks,
          creditPackages: packages,
          taxConfigurations: taxes,
          coupons,
          adjustments,
          financeResolutions,
          autoTopupAttempts,
          reconciliationRuns,
          enterpriseContracts,
          partners,
          marketplaceListings,
          partnerCommissions,
          partnerPayouts,
          marketplacePurchases,
          addons,
          paymentMethods,
          subscriptionItems,
          promotionRedemptions,
          creditAllocations,
          purchaseOrders,
          costCenters,
          spendingApprovals,
          workspaceLicenses,
          whiteLabelLicenses,
          acquisitionCosts,
          pricingRules,
          currencies,
          cancellationEvents,
          lifecycleCampaigns,
          referralEvents,
          addOnPurchases,
          provider: { paystackConfigured: isPaystackConfigured(), paystackMode: getPaystackMode() },
          actor: { id: actor.userId, displayName: actor.displayName },
          pagination: { limit: page.limit, offset: page.offset },
        });
      } catch (err) {
        console.error('GET /platform/commercial/overview failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to load commercial overview.' });
      }
    });
  });

  router.patch('/platform/commercial/plans/:key', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const key = String(req.params.key || '');
        if (!['free', 'professional', 'team', 'network', 'enterprise'].includes(key)) {
          res.status(400).json({ error: 'Unknown plan key.' });
          return;
        }
        const parsed = z.object({
          name: z.string().min(2).max(80).optional(),
          description: z.string().max(400).optional(),
          isPublic: z.boolean().optional(),
          active: z.boolean().optional(),
        }).refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one plan field to update.' }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid plan update.' });
          return;
        }
        const [plan] = await db
          .update(s.plans)
          .set({
            ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
            ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
            ...(parsed.data.isPublic !== undefined ? { isPublic: parsed.data.isPublic } : {}),
            ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
          })
          .where(eq(s.plans.key, key))
          .returning();
        if (!plan) {
          res.status(404).json({ error: 'Plan not found.' });
          return;
        }
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.plan_updated',
          resourceType: 'plan',
          resourceId: key,
          summary: `Updated plan ${key}: ${JSON.stringify(parsed.data)}`,
          correlationId: req.correlationId,
        });
        res.json({ plan });
      } catch (err) {
        console.error('PATCH /platform/commercial/plans/:key failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to update plan.' });
      }
    });
  });

  router.post('/platform/commercial/plans/:key/versions', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const key = String(req.params.key || '');
        const parsed = z.object({
          planKey: z.enum(['free', 'professional', 'team', 'network', 'enterprise']).optional(),
          monthlyPriceUsd: z.number().int().min(0).max(MAX_INT32).nullable(),
          annualDiscountPercent: z.number().int().min(0).max(90).default(20),
          includedSeats: z.number().int().min(1).max(10000),
          extraSeatMonthlyUsd: z.number().int().min(0).max(MAX_INT32),
          maxExtraSeats: z.number().int().min(0).max(10000),
          trialDays: z.number().int().min(0).max(90).default(0),
          features: z.array(z.object({
            featureKey: z.string().min(1).max(80),
            enabled: z.boolean().optional(),
            limitValue: z.number().int().nullable().optional(),
            unit: z.string().max(40).optional(),
          })).max(100).default([]),
          reason: z.string().min(3).max(400),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid plan version.' });
          return;
        }
        const planKey = parsed.data.planKey ?? key;
        if (parsed.data.planKey && parsed.data.planKey !== key) {
          res.status(400).json({ error: 'Plan key in body must match the route plan key.' });
          return;
        }
        if (!['free', 'professional', 'team', 'network', 'enterprise'].includes(planKey)) {
          res.status(400).json({ error: 'Unknown plan key.' });
          return;
        }
        const { planKey: _ignoredPlanKey, reason: _ignoredReason, ...versionInput } = parsed.data;
        const version = await createPlanVersion({
          planKey: planKey as 'free' | 'professional' | 'team' | 'network' | 'enterprise',
          ...versionInput,
        });
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.plan_version_created',
          resourceType: 'plan_version',
          resourceId: version.id,
          summary: `Created ${key} v${version.version}: ${parsed.data.reason}`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ version });
      } catch (err) {
        console.error('POST /platform/commercial/plans/:key/versions failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to create plan version.' });
      }
    });
  });

  router.post('/platform/commercial/credit-grants', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({
          organizationId: z.string().min(1),
          category: z.enum(['promotional', 'granted', 'purchased']),
          amount: z.number().int().positive(),
          reason: z.string().min(3).max(400),
          expiresAt: z.string().datetime().optional().nullable(),
          idempotencyKey: z.string().min(8).max(120),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credit grant.' });
          return;
        }
        const tx = await grantCredits({
          organizationId: parsed.data.organizationId,
          category: parsed.data.category,
          amount: parsed.data.amount,
          reason: parsed.data.reason,
          expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
          idempotencyKey: parsed.data.idempotencyKey,
          actor: actor.userId,
          kind: 'grant',
        });
        await appendAuditEvent({
          organizationId: parsed.data.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.credits_granted',
          resourceType: 'credit_wallet',
          resourceId: parsed.data.organizationId,
          summary: `Granted ${parsed.data.amount} ${parsed.data.category} credits: ${parsed.data.reason}`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ transaction: tx });
      } catch (err) {
        console.error('POST /platform/commercial/credit-grants failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to grant credits.' });
      }
    });
  });

  router.post('/platform/commercial/invoices/:id/refund', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const invoiceId = String(req.params.id || '');
        const parsed = z.object({
          amountMinor: z.number().int().positive().optional(),
          reason: z.string().min(3).max(400),
          idempotencyKey: z.string().min(8).max(120).optional(),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid refund request.' });
          return;
        }
        const suppliedKey = parsed.data.idempotencyKey || (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : '');
        const keyCheck = z.string().min(8).max(120).safeParse(suppliedKey);
        if (!keyCheck.success) {
          res.status(400).json({ error: 'An Idempotency-Key header or idempotencyKey field (8–120 characters) is required for refunds.' });
          return;
        }
        const [invoice] = await db.select().from(s.invoices).where(eq(s.invoices.id, invoiceId)).limit(1);
        if (!invoice) {
          res.status(404).json({ error: 'Invoice not found.' });
          return;
        }
        const result = await requestRefund({
          organizationId: invoice.organizationId,
          invoiceId,
          amountMinor: parsed.data.amountMinor,
          reason: parsed.data.reason,
          idempotencyKey: keyCheck.data,
          actor: actor.userId,
          isDemo: invoice.isDemo,
        });
        if (!result.ok) {
          res.status(result.status).json({ error: result.message || 'Refund failed.' });
          return;
        }
        await appendAuditEvent({
          organizationId: invoice.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.refund_requested',
          resourceType: 'invoice',
          resourceId: invoiceId,
          summary: `Admin refund requested: ${parsed.data.reason}`,
          correlationId: req.correlationId,
        });
        res.status(result.status).json({ ok: true, adjustmentId: result.adjustmentId, message: result.message });
      } catch (err) {
        console.error('POST /platform/commercial/invoices/:id/refund failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to request refund.' });
      }
    });
  });

  router.post('/platform/commercial/invoices/:id/credit-notes', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const invoiceId = String(req.params.id || '');
        const parsed = z.object({
          amountMinor: z.number().int().positive().max(MAX_INT32),
          reason: z.string().min(3).max(400),
          allocationPolicy: z.enum(['standard', 'goodwill']).default('standard'),
          sourceRef: z.string().trim().min(8).max(120).optional(),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credit note request.' });
          return;
        }
        const suppliedKey = parsed.data.sourceRef || (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : '');
        const keyCheck = z.string().min(8).max(120).safeParse(suppliedKey);
        if (!keyCheck.success) {
          res.status(400).json({ error: 'An Idempotency-Key header or sourceRef field (8–120 characters) is required for credit notes.' });
          return;
        }
        const sourceRef = parsed.data.sourceRef || `admin-credit:${keyCheck.data}`;
        const [invoice] = await db.select().from(s.invoices).where(eq(s.invoices.id, invoiceId)).limit(1);
        if (!invoice) {
          res.status(404).json({ error: 'Invoice not found.' });
          return;
        }
        const creditNote = await issueCreditNote({
          invoiceId,
          amountMinor: parsed.data.amountMinor,
          reason: parsed.data.reason,
          actor: actor.userId,
          sourceRef,
          allocationPolicy: parsed.data.allocationPolicy,
        });
        await appendAuditEvent({
          organizationId: invoice.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.credit_note_issued',
          resourceType: 'invoice',
          resourceId: invoiceId,
          summary: `Credit note ${creditNote.number} issued (${parsed.data.allocationPolicy}, ${creditNote.amountMinor} ${creditNote.currency}): ${parsed.data.reason}`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ creditNote });
      } catch (err) {
        console.error('POST /platform/commercial/invoices/:id/credit-notes failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: err instanceof Error ? err.message.slice(0, 240) : 'Unable to issue credit note.' });
      }
    });
  });

  router.post('/platform/commercial/finance-resolutions', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        if (!actor.userId) {
          res.status(403).json({ error: 'A signed-in platform administrator account is required.', code: 'ACTOR_REQUIRED' });
          return;
        }
        const parsed = z.object({
          billingAdjustmentId: z.string().min(1).max(256),
          action: z.enum(['confirm_refund', 'release_reservation']),
          providerObjectId: z.string().max(200).optional(),
          evidenceRef: z.string().trim().min(3).max(400),
          reason: z.string().trim().min(3).max(400),
          idempotencyKey: z.string().min(8).max(120),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid finance resolution request.' });
          return;
        }
        const request = await requestFinanceResolution({
          billingAdjustmentId: parsed.data.billingAdjustmentId,
          action: parsed.data.action,
          providerObjectId: parsed.data.providerObjectId,
          evidenceRef: parsed.data.evidenceRef,
          reason: parsed.data.reason,
          idempotencyKey: parsed.data.idempotencyKey,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
        });
        await appendAuditEvent({
          organizationId: request.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.finance_resolution_requested',
          resourceType: 'finance_resolution',
          resourceId: request.id,
          summary: `Requested finance resolution (${request.action}) for adjustment ${request.billingAdjustmentId}; evidence ${request.evidenceRef}.`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ request });
      } catch (err) {
        if (err instanceof FinanceResolutionError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        console.error('POST /platform/commercial/finance-resolutions failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to create finance resolution request.' });
      }
    });
  });

  router.post('/platform/commercial/finance-resolutions/:id/decision', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        if (!actor.userId) {
          res.status(403).json({ error: 'A signed-in platform administrator account is required.', code: 'ACTOR_REQUIRED' });
          return;
        }
        const requestId = String(req.params.id || '').trim();
        const parsed = z.object({
          decision: z.enum(['approve', 'reject']),
          note: z.string().trim().min(3).max(400),
        }).safeParse(req.body);
        if (!requestId || requestId.length > 256 || !parsed.success) {
          res.status(400).json({ error: parsed.success ? 'Invalid finance resolution identifier.' : (parsed.error.issues[0]?.message || 'Invalid decision.') });
          return;
        }
        const result = await decideFinanceResolution({
          requestId,
          decision: parsed.data.decision,
          note: parsed.data.note,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
        });
        await appendAuditEvent({
          organizationId: result.request.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: `commercial.finance_resolution_${result.request.status}`,
          resourceType: 'finance_resolution',
          resourceId: result.request.id,
          summary: `${result.request.status === 'approved' ? 'Approved' : 'Rejected'} finance resolution for adjustment ${result.request.billingAdjustmentId}; note: ${parsed.data.note}`,
          correlationId: req.correlationId,
        });
        res.json({ request: result.request, revokedAfterFullRecovery: result.revokedAfterFullRecovery });
      } catch (err) {
        if (err instanceof FinanceResolutionError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        console.error('POST /platform/commercial/finance-resolutions/:id/decision failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to decide finance resolution request.' });
      }
    });
  });

  router.post('/platform/commercial/auto-topup/attempts/:id/resolve', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({
          action: z.enum(['confirm_succeeded', 'confirm_failed']),
          evidenceRef: z.string().trim().min(3).max(400),
          note: z.string().trim().min(3).max(400),
          providerFeeMinor: z.number().int().min(0).optional(),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid auto top-up resolution.' });
          return;
        }
        const result = await resolveAutoTopupAttempt({
          attemptId: String(req.params.id || ''),
          action: parsed.data.action,
          evidenceRef: parsed.data.evidenceRef,
          note: parsed.data.note,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          providerFeeMinor: parsed.data.providerFeeMinor,
        });
        await appendAuditEvent({
          organizationId: result.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: `commercial.auto_topup_${parsed.data.action}`,
          resourceType: 'credit_auto_topup_attempt',
          resourceId: result.id,
          summary: `Finance resolved auto top-up attempt ${result.reference} as ${result.status}; evidence ${parsed.data.evidenceRef}. ${parsed.data.note}`,
          correlationId: req.correlationId,
        });
        res.json({ attempt: result });
      } catch (err) {
        if (err instanceof AutoTopupResolutionError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        console.error('POST /platform/commercial/auto-topup/attempts/:id/resolve failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to resolve auto top-up attempt.' });
      }
    });
  });

  router.put('/platform/commercial/tax/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const parsed = z.object({
          countryCode: z.string().min(2).max(2),
          region: z.string().max(80).default(''),
          taxName: z.string().min(2).max(80),
          ratePercent: z.number().min(0).max(100),
          inclusive: z.boolean().default(false),
          active: z.boolean().default(true),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tax configuration.' });
          return;
        }
        const id = String(req.params.id || `tax_${parsed.data.countryCode.toLowerCase()}_${parsed.data.region || 'default'}`);
        const [saved] = await db
          .insert(s.taxConfigurations)
          .values({
            id,
            countryCode: parsed.data.countryCode.toUpperCase(),
            region: parsed.data.region,
            taxName: parsed.data.taxName,
            ratePercent: String(parsed.data.ratePercent),
            inclusive: parsed.data.inclusive,
            active: parsed.data.active,
          })
          .onConflictDoUpdate({
            target: s.taxConfigurations.id,
            set: {
              countryCode: parsed.data.countryCode.toUpperCase(),
              region: parsed.data.region,
              taxName: parsed.data.taxName,
              ratePercent: String(parsed.data.ratePercent),
              inclusive: parsed.data.inclusive,
              active: parsed.data.active,
            },
          })
          .returning();
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.tax_configuration_saved',
          resourceType: 'tax_configuration',
          resourceId: id,
          summary: `Saved ${parsed.data.taxName} ${parsed.data.ratePercent}% for ${parsed.data.countryCode}`,
          correlationId: req.correlationId,
        });
        res.json({ taxConfiguration: saved });
      } catch (err) {
        console.error('PUT /platform/commercial/tax/:id failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to save tax configuration.' });
      }
    });
  });

  router.post('/platform/commercial/coupons', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const parsed = z.object({
          code: z.string().min(3).max(40),
          description: z.string().min(3).max(200),
          discountPercent: z.number().int().min(1).max(90),
          maxRedemptions: z.number().int().min(1).max(100000).default(100),
          expiresAt: z.string().datetime().optional().nullable(),
          appliesToPlanKeys: z.array(z.string()).default([]),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid coupon.' });
          return;
        }
        const [coupon] = await db
          .insert(s.promoCodes)
          .values({
            id: `promo_${crypto.randomBytes(6).toString('hex')}`,
            code: parsed.data.code.trim().toUpperCase(),
            description: parsed.data.description,
            discountPercent: parsed.data.discountPercent,
            active: true,
            maxRedemptions: parsed.data.maxRedemptions,
            appliesToPlanKeys: parsed.data.appliesToPlanKeys,
            expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
          })
          .returning();
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.coupon_created',
          resourceType: 'promo_code',
          resourceId: coupon.id,
          summary: `Created coupon ${coupon.code} (${coupon.discountPercent}%).`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ coupon });
      } catch (err) {
        console.error('POST /platform/commercial/coupons failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to create coupon.' });
      }
    });
  });

  router.post('/platform/commercial/contracts', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const parsed = z.object({
          organizationId: z.string().min(1),
          startAt: z.string().datetime(),
          endAt: z.string().datetime(),
          billingCycle: z.enum(['monthly', 'annual']).default('annual'),
          currency: currencyCodeSchema.default('USD'),
          customPriceMinor: z.number().int().min(0),
          paymentTermsDays: z.number().int().min(0).max(180).default(30),
          purchaseOrderRef: z.string().max(120).default(''),
          activate: z.boolean().default(false),
          features: z.array(z.object({ featureKey: z.string().min(1).max(80), enabled: z.boolean().optional(), limitValue: z.number().int().nullable().optional(), unit: z.string().max(40).optional() })).max(100).default([]),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid enterprise contract.' });
          return;
        }
        if (new Date(parsed.data.endAt).getTime() <= new Date(parsed.data.startAt).getTime()) {
          res.status(400).json({ error: 'Contract end must be after its start.' });
          return;
        }
        if (!(await organizationExists(parsed.data.organizationId))) {
          res.status(400).json({ error: 'Organization not found.' });
          return;
        }
        const contractNumber = `ENT-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const [contract] = await db.transaction(async (tx) => {
          const [created] = await tx.insert(s.enterpriseContracts).values({
            id: `ent_${crypto.randomBytes(8).toString('hex')}`,
            organizationId: parsed.data.organizationId,
            contractNumber,
            status: parsed.data.activate ? 'active' : 'draft',
            startAt: new Date(parsed.data.startAt),
            endAt: new Date(parsed.data.endAt),
            billingCycle: parsed.data.billingCycle,
            currency: parsed.data.currency.toUpperCase(),
            customPriceMinor: parsed.data.customPriceMinor,
            paymentTermsDays: parsed.data.paymentTermsDays,
            purchaseOrderRef: parsed.data.purchaseOrderRef,
            // Persist overrides so a draft contract can be activated later via PATCH.
            metadata: { features: parsed.data.features },
          }).returning();
          if (parsed.data.activate) {
            await activateEnterpriseContract(tx, created, parsed.data.features, actor.userId);
          }
          return [created] as const;
        });
        await appendAuditEvent({
          organizationId: parsed.data.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.enterprise_contract_created',
          resourceType: 'enterprise_contract',
          resourceId: contract.id,
          summary: `Created enterprise contract ${contractNumber} (${contract.status}).`,
          correlationId: req.correlationId,
        });
        if (parsed.data.activate) {
          await appendAuditEvent({
            organizationId: parsed.data.organizationId,
            actorUserId: actor.userId,
            actorLabel: actor.displayName,
            action: 'commercial.enterprise_contract_activated',
            resourceType: 'enterprise_contract',
            resourceId: contract.id,
            summary: `Activated enterprise contract ${contractNumber}.`,
            correlationId: req.correlationId,
          });
        }
        res.status(201).json({ contract });
      } catch (err) {
        console.error('POST /platform/commercial/contracts failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to create contract.' });
      }
    });
  });

  router.post('/platform/commercial/partners', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({
          name: z.string().min(2).max(160),
          type: z.enum(['referral', 'reseller', 'integration']).default('referral'),
          commissionPercent: z.number().int().min(0).max(80).default(0),
          payoutTerms: z.string().max(240).default(''),
          organizationId: z.string().optional().nullable(),
          referralCode: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{2,39}$/, 'Referral codes are 3-40 letters, digits, hyphens or underscores.').optional(),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid partner.' });
          return;
        }
        if (parsed.data.organizationId && !(await organizationExists(parsed.data.organizationId))) {
          res.status(400).json({ error: 'Organization not found.' });
          return;
        }
        const referralCode = (parsed.data.referralCode || `PARTNER-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).toUpperCase();
        const [codeInUse] = await db.select({ id: s.partnerAccounts.id }).from(s.partnerAccounts).where(eq(s.partnerAccounts.referralCode, referralCode)).limit(1);
        if (codeInUse) {
          res.status(409).json({ error: 'Referral code is already in use.', code: 'REFERRAL_CODE_TAKEN' });
          return;
        }
        const [partner] = await db.insert(s.partnerAccounts).values({
          id: `partner_${crypto.randomBytes(8).toString('hex')}`,
          name: parsed.data.name,
          type: parsed.data.type,
          commissionPercent: parsed.data.commissionPercent,
          payoutTerms: parsed.data.payoutTerms,
          organizationId: parsed.data.organizationId ?? null,
          referralCode,
        }).returning();
        await appendAuditEvent({
          organizationId: partner.organizationId ?? actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.partner_created',
          resourceType: 'partner_account',
          resourceId: partner.id,
          summary: `Created ${partner.type} partner ${partner.name} (${partner.commissionPercent}%).`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ partner });
      } catch (err) {
        console.error('POST /platform/commercial/partners failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to create partner.' });
      }
    });
  });

  router.post('/platform/commercial/marketplace/listings', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const parsed = z.object({
          providerKey: z.string().min(2).max(80),
          name: z.string().min(2).max(160),
          description: z.string().max(1000).default(''),
          pricingModel: z.literal('one_time').default('one_time'),
          priceMinor: z.number().int().min(1, 'Marketplace listings must have a positive price.'),
          currency: supportedCurrencySchema.default('USD'),
          fulfilmentMode: z.enum(['manual', 'entitlement', 'connector']).default('manual'),
          fulfilmentFeatureKey: z.string().trim().max(80).optional(),
          fulfilmentAdapterKey: z.string().trim().max(64).optional(),
          // Listings always start pending; approval is a separate step-up action.
          status: z.literal('pending').optional(),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid marketplace listing.' });
          return;
        }
        if (parsed.data.fulfilmentMode === 'entitlement' && !isMarketplaceGrantableFeatureKey(parsed.data.fulfilmentFeatureKey || '')) {
          res.status(400).json({ error: 'Automatic fulfilment must grant a known plan feature.' });
          return;
        }
        if (parsed.data.fulfilmentMode === 'connector' && !isValidConnectorAdapterKey(parsed.data.fulfilmentAdapterKey || '')) {
          res.status(400).json({ error: 'Connector fulfilment requires a valid adapter key (registered by the deployment).' });
          return;
        }
        const [listing] = await db.insert(s.marketplaceListings).values({
          id: `listing_${crypto.randomBytes(8).toString('hex')}`,
          providerKey: parsed.data.providerKey,
          name: parsed.data.name,
          description: parsed.data.description,
          pricingModel: parsed.data.pricingModel,
          priceMinor: parsed.data.priceMinor,
          currency: parsed.data.currency.toUpperCase(),
          status: 'pending',
          fulfilmentMode: parsed.data.fulfilmentMode,
          fulfilmentFeatureKey: parsed.data.fulfilmentMode === 'entitlement' ? parsed.data.fulfilmentFeatureKey : null,
          fulfilmentAdapterKey: parsed.data.fulfilmentMode === 'connector' ? parsed.data.fulfilmentAdapterKey : null,
          approvedBy: null,
        }).returning();
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.marketplace_listing_created',
          resourceType: 'marketplace_listing',
          resourceId: listing.id,
          summary: `Created marketplace listing ${listing.name} (${listing.status}).`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ listing });
      } catch (err) {
        console.error('POST /platform/commercial/marketplace/listings failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to create listing.' });
      }
    });
  });

  router.post('/platform/commercial/partners/:id/commissions', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({ invoiceId: z.string().min(1) }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invoice ID is required.' });
          return;
        }
        const [partner] = await db.select().from(s.partnerAccounts).where(eq(s.partnerAccounts.id, String(req.params.id))).limit(1);
        const [invoice] = await db.select().from(s.invoices).where(eq(s.invoices.id, parsed.data.invoiceId)).limit(1);
        if (!partner || !invoice) {
          res.status(404).json({ error: 'Partner or invoice not found.' });
          return;
        }
        if (invoice.status !== 'paid') {
          res.status(400).json({ error: 'Commissions accrue only on verified paid invoices.' });
          return;
        }
        const [existing] = await db
          .select()
          .from(s.partnerCommissions)
          .where(and(eq(s.partnerCommissions.partnerId, partner.id), eq(s.partnerCommissions.invoiceId, invoice.id)))
          .limit(1);
        if (existing) {
          res.status(409).json({ error: 'Commission has already been accrued for this invoice.', code: 'COMMISSION_ALREADY_ACCRUED', commission: existing });
          return;
        }
        const amountMinor = Math.round((Number(invoice.amountPaidMinor || invoice.amountMinor) * partner.commissionPercent) / 100);
        // Deterministic id + unique (partner_id, invoice_id) index make accrual idempotent
        // even when two requests race past the existence check above.
        const commissionId = `pcomm_${crypto.createHash('sha256').update(`${partner.id}:${invoice.id}`).digest('hex').slice(0, 24)}`;
        const [commission] = await db.insert(s.partnerCommissions).values({
          id: commissionId,
          partnerId: partner.id,
          organizationId: invoice.organizationId,
          invoiceId: invoice.id,
          amountMinor,
          currency: invoice.currency,
          status: 'accrued',
        }).onConflictDoNothing().returning();
        if (!commission) {
          const [raced] = await db
            .select()
            .from(s.partnerCommissions)
            .where(and(eq(s.partnerCommissions.partnerId, partner.id), eq(s.partnerCommissions.invoiceId, invoice.id)))
            .limit(1);
          res.status(409).json({ error: 'Commission has already been accrued for this invoice.', code: 'COMMISSION_ALREADY_ACCRUED', commission: raced ?? null });
          return;
        }
        await appendAuditEvent({
          organizationId: invoice.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.partner_commission_accrued',
          resourceType: 'partner_commission',
          resourceId: commission.id,
          summary: `Accrued ${amountMinor} ${invoice.currency} commission for partner ${partner.name} on invoice ${invoice.invoiceNumber}.`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ commission });
      } catch (err) {
        console.error('POST /platform/commercial/partners/:id/commissions failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to accrue commission.' });
      }
    });
  });

  router.post('/platform/commercial/partners/:id/payouts', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({
          amountMinor: z.number().int().positive(),
          currency: supportedCurrencySchema.default('USD'),
          reference: z.string().min(2).max(120),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid partner payout.' });
          return;
        }
        const partnerId = String(req.params.id || '');
        // Serialize payouts per partner and cap the payout at the outstanding accrued
        // commission for the requested currency so a payout cannot exceed what is owed.
        const result = await db.transaction(async (tx) => {
          const [partner] = await tx
            .select()
            .from(s.partnerAccounts)
            .where(eq(s.partnerAccounts.id, partnerId))
            .limit(1)
            .for('update');
          if (!partner) return { kind: 'missing' as const };
          const [duplicate] = await tx
            .select({ id: s.partnerPayouts.id })
            .from(s.partnerPayouts)
            .where(and(eq(s.partnerPayouts.partnerId, partner.id), eq(s.partnerPayouts.reference, parsed.data.reference)))
            .limit(1);
          if (duplicate) return { kind: 'duplicate' as const };
          const [commissionTotals] = await tx
            .select({ total: sql<string>`coalesce(sum(${s.partnerCommissions.amountMinor}), 0)` })
            .from(s.partnerCommissions)
            .where(
              and(
                eq(s.partnerCommissions.partnerId, partner.id),
                eq(s.partnerCommissions.currency, parsed.data.currency),
                inArray(s.partnerCommissions.status, ['accrued', 'approved']),
              ),
            );
          const [payoutTotals] = await tx
            .select({ total: sql<string>`coalesce(sum(${s.partnerPayouts.amountMinor}), 0)` })
            .from(s.partnerPayouts)
            .where(
              and(
                eq(s.partnerPayouts.partnerId, partner.id),
                eq(s.partnerPayouts.currency, parsed.data.currency),
                inArray(s.partnerPayouts.status, ['pending', 'paid']),
              ),
            );
          const outstanding = Number(commissionTotals?.total ?? 0) - Number(payoutTotals?.total ?? 0);
          if (!Number.isFinite(outstanding) || parsed.data.amountMinor > outstanding) {
            return { kind: 'exceeds' as const, outstanding: Number.isFinite(outstanding) ? Math.max(0, outstanding) : 0 };
          }
          const [payout] = await tx.insert(s.partnerPayouts).values({
            id: `ppay_${crypto.randomBytes(8).toString('hex')}`,
            partnerId: partner.id,
            organizationId: partner.organizationId ?? null,
            amountMinor: parsed.data.amountMinor,
            currency: parsed.data.currency,
            status: 'paid',
            reference: parsed.data.reference,
            paidAt: new Date(),
          }).returning();
          return { kind: 'ok' as const, payout, partner };
        });
        if (result.kind === 'missing') {
          res.status(404).json({ error: 'Partner not found.' });
          return;
        }
        if (result.kind === 'duplicate') {
          res.status(409).json({ error: 'A payout with this reference already exists for the partner.', code: 'PAYOUT_REFERENCE_EXISTS' });
          return;
        }
        if (result.kind === 'exceeds') {
          res.status(409).json({
            error: 'Payout exceeds the partner\'s outstanding accrued commission for this currency.',
            code: 'PAYOUT_EXCEEDS_OUTSTANDING',
            outstandingMinor: result.outstanding,
          });
          return;
        }
        const { payout, partner } = result;
        await appendAuditEvent({
          organizationId: partner.organizationId ?? actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.partner_payout_recorded',
          resourceType: 'partner_payout',
          resourceId: payout.id,
          summary: `Recorded ${payout.amountMinor} ${payout.currency} payout to ${partner.name} (${payout.reference}).`,
          correlationId: req.correlationId,
        });
        res.status(201).json({ payout });
      } catch (err) {
        console.error('POST /platform/commercial/partners/:id/payouts failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to record payout.' });
      }
    });
  });

  router.post('/platform/commercial/marketplace/listings/:id/approve', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const listingId = String(req.params.id || '');
        const [existing] = await db.select().from(s.marketplaceListings).where(eq(s.marketplaceListings.id, listingId)).limit(1);
        if (!existing) {
          res.status(404).json({ error: 'Listing not found.' });
          return;
        }
        if (existing.status === 'approved') {
          res.json({ listing: existing });
          return;
        }
        if (existing.status !== 'pending') {
          res.status(409).json(invalidTransitionBody(existing.status, 'approved'));
          return;
        }
        const [listing] = await db
          .update(s.marketplaceListings)
          .set({ status: 'approved', approvedBy: actor.userId })
          .where(and(eq(s.marketplaceListings.id, listingId), eq(s.marketplaceListings.status, 'pending')))
          .returning();
        if (!listing) {
          res.status(409).json({ error: 'Listing status changed; refresh and retry.', code: 'STATE_CHANGED' });
          return;
        }
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.marketplace_listing_approved',
          resourceType: 'marketplace_listing',
          resourceId: listing.id,
          summary: `Approved marketplace listing ${listing.name}.`,
          correlationId: req.correlationId,
        });
        res.json({ listing });
      } catch (err) {
        console.error('POST /platform/commercial/marketplace/listings/:id/approve failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to approve listing.' });
      }
    });
  });

  router.post('/platform/commercial/addons', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const parsed = z.object({
          key: z.string().min(2).max(60).regex(/^[a-z0-9_]+$/),
          name: z.string().min(2).max(120),
          description: z.string().max(400).default(''),
          monthlyPriceUsd: int32Schema,
          active: z.boolean().default(true),
          sortOrder: int32Schema.default(0),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid add-on.' });
          return;
        }
        const d = parsed.data;
        const [addon] = await db.insert(s.addOns).values(d).onConflictDoUpdate({
          target: s.addOns.key,
          set: { name: d.name, description: d.description, monthlyPriceUsd: d.monthlyPriceUsd, active: d.active, sortOrder: d.sortOrder },
        }).returning();
        await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.addon_saved', resourceType: 'add_on', resourceId: addon.key, summary: `Saved add-on ${addon.name} ($${addon.monthlyPriceUsd}/mo).`, correlationId: req.correlationId });
        res.status(201).json({ addon });
      } catch (err) {
        console.error('POST /platform/commercial/addons failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to save add-on.' });
      }
    });
  });

  router.patch('/platform/commercial/addons/:key', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const key = String(req.params.key || '');
        const parsed = z.object({
          name: z.string().min(2).max(120).optional(),
          description: z.string().max(400).optional(),
          monthlyPriceUsd: int32Schema.optional(),
          active: z.boolean().optional(),
          sortOrder: int32Schema.optional(),
        }).refine((d) => Object.keys(d).length > 0).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid add-on update.' });
          return;
        }
        const [addon] = await db.update(s.addOns).set(parsed.data).where(eq(s.addOns.key, key)).returning();
        if (!addon) {
          res.status(404).json({ error: 'Add-on not found.' });
          return;
        }
        await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.addon_updated', resourceType: 'add_on', resourceId: key, summary: `Updated add-on ${key}.`, correlationId: req.correlationId });
        res.json({ addon });
      } catch (err) {
        console.error('PATCH /platform/commercial/addons/:key failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to update add-on.' });
      }
    });
  });

  router.post('/platform/commercial/credit-packages', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const parsed = z.object({
          id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/i, 'Invalid credit package id.').optional(),
          name: z.string().min(2).max(120),
          credits: z.number().int().positive().max(MAX_INT32),
          priceMinor: z.number().int().min(0),
          currency: supportedCurrencySchema.default('USD'),
          expiresInDays: z.number().int().positive().max(MAX_INT32).nullable().optional(),
          sortOrder: int32Schema.default(0),
          active: z.boolean().default(true),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credit package.' });
          return;
        }
        const d = parsed.data;
        const id = d.id ?? `cpkg_${crypto.randomBytes(4).toString('hex')}`;
        const [pkg] = await db.insert(s.creditPackages).values({
          id, name: d.name, credits: d.credits, priceMinor: d.priceMinor, currency: d.currency.toUpperCase(), expiresInDays: d.expiresInDays ?? null, sortOrder: d.sortOrder, active: d.active,
        }).onConflictDoUpdate({
          target: s.creditPackages.id,
          set: { name: d.name, credits: d.credits, priceMinor: d.priceMinor, currency: d.currency.toUpperCase(), expiresInDays: d.expiresInDays ?? null, sortOrder: d.sortOrder, active: d.active },
        }).returning();
        await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.credit_package_saved', resourceType: 'credit_package', resourceId: pkg.id, summary: `Saved credit package ${pkg.name}.`, correlationId: req.correlationId });
        res.status(201).json({ creditPackage: pkg });
      } catch (err) {
        console.error('POST /platform/commercial/credit-packages failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to save credit package.' });
      }
    });
  });

  router.patch('/platform/commercial/credit-packages/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const parsed = z.object({
          name: z.string().min(2).max(120).optional(),
          credits: z.number().int().positive().max(MAX_INT32).optional(),
          priceMinor: z.number().int().min(0).optional(),
          currency: supportedCurrencySchema.optional(),
          expiresInDays: z.number().int().positive().max(MAX_INT32).nullable().optional(),
          sortOrder: int32Schema.optional(),
          active: z.boolean().optional(),
        }).refine((d) => Object.keys(d).length > 0).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid credit package update.' });
          return;
        }
        const [pkg] = await db.update(s.creditPackages).set({ ...parsed.data, ...(parsed.data.currency ? { currency: parsed.data.currency.toUpperCase() } : {}) }).where(eq(s.creditPackages.id, String(req.params.id))).returning();
        if (!pkg) {
          res.status(404).json({ error: 'Credit package not found.' });
          return;
        }
        await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.credit_package_updated', resourceType: 'credit_package', resourceId: pkg.id, summary: `Updated credit package ${pkg.name}.`, correlationId: req.correlationId });
        res.json({ creditPackage: pkg });
      } catch (err) {
        console.error('PATCH /platform/commercial/credit-packages/:id failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to update credit package.' });
      }
    });
  });

  router.put('/platform/commercial/currencies/:code', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const code = String(req.params.code || '').toUpperCase();
        if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(code)) {
          res.status(400).json({ error: 'Unknown currency code.' });
          return;
        }
        const parsed = z.object({
          // numeric(18,8): keep the rate finite and inside the column's integer range.
          rateFromUsd: z.number().positive().max(9_999_999_999),
          minorFactor: z.number().int().min(1).max(1000),
          providerSupported: z.boolean(),
          active: z.boolean().default(true),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid currency configuration.' });
          return;
        }
        const d = parsed.data;
        const [currency] = await db.insert(s.currencyRates).values({ currency: code, rateFromUsd: String(d.rateFromUsd), minorFactor: d.minorFactor, providerSupported: d.providerSupported, active: d.active, updatedAt: new Date() }).onConflictDoUpdate({
          target: s.currencyRates.currency,
          set: { rateFromUsd: String(d.rateFromUsd), minorFactor: d.minorFactor, providerSupported: d.providerSupported, active: d.active, updatedAt: new Date() },
        }).returning();
        await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.currency_saved', resourceType: 'currency_rate', resourceId: code, summary: `Saved currency ${code} rate ${d.rateFromUsd}.`, correlationId: req.correlationId });
        res.json({ currency });
      } catch (err) {
        console.error('PUT /platform/commercial/currencies/:code failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to save currency.' });
      }
    });
  });

  router.get('/platform/commercial/pricing-rules', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        const rules = await db.select().from(s.pricingRules).orderBy(desc(s.pricingRules.effectiveFrom));
        res.json({ rules });
      } catch {
        res.status(500).json({ error: 'Unable to load pricing rules.' });
      }
    });
  });

  router.put('/platform/commercial/pricing-rules/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const id = String(req.params.id || '');
        if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{1,119}$/.test(id)) {
          res.status(400).json({ error: 'Invalid pricing rule id.' });
          return;
        }
        const parsed = z.object({
          scope: z.string().min(2).max(60),
          ruleKey: z.string().min(2).max(120),
          value: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/), z.unknown()).refine(
            (value) => {
              const keys = Object.keys(value);
              if (keys.length === 0 || keys.length > 40) return false;
              if (keys.some((key) => key === '__proto__' || key === 'constructor' || key === 'prototype')) return false;
              try {
                return JSON.stringify(value).length <= 4000;
              } catch {
                return false;
              }
            },
            { message: 'Pricing rule value must be a small JSON object.' },
          ),
          active: z.boolean().default(true),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid pricing rule.' });
          return;
        }
        const [rule] = await db.insert(s.pricingRules).values({ id, scope: parsed.data.scope, ruleKey: parsed.data.ruleKey, value: parsed.data.value, active: parsed.data.active, effectiveFrom: new Date(), updatedAt: new Date() }).onConflictDoUpdate({
          target: s.pricingRules.id,
          set: { scope: parsed.data.scope, ruleKey: parsed.data.ruleKey, value: parsed.data.value, active: parsed.data.active, effectiveFrom: new Date(), updatedAt: new Date() },
        }).returning();
        await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.pricing_rule_saved', resourceType: 'pricing_rule', resourceId: id, summary: `Saved pricing rule ${parsed.data.scope}/${parsed.data.ruleKey}.`, correlationId: req.correlationId });
        res.json({ rule });
      } catch (err) {
        console.error('PUT /platform/commercial/pricing-rules/:id failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to save pricing rule.' });
      }
    });
  });

  router.post('/platform/commercial/acquisition-costs', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({
          organizationId: z.string().nullable().optional(),
          channel: z.string().min(2).max(80),
          campaign: z.string().max(160).default(''),
          amountMinor: z.number().int().positive(),
          currency: supportedCurrencySchema.default('USD'),
          periodStart: z.string().datetime(),
          periodEnd: z.string().datetime(),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid acquisition cost.' });
          return;
        }
        if (new Date(parsed.data.periodEnd).getTime() < new Date(parsed.data.periodStart).getTime()) {
          res.status(400).json({ error: 'Acquisition cost period end must not precede its start.' });
          return;
        }
        if (parsed.data.organizationId && !(await organizationExists(parsed.data.organizationId))) {
          res.status(400).json({ error: 'Organization not found.' });
          return;
        }
        const [cost] = await db.insert(s.acquisitionCosts).values({
          id: `acq_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: parsed.data.organizationId ?? null,
          channel: parsed.data.channel,
          campaign: parsed.data.campaign,
          amountMinor: parsed.data.amountMinor,
          currency: parsed.data.currency.toUpperCase(),
          periodStart: new Date(parsed.data.periodStart),
          periodEnd: new Date(parsed.data.periodEnd),
        }).returning();
        await appendAuditEvent({ organizationId: cost.organizationId ?? actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.acquisition_cost_saved', resourceType: 'acquisition_cost', resourceId: cost.id, summary: `Recorded acquisition cost ${cost.channel} ${cost.currency} ${cost.amountMinor}.`, correlationId: req.correlationId });
        res.status(201).json({ acquisitionCost: cost });
      } catch (err) {
        console.error('POST /platform/commercial/acquisition-costs failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to record acquisition cost.' });
      }
    });
  });

  router.get('/platform/commercial/lifecycle-campaigns', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        const campaigns = await db.select().from(s.lifecycleCampaigns).orderBy(desc(s.lifecycleCampaigns.createdAt));
        res.json({ campaigns });
      } catch {
        res.status(500).json({ error: 'Unable to load lifecycle campaigns.' });
      }
    });
  });

  router.post('/platform/commercial/lifecycle-campaigns', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const parsed = z.object({
          name: z.string().min(2).max(160),
          trigger: z.enum(['trial_will_end', 'past_due', 'cancellation_scheduled', 'win_back_30d']),
          active: z.boolean().default(false),
          config: z.object({ title: z.string().min(2).max(160), body: z.string().min(2).max(2000), actionUrl: actionUrlSchema.optional() }),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid lifecycle campaign.' });
          return;
        }
        const [campaign] = await db.insert(s.lifecycleCampaigns).values({ id: `camp_${crypto.randomBytes(6).toString('hex')}`, name: parsed.data.name, trigger: parsed.data.trigger, active: parsed.data.active, config: parsed.data.config }).returning();
        await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.lifecycle_campaign_saved', resourceType: 'lifecycle_campaign', resourceId: campaign.id, summary: `Created lifecycle campaign ${campaign.name} (${campaign.trigger}).`, correlationId: req.correlationId });
        res.status(201).json({ campaign });
      } catch (err) {
        console.error('POST /platform/commercial/lifecycle-campaigns failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to create lifecycle campaign.' });
      }
    });
  });

  router.patch('/platform/commercial/lifecycle-campaigns/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        const actor = req.actor!;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const parsed = z.object({
          name: z.string().min(2).max(160).optional(),
          trigger: z.enum(['trial_will_end', 'past_due', 'cancellation_scheduled', 'win_back_30d']).optional(),
          active: z.boolean().optional(),
          config: z.object({ title: z.string().min(2).max(160), body: z.string().min(2).max(2000), actionUrl: actionUrlSchema.optional() }).optional(),
        }).refine((d) => Object.keys(d).length > 0).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid lifecycle campaign update.' });
          return;
        }
        const [campaign] = await db.update(s.lifecycleCampaigns).set(parsed.data).where(eq(s.lifecycleCampaigns.id, String(req.params.id))).returning();
        if (!campaign) {
          res.status(404).json({ error: 'Lifecycle campaign not found.' });
          return;
        }
        await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.lifecycle_campaign_updated', resourceType: 'lifecycle_campaign', resourceId: campaign.id, summary: `Updated lifecycle campaign ${campaign.name}.`, correlationId: req.correlationId });
        res.json({ campaign });
      } catch (err) {
        console.error('PATCH /platform/commercial/lifecycle-campaigns/:id failed:', err instanceof Error ? err.message : err);
        res.status(400).json({ error: 'Unable to update lifecycle campaign.' });
      }
    });
  });

  router.post('/platform/commercial/purchase-orders', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({
          organizationId: z.string().min(1),
          contractId: z.string().max(200).nullable().optional(),
          poNumber: z.string().trim().min(1).max(120),
          amountMinor: z.number().int().positive(),
          currency: supportedCurrencySchema.default('USD'),
          // Purchase orders always enter the ledger as received; later states are PATCH-only.
          status: z.literal('received').optional(),
        }).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid purchase order.' }); return; }
        if (!(await organizationExists(parsed.data.organizationId))) {
          res.status(400).json({ error: 'Organization not found.' });
          return;
        }
        if (parsed.data.contractId && !(await contractInOrganization(parsed.data.contractId, parsed.data.organizationId))) {
          res.status(400).json({ error: 'Contract not found in this organization.' });
          return;
        }
        const [duplicatePo] = await db
          .select({ id: s.purchaseOrders.id })
          .from(s.purchaseOrders)
          .where(and(eq(s.purchaseOrders.organizationId, parsed.data.organizationId), eq(s.purchaseOrders.poNumber, parsed.data.poNumber)))
          .limit(1);
        if (duplicatePo) {
          res.status(409).json({ error: 'A purchase order with this number already exists for the organization.', code: 'PO_NUMBER_EXISTS' });
          return;
        }
        const [po] = await db.insert(s.purchaseOrders).values({ id: `po_${crypto.randomBytes(6).toString('hex')}`, organizationId: parsed.data.organizationId, contractId: parsed.data.contractId ?? null, poNumber: parsed.data.poNumber, amountMinor: parsed.data.amountMinor, currency: parsed.data.currency, status: 'received' }).returning();
        await appendAuditEvent({ organizationId: po.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.purchase_order_saved', resourceType: 'purchase_order', resourceId: po.id, summary: `Recorded purchase order ${po.poNumber}.`, correlationId: req.correlationId });
        res.status(201).json({ purchaseOrder: po });
      } catch (err) { console.error('POST /platform/commercial/purchase-orders failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to save purchase order.' }); }
    });
  });

  router.patch('/platform/commercial/purchase-orders/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const id = String(req.params.id || '');
        const parsed = z.object({ status: z.enum(['received', 'approved', 'paid', 'cancelled']).optional(), poNumber: z.string().min(1).max(120).optional(), amountMinor: z.number().int().positive().optional() }).refine((d) => Object.keys(d).length > 0).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: 'Invalid purchase order update.' }); return; }
        const [existing] = await db.select().from(s.purchaseOrders).where(eq(s.purchaseOrders.id, id)).limit(1);
        if (!existing) { res.status(404).json({ error: 'Purchase order not found.' }); return; }
        if (parsed.data.status && !isAllowedStatusTransition(existing.status, parsed.data.status, PURCHASE_ORDER_TRANSITIONS)) {
          res.status(409).json(invalidTransitionBody(existing.status, parsed.data.status));
          return;
        }
        if ((existing.status === 'paid' || existing.status === 'cancelled') && (parsed.data.poNumber !== undefined || parsed.data.amountMinor !== undefined)) {
          res.status(409).json({ error: 'Paid or cancelled purchase orders are locked.', code: 'RECORD_LOCKED' });
          return;
        }
        const [po] = await db
          .update(s.purchaseOrders)
          .set({
            ...(parsed.data.status ? { status: parsed.data.status } : {}),
            ...(parsed.data.poNumber !== undefined ? { poNumber: parsed.data.poNumber } : {}),
            ...(parsed.data.amountMinor !== undefined ? { amountMinor: parsed.data.amountMinor } : {}),
          })
          .where(and(eq(s.purchaseOrders.id, id), eq(s.purchaseOrders.status, existing.status)))
          .returning();
        if (!po) { res.status(409).json({ error: 'Purchase order changed concurrently; refresh and retry.', code: 'STATE_CHANGED' }); return; }
        await appendAuditEvent({ organizationId: po.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.purchase_order_updated', resourceType: 'purchase_order', resourceId: po.id, summary: `Updated purchase order ${po.poNumber}.`, correlationId: req.correlationId });
        res.json({ purchaseOrder: po });
      } catch (err) { console.error('PATCH /platform/commercial/purchase-orders/:id failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to update purchase order.' }); }
    });
  });

  router.post('/platform/commercial/cost-centers', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({ organizationId: z.string().min(1), name: z.string().trim().min(2).max(160), budgetMinor: z.number().int().min(0).default(0), currency: supportedCurrencySchema.default('USD'), active: z.boolean().default(true) }).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid cost center.' }); return; }
        if (!(await organizationExists(parsed.data.organizationId))) {
          res.status(400).json({ error: 'Organization not found.' });
          return;
        }
        const [center] = await db.insert(s.costCenters).values({ id: `cc_${crypto.randomBytes(6).toString('hex')}`, organizationId: parsed.data.organizationId, name: parsed.data.name, budgetMinor: parsed.data.budgetMinor, currency: parsed.data.currency, active: parsed.data.active }).returning();
        await appendAuditEvent({ organizationId: center.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.cost_center_saved', resourceType: 'cost_center', resourceId: center.id, summary: `Created cost center ${center.name}.`, correlationId: req.correlationId });
        res.status(201).json({ costCenter: center });
      } catch (err) { console.error('POST /platform/commercial/cost-centers failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to save cost center.' }); }
    });
  });

  router.patch('/platform/commercial/cost-centers/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({ name: z.string().min(2).max(160).optional(), budgetMinor: z.number().int().min(0).optional(), active: z.boolean().optional() }).refine((d) => Object.keys(d).length > 0).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: 'Invalid cost center update.' }); return; }
        const [center] = await db.update(s.costCenters).set(parsed.data).where(eq(s.costCenters.id, String(req.params.id))).returning();
        if (!center) { res.status(404).json({ error: 'Cost center not found.' }); return; }
        await appendAuditEvent({ organizationId: center.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.cost_center_updated', resourceType: 'cost_center', resourceId: center.id, summary: `Updated cost center ${center.name}.`, correlationId: req.correlationId });
        res.json({ costCenter: center });
      } catch (err) { console.error('PATCH /platform/commercial/cost-centers/:id failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to update cost center.' }); }
    });
  });

  router.post('/platform/commercial/spending-approvals', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({
          organizationId: z.string().min(1),
          costCenterId: z.string().max(200).nullable().optional(),
          requestedByUserId: z.string().max(200).nullable().optional(),
          amountMinor: z.number().int().positive(),
          currency: supportedCurrencySchema.default('USD'),
          reason: z.string().trim().min(2).max(400),
        }).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid spending approval.' }); return; }
        if (!(await organizationExists(parsed.data.organizationId))) {
          res.status(400).json({ error: 'Organization not found.' });
          return;
        }
        if (parsed.data.costCenterId && !(await costCenterInOrganization(parsed.data.costCenterId, parsed.data.organizationId))) {
          res.status(400).json({ error: 'Cost center not found in this organization.' });
          return;
        }
        if (parsed.data.requestedByUserId && !(await activeOrganizationMember(parsed.data.organizationId, parsed.data.requestedByUserId))) {
          res.status(400).json({ error: 'Requester is not an active member of this organization.' });
          return;
        }
        // When no requester is supplied, the creating admin is the requester so the
        // self-approval guard below cannot be sidestepped by leaving it empty.
        const requestedByUserId = parsed.data.requestedByUserId ?? actor.userId;
        const [approval] = await db.insert(s.spendingApprovals).values({ id: `sa_${crypto.randomBytes(6).toString('hex')}`, organizationId: parsed.data.organizationId, costCenterId: parsed.data.costCenterId ?? null, requestedByUserId, amountMinor: parsed.data.amountMinor, currency: parsed.data.currency, status: 'pending', reason: parsed.data.reason }).returning();
        await appendAuditEvent({ organizationId: approval.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.spending_approval_created', resourceType: 'spending_approval', resourceId: approval.id, summary: `Created spending approval ${approval.currency} ${approval.amountMinor}.`, correlationId: req.correlationId });
        res.status(201).json({ spendingApproval: approval });
      } catch (err) { console.error('POST /platform/commercial/spending-approvals failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to create spending approval.' }); }
    });
  });

  router.patch('/platform/commercial/spending-approvals/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({ status: z.enum(['approved', 'rejected', 'cancelled']) }).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: 'Invalid approval status.' }); return; }
        const id = String(req.params.id || '');
        const [existing] = await db.select().from(s.spendingApprovals).where(eq(s.spendingApprovals.id, id)).limit(1);
        if (!existing) { res.status(404).json({ error: 'Spending approval not found.' }); return; }
        if (existing.status !== 'pending') {
          res.status(409).json({ error: 'Only pending spending approvals can be decided.', code: 'INVALID_STATE_TRANSITION', current: existing.status });
          return;
        }
        if (parsed.data.status !== 'cancelled' && existing.requestedByUserId === actor.userId) {
          res.status(403).json({ error: 'You cannot approve or reject your own spending request.', code: 'SELF_APPROVAL_FORBIDDEN' });
          return;
        }
        // Conditional update makes the pending -> decided transition atomic: a concurrent
        // decision loses the race instead of silently overwriting the first decision.
        const [approval] = await db
          .update(s.spendingApprovals)
          .set({ status: parsed.data.status, approvedByUserId: parsed.data.status === 'approved' ? actor.userId : null })
          .where(and(eq(s.spendingApprovals.id, id), eq(s.spendingApprovals.status, 'pending')))
          .returning();
        if (!approval) { res.status(409).json({ error: 'Spending approval changed concurrently; refresh and retry.', code: 'STATE_CHANGED' }); return; }
        await appendAuditEvent({ organizationId: approval.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.spending_approval_updated', resourceType: 'spending_approval', resourceId: approval.id, summary: `Spending approval ${approval.status}.`, correlationId: req.correlationId });
        res.json({ spendingApproval: approval });
      } catch (err) { console.error('PATCH /platform/commercial/spending-approvals/:id failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to update spending approval.' }); }
    });
  });

  router.post('/platform/commercial/workspace-licenses', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({
          organizationId: z.string().min(1),
          parentOrganizationId: z.string().min(1),
          seats: z.number().int().positive().max(MAX_INT32),
          priceMinor: z.number().int().min(0),
          currency: supportedCurrencySchema.default('USD'),
          startsAt: z.string().datetime().optional(),
          endsAt: z.string().datetime().nullable().optional(),
        }).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid workspace license.' }); return; }
        if (!(await organizationExists(parsed.data.organizationId))) {
          res.status(400).json({ error: 'Organization not found.' });
          return;
        }
        if (!(await organizationExists(parsed.data.parentOrganizationId))) {
          res.status(400).json({ error: 'Parent organization not found.' });
          return;
        }
        const startsAt = parsed.data.startsAt ? new Date(parsed.data.startsAt) : new Date();
        const endsAt = parsed.data.endsAt ? new Date(parsed.data.endsAt) : null;
        if (endsAt && endsAt.getTime() <= startsAt.getTime()) {
          res.status(400).json({ error: 'Workspace license end must be after its start.' });
          return;
        }
        const [license] = await db.insert(s.workspaceLicenses).values({ id: `wl_${crypto.randomBytes(6).toString('hex')}`, organizationId: parsed.data.organizationId, parentOrganizationId: parsed.data.parentOrganizationId, seats: parsed.data.seats, status: 'active', priceMinor: parsed.data.priceMinor, currency: parsed.data.currency, startsAt, endsAt }).returning();
        await appendAuditEvent({ organizationId: license.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.workspace_license_saved', resourceType: 'workspace_license', resourceId: license.id, summary: `Created workspace license (${license.seats} seats).`, correlationId: req.correlationId });
        res.status(201).json({ workspaceLicense: license });
      } catch (err) { console.error('POST /platform/commercial/workspace-licenses failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to save workspace license.' }); }
    });
  });

  router.patch('/platform/commercial/workspace-licenses/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({ status: z.enum(['active', 'suspended', 'expired']) }).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: 'Invalid workspace license status.' }); return; }
        const id = String(req.params.id || '');
        const [existing] = await db.select().from(s.workspaceLicenses).where(eq(s.workspaceLicenses.id, id)).limit(1);
        if (!existing) { res.status(404).json({ error: 'Workspace license not found.' }); return; }
        if (!isAllowedStatusTransition(existing.status, parsed.data.status, WORKSPACE_LICENSE_TRANSITIONS)) {
          res.status(409).json(invalidTransitionBody(existing.status, parsed.data.status));
          return;
        }
        const [license] = await db.update(s.workspaceLicenses).set({ status: parsed.data.status }).where(and(eq(s.workspaceLicenses.id, id), eq(s.workspaceLicenses.status, existing.status))).returning();
        if (!license) { res.status(409).json({ error: 'Workspace license changed concurrently; refresh and retry.', code: 'STATE_CHANGED' }); return; }
        await appendAuditEvent({ organizationId: license.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.workspace_license_updated', resourceType: 'workspace_license', resourceId: license.id, summary: `Workspace license ${license.status}.`, correlationId: req.correlationId });
        res.json({ workspaceLicense: license });
      } catch (err) { console.error('PATCH /platform/commercial/workspace-licenses/:id failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to update workspace license.' }); }
    });
  });

  router.post('/platform/commercial/white-label-licenses', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({
          organizationId: z.string().min(1),
          brandName: z.string().trim().min(2).max(160),
          customDomain: customDomainSchema.default(''),
          logoUrl: optionalHttpsUrlSchema(400).default(''),
          annualFeeMinor: z.number().int().min(0),
          currency: supportedCurrencySchema.default('USD'),
          contractId: z.string().max(200).nullable().optional(),
        }).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid white-label license.' }); return; }
        if (!(await organizationExists(parsed.data.organizationId))) {
          res.status(400).json({ error: 'Organization not found.' });
          return;
        }
        if (parsed.data.contractId && !(await contractInOrganization(parsed.data.contractId, parsed.data.organizationId))) {
          res.status(400).json({ error: 'Contract not found in this organization.' });
          return;
        }
        const [license] = await db.insert(s.whiteLabelLicenses).values({ id: `wll_${crypto.randomBytes(6).toString('hex')}`, organizationId: parsed.data.organizationId, brandName: parsed.data.brandName, customDomain: parsed.data.customDomain, logoUrl: parsed.data.logoUrl, status: 'pending', annualFeeMinor: parsed.data.annualFeeMinor, currency: parsed.data.currency, contractId: parsed.data.contractId ?? null }).returning();
        await appendAuditEvent({ organizationId: license.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.white_label_license_saved', resourceType: 'white_label_license', resourceId: license.id, summary: `Created white-label license ${license.brandName}.`, correlationId: req.correlationId });
        res.status(201).json({ whiteLabelLicense: license });
      } catch (err) { console.error('POST /platform/commercial/white-label-licenses failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to save white-label license.' }); }
    });
  });

  router.patch('/platform/commercial/white-label-licenses/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({ status: z.enum(['pending', 'active', 'suspended', 'rejected']) }).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: 'Invalid white-label license status.' }); return; }
        const id = String(req.params.id || '');
        const [existing] = await db.select().from(s.whiteLabelLicenses).where(eq(s.whiteLabelLicenses.id, id)).limit(1);
        if (!existing) { res.status(404).json({ error: 'White-label license not found.' }); return; }
        if (!isAllowedStatusTransition(existing.status, parsed.data.status, WHITE_LABEL_LICENSE_TRANSITIONS)) {
          res.status(409).json(invalidTransitionBody(existing.status, parsed.data.status));
          return;
        }
        const [license] = await db.update(s.whiteLabelLicenses).set({ status: parsed.data.status }).where(and(eq(s.whiteLabelLicenses.id, id), eq(s.whiteLabelLicenses.status, existing.status))).returning();
        if (!license) { res.status(409).json({ error: 'White-label license changed concurrently; refresh and retry.', code: 'STATE_CHANGED' }); return; }
        await appendAuditEvent({ organizationId: license.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.white_label_license_updated', resourceType: 'white_label_license', resourceId: license.id, summary: `White-label license ${license.status}.`, correlationId: req.correlationId });
        res.json({ whiteLabelLicense: license });
      } catch (err) { console.error('PATCH /platform/commercial/white-label-licenses/:id failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to update white-label license.' }); }
    });
  });

  router.patch('/platform/commercial/contracts/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const id = String(req.params.id || '');
        const parsed = z.object({ status: z.enum(['draft', 'active', 'expired', 'cancelled']).optional(), endAt: z.string().datetime().optional(), customPriceMinor: z.number().int().min(0).optional(), paymentTermsDays: z.number().int().min(0).max(180).optional(), purchaseOrderRef: z.string().max(120).optional(), documentUrl: optionalHttpsUrlSchema(500).optional() }).refine((d) => Object.keys(d).length > 0).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: 'Invalid contract update.' }); return; }
        const [existing] = await db.select().from(s.enterpriseContracts).where(eq(s.enterpriseContracts.id, id)).limit(1);
        if (!existing) { res.status(404).json({ error: 'Contract not found.' }); return; }
        if (parsed.data.status && !isAllowedStatusTransition(existing.status, parsed.data.status, CONTRACT_TRANSITIONS)) {
          res.status(409).json(invalidTransitionBody(existing.status, parsed.data.status));
          return;
        }
        if (parsed.data.endAt && new Date(parsed.data.endAt).getTime() <= existing.startAt.getTime()) {
          res.status(400).json({ error: 'Contract end must be after its start.' });
          return;
        }
        const changesTerms = parsed.data.customPriceMinor !== undefined || parsed.data.paymentTermsDays !== undefined || parsed.data.endAt !== undefined;
        if (existing.status === 'cancelled' && changesTerms) {
          res.status(409).json({ error: 'Cancelled contracts are locked.', code: 'RECORD_LOCKED' });
          return;
        }
        const nextStatus = parsed.data.status ?? existing.status;
        const termsChanged = parsed.data.customPriceMinor !== undefined || parsed.data.endAt !== undefined;
        const shouldActivate = nextStatus === 'active' && (existing.status !== 'active' || termsChanged);
        const [contract] = await db.transaction(async (tx) => {
          const [updated] = await tx.update(s.enterpriseContracts).set({ ...(parsed.data.status ? { status: parsed.data.status } : {}), ...(parsed.data.endAt ? { endAt: new Date(parsed.data.endAt) } : {}), ...(parsed.data.customPriceMinor !== undefined ? { customPriceMinor: parsed.data.customPriceMinor } : {}), ...(parsed.data.paymentTermsDays !== undefined ? { paymentTermsDays: parsed.data.paymentTermsDays } : {}), ...(parsed.data.purchaseOrderRef !== undefined ? { purchaseOrderRef: parsed.data.purchaseOrderRef } : {}), ...(parsed.data.documentUrl !== undefined ? { documentUrl: parsed.data.documentUrl } : {}) }).where(and(eq(s.enterpriseContracts.id, id), eq(s.enterpriseContracts.status, existing.status))).returning();
          if (!updated) return [] as const;
          if (shouldActivate) {
            // The console's Activate action promises entitlements + enterprise subscription,
            // not just a status flip: apply them in the same transaction as the status.
            await activateEnterpriseContract(tx, updated, contractFeatures(updated.metadata), actor.userId);
          }
          return [updated] as const;
        });
        if (!contract) { res.status(409).json({ error: 'Contract changed concurrently; refresh and retry.', code: 'STATE_CHANGED' }); return; }
        await appendAuditEvent({ organizationId: contract.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.contract_updated', resourceType: 'enterprise_contract', resourceId: contract.id, summary: `Updated enterprise contract ${contract.contractNumber}.`, correlationId: req.correlationId });
        res.json({ contract });
      } catch (err) { console.error('PATCH /platform/commercial/contracts/:id failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to update contract.' }); }
    });
  });

  router.patch('/platform/commercial/partners/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({ status: z.enum(['active', 'suspended', 'inactive']).optional(), commissionPercent: z.number().int().min(0).max(80).optional(), payoutTerms: z.string().max(240).optional() }).refine((d) => Object.keys(d).length > 0).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: 'Invalid partner update.' }); return; }
        const [partner] = await db.update(s.partnerAccounts).set(parsed.data).where(eq(s.partnerAccounts.id, String(req.params.id))).returning();
        if (!partner) { res.status(404).json({ error: 'Partner not found.' }); return; }
        await appendAuditEvent({ organizationId: partner.organizationId ?? actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'commercial.partner_updated', resourceType: 'partner_account', resourceId: partner.id, summary: `Updated partner ${partner.name}.`, correlationId: req.correlationId });
        res.json({ partner });
      } catch (err) { console.error('PATCH /platform/commercial/partners/:id failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to update partner.' }); }
    });
  });

  router.patch('/platform/commercial/marketplace/purchases/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const actor = req.actor!;
        const parsed = z.object({ status: z.enum(['pending', 'active', 'fulfilled', 'refunded']) }).safeParse(req.body);
        if (!parsed.success) { res.status(400).json({ error: 'Invalid marketplace purchase status.' }); return; }
        const id = String(req.params.id || '');
        const outcome = await db.transaction(async (tx) => {
          const [existing] = await tx.select().from(s.marketplacePurchases).where(eq(s.marketplacePurchases.id, id)).limit(1).for('update');
          if (!existing) return { kind: 'not_found' as const };
          if (!isAllowedStatusTransition(existing.status, parsed.data.status, MARKETPLACE_PURCHASE_TRANSITIONS)) {
            return { kind: 'invalid_transition' as const, existing };
          }
          if (parsed.data.status === 'refunded') {
            if (!existing.providerReference) return { kind: 'refund_required' as const };
            const [recordedRefund] = await tx
              .select({ id: s.billingAdjustments.id })
              .from(s.billingAdjustments)
              .where(and(
                eq(s.billingAdjustments.organizationId, existing.organizationId),
                eq(s.billingAdjustments.reference, existing.providerReference),
                eq(s.billingAdjustments.kind, 'refund'),
                eq(s.billingAdjustments.status, 'processed'),
              ))
              .limit(1);
            if (!recordedRefund) return { kind: 'refund_required' as const };
            const revoked = await revokeMarketplaceEntitlementInTransaction(tx, existing.id);
            const [purchase] = await tx
              .update(s.marketplacePurchases)
              .set({ status: 'refunded' })
              .where(and(eq(s.marketplacePurchases.id, id), eq(s.marketplacePurchases.status, existing.status)))
              .returning();
            if (!purchase) return { kind: 'state_changed' as const };
            return { kind: 'ok' as const, purchase, revoked };
          }
          if (parsed.data.status === 'fulfilled') {
            const [listing] = await tx.select().from(s.marketplaceListings).where(eq(s.marketplaceListings.id, existing.listingId)).limit(1);
            if (listing?.fulfilmentMode === 'entitlement') {
              const grant = await fulfilMarketplacePurchaseInTransaction(tx, existing.id, actor.userId);
              if (!grant.fulfilled) return { kind: 'fulfilment_failed' as const, reason: grant.reason };
              const [purchase] = await tx.select().from(s.marketplacePurchases).where(eq(s.marketplacePurchases.id, id)).limit(1);
              if (!purchase) return { kind: 'state_changed' as const };
              return { kind: 'ok' as const, purchase, revoked: false };
            }
            const [purchase] = await tx
              .update(s.marketplacePurchases)
              .set({
                status: 'fulfilled',
                fulfilmentStatus: 'fulfilled',
                fulfilledAt: new Date(),
                fulfilmentReference: `manual:${actor.displayName}`.slice(0, 200),
              })
              .where(and(eq(s.marketplacePurchases.id, id), eq(s.marketplacePurchases.status, existing.status)))
              .returning();
            if (!purchase) return { kind: 'state_changed' as const };
            return { kind: 'ok' as const, purchase, revoked: false };
          }
          const [purchase] = await tx
            .update(s.marketplacePurchases)
            .set({ status: parsed.data.status })
            .where(and(eq(s.marketplacePurchases.id, id), eq(s.marketplacePurchases.status, existing.status)))
            .returning();
          if (!purchase) return { kind: 'state_changed' as const };
          return { kind: 'ok' as const, purchase, revoked: false };
        });
        if (outcome.kind === 'not_found') { res.status(404).json({ error: 'Marketplace purchase not found.' }); return; }
        if (outcome.kind === 'invalid_transition') { res.status(409).json(invalidTransitionBody(outcome.existing.status, parsed.data.status)); return; }
        if (outcome.kind === 'refund_required') { res.status(409).json({ error: 'Record a processed provider refund for this payment before marking the purchase refunded.', code: 'REFUND_NOT_RECORDED' }); return; }
        if (outcome.kind === 'fulfilment_failed') { res.status(409).json({ error: 'Automatic fulfilment could not grant the configured feature; review the listing before retrying.', code: 'FULFILMENT_FAILED', reason: outcome.reason }); return; }
        if (outcome.kind === 'state_changed') { res.status(409).json({ error: 'Marketplace purchase changed concurrently; refresh and retry.', code: 'STATE_CHANGED' }); return; }
        const { purchase } = outcome;
        await appendAuditEvent({
          organizationId: purchase.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'commercial.marketplace_purchase_updated',
          resourceType: 'marketplace_purchase',
          resourceId: purchase.id,
          summary: `Marketplace purchase ${purchase.status}; fulfilment ${purchase.fulfilmentStatus}${outcome.revoked ? '; granted entitlement revoked' : ''}.`,
          correlationId: req.correlationId,
        });
        res.json({ purchase, entitlementRevoked: outcome.revoked });
      } catch (err) { console.error('PATCH /platform/commercial/marketplace/purchases/:id failed:', err instanceof Error ? err.message : err); res.status(400).json({ error: 'Unable to update marketplace purchase.' }); }
    });
  });

  router.get('/platform/commercial/cancellations', requireRole('platform_admin'), async (_req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        const analytics = await getCancellationAnalytics();
        res.json(analytics);
      } catch (err) {
        console.error('GET /platform/commercial/cancellations failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to load cancellation analytics.' });
      }
    });
  });

  router.get('/platform/commercial/analytics', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        const analytics = await getCommercialAnalytics();
        res.json({ analytics });
      } catch (err) {
        console.error('GET /platform/commercial/analytics failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to compute commercial analytics.' });
      }
    });
  });

  router.post('/platform/commercial/health/recompute', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!rejectSandboxPlatformWrite(req, res)) return;
        const scores = await computeCustomerHealthScores();
        res.json({ scores });
      } catch (err) {
        console.error('POST /platform/commercial/health/recompute failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Unable to recompute customer health scores.' });
      }
    });
  });

  return router;
}
