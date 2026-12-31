import crypto from 'node:crypto';
import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, platformQuery } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { parsePageQuery } from '../pagination.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { verifyMfaStepUpCode } from '../services/mfaStepUp.ts';
import { createPlanVersion, listPublicPlans } from '../services/commercial/catalog.ts';
import { grantCredits } from '../services/commercial/credits.ts';
import { requestRefund } from '../services/commercial/invoicing.ts';
import { getPaystackMode, isPaystackConfigured } from '../services/paystack.ts';
import { getCommercialAnalytics } from '../services/commercial/analytics.ts';
import { computeCustomerHealthScores } from '../services/commercial/health.ts';

async function requireStepUp(req: AuthedRequest, res: { status: (code: number) => { json: (body: unknown) => void } }): Promise<boolean> {
  const actor = req.actor!;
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
        const [plans, versions, subs, invoices, wallets, dunning, ledger, webhooks, packages, taxes, coupons, adjustments, enterpriseContracts, partners, marketplaceListings, partnerCommissions, partnerPayouts, marketplacePurchases] = await Promise.all([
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
          enterpriseContracts,
          partners,
          marketplaceListings,
          partnerCommissions,
          partnerPayouts,
          marketplacePurchases,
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
        const actor = req.actor!;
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
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update plan.' });
      }
    });
  });

  router.post('/platform/commercial/plans/:key/versions', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        const actor = req.actor!;
        const key = String(req.params.key || '');
        const parsed = z.object({
          planKey: z.enum(['free', 'professional', 'team', 'network', 'enterprise']).optional(),
          monthlyPriceUsd: z.number().int().min(0).nullable(),
          annualDiscountPercent: z.number().int().min(0).max(90).default(20),
          includedSeats: z.number().int().min(1).max(10000),
          extraSeatMonthlyUsd: z.number().int().min(0),
          maxExtraSeats: z.number().int().min(0).max(10000),
          trialDays: z.number().int().min(0).max(90).default(0),
          features: z.array(z.object({
            featureKey: z.string().min(1).max(80),
            enabled: z.boolean().optional(),
            limitValue: z.number().int().nullable().optional(),
            unit: z.string().max(40).optional(),
          })).default([]),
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
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create plan version.' });
      }
    });
  });

  router.post('/platform/commercial/credit-grants', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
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
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to grant credits.' });
      }
    });
  });

  router.post('/platform/commercial/invoices/:id/refund', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        if (!(await requireStepUp(req, res))) return;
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
          idempotencyKey: parsed.data.idempotencyKey || `admin-refund:${invoiceId}:${crypto.randomUUID()}`,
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
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to request refund.' });
      }
    });
  });

  router.put('/platform/commercial/tax/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        const actor = req.actor!;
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
        const actor = req.actor!;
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
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create coupon.' });
      }
    });
  });

  router.post('/platform/commercial/contracts', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        const actor = req.actor!;
        const parsed = z.object({
          organizationId: z.string().min(1),
          startAt: z.string().datetime(),
          endAt: z.string().datetime(),
          billingCycle: z.enum(['monthly', 'annual']).default('annual'),
          currency: z.string().min(3).max(3).default('USD'),
          customPriceMinor: z.number().int().min(0),
          paymentTermsDays: z.number().int().min(0).max(180).default(30),
          purchaseOrderRef: z.string().max(120).default(''),
          activate: z.boolean().default(false),
          features: z.array(z.object({ featureKey: z.string(), enabled: z.boolean().optional(), limitValue: z.number().int().nullable().optional(), unit: z.string().optional() })).default([]),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid enterprise contract.' });
          return;
        }
        const contractNumber = `ENT-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const [contract] = await db.insert(s.enterpriseContracts).values({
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
        }).returning();
        if (parsed.data.activate) {
          const [enterpriseVersion] = await db.select().from(s.planVersions).where(eq(s.planVersions.planKey, 'enterprise')).orderBy(desc(s.planVersions.version)).limit(1);
          const monthly = parsed.data.billingCycle === 'annual' ? Math.round(parsed.data.customPriceMinor / 100 / 12) : Math.round(parsed.data.customPriceMinor / 100);
          await db.update(s.subscriptions).set({
            planKey: 'enterprise',
            planName: 'Enterprise',
            planVersionId: enterpriseVersion?.id ?? null,
            billingCycle: parsed.data.billingCycle,
            currency: parsed.data.currency.toUpperCase(),
            monthlyPriceUsd: monthly,
            status: 'active',
            renewsAt: new Date(parsed.data.endAt),
            updatedAt: new Date(),
          }).where(eq(s.subscriptions.organizationId, parsed.data.organizationId));
          for (const feature of parsed.data.features) {
            await db.insert(s.entitlements).values({
              id: `entf_${crypto.randomBytes(8).toString('hex')}`,
              organizationId: parsed.data.organizationId,
              featureKey: feature.featureKey,
              enabled: feature.enabled ?? true,
              limitValue: feature.limitValue ?? null,
              source: 'contract',
              effectiveFrom: new Date(parsed.data.startAt),
              effectiveTo: new Date(parsed.data.endAt),
              createdBy: actor.userId,
              reason: `Enterprise contract ${contractNumber}`,
            });
          }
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
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create contract.' });
      }
    });
  });

  router.post('/platform/commercial/partners', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    await platformQuery(async () => {
      try {
        const actor = req.actor!;
        const parsed = z.object({
          name: z.string().min(2).max(160),
          type: z.enum(['referral', 'reseller', 'integration']).default('referral'),
          commissionPercent: z.number().int().min(0).max(80).default(0),
          payoutTerms: z.string().max(240).default(''),
          organizationId: z.string().optional().nullable(),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid partner.' });
          return;
        }
        const [partner] = await db.insert(s.partnerAccounts).values({
          id: `partner_${crypto.randomBytes(8).toString('hex')}`,
          name: parsed.data.name,
          type: parsed.data.type,
          commissionPercent: parsed.data.commissionPercent,
          payoutTerms: parsed.data.payoutTerms,
          organizationId: parsed.data.organizationId ?? null,
        }).returning();
        await appendAuditEvent({
          organizationId: actor.organizationId,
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
        const actor = req.actor!;
        const parsed = z.object({
          providerKey: z.string().min(2).max(80),
          name: z.string().min(2).max(160),
          description: z.string().max(1000).default(''),
          pricingModel: z.enum(['one_time', 'monthly']).default('one_time'),
          priceMinor: z.number().int().min(0),
          currency: z.string().min(3).max(3).default('USD'),
          status: z.enum(['pending', 'approved', 'retired']).default('pending'),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid marketplace listing.' });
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
          status: parsed.data.status,
          approvedBy: parsed.data.status === 'approved' ? actor.userId : null,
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
        const amountMinor = Math.round((Number(invoice.amountPaidMinor || invoice.amountMinor) * partner.commissionPercent) / 100);
        const [commission] = await db.insert(s.partnerCommissions).values({
          id: `pcomm_${crypto.randomBytes(8).toString('hex')}`,
          partnerId: partner.id,
          organizationId: invoice.organizationId,
          invoiceId: invoice.id,
          amountMinor,
          currency: invoice.currency,
          status: 'accrued',
        }).returning();
        await appendAuditEvent({
          organizationId: actor.organizationId,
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
        const actor = req.actor!;
        const parsed = z.object({
          amountMinor: z.number().int().positive(),
          currency: z.string().min(3).max(3).default('USD'),
          reference: z.string().min(2).max(120),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid partner payout.' });
          return;
        }
        const [partner] = await db.select().from(s.partnerAccounts).where(eq(s.partnerAccounts.id, String(req.params.id))).limit(1);
        if (!partner) {
          res.status(404).json({ error: 'Partner not found.' });
          return;
        }
        const [payout] = await db.insert(s.partnerPayouts).values({
          id: `ppay_${crypto.randomBytes(8).toString('hex')}`,
          partnerId: partner.id,
          amountMinor: parsed.data.amountMinor,
          currency: parsed.data.currency.toUpperCase(),
          status: 'paid',
          reference: parsed.data.reference,
          paidAt: new Date(),
        }).returning();
        await appendAuditEvent({
          organizationId: actor.organizationId,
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
        const actor = req.actor!;
        const [listing] = await db
          .update(s.marketplaceListings)
          .set({ status: 'approved', approvedBy: actor.userId })
          .where(eq(s.marketplaceListings.id, String(req.params.id)))
          .returning();
        if (!listing) {
          res.status(404).json({ error: 'Listing not found.' });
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
