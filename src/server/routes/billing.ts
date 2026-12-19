import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { ensurePromoCodes } from '../../db/seedExpansion.ts';
import {
  BILLING_ADDONS,
  BILLING_PLANS,
  CURRENCIES,
  calculateBillingQuote,
  type CurrencyCode,
  type PlanKey,
} from '../../domain/billingAndTools.ts';
import { verifyPaystackWebhookSignature } from '../../domain/securityGuards.ts';
import { requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { appendAuditEvent } from '../services/audit.ts';
import {
  activateSubscriptionFromTransaction,
  getPaystackMode,
  getPaystackWebhookSecret,
  initializePaystackTransaction,
  isPaystackConfigured,
  verifyPaystackTransaction,
} from '../services/paystack.ts';

const quoteSchema = z.object({
  planKey: z.enum(['professional', 'team', 'network', 'enterprise']),
  billingCycle: z.enum(['monthly', 'annual']).default('annual'),
  currency: z.enum(['USD', 'NGN', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR']).default('USD'),
  extraSeats: z.number().int().min(0).max(750).default(0),
  addonKeys: z.array(z.string().max(60)).max(10).default([]),
  promoCode: z.string().max(40).optional().nullable(),
}).superRefine((val, ctx) => {
  const plan = BILLING_PLANS[val.planKey];
  if (plan && val.extraSeats > plan.maxExtraSeats) {
    ctx.addIssue({
      code: 'custom',
      path: ['extraSeats'],
      message: `Your ${plan.name} plan allows at most ${plan.maxExtraSeats} extra seats.`,
    });
  }
});

async function resolvePromo(code: string | null | undefined): Promise<{
  code: string | null;
  discountPercent: number;
  error?: string;
}> {
  const cleaned = (code || '').trim().toUpperCase();
  if (!cleaned) return { code: null, discountPercent: 0 };
  await ensurePromoCodes();
  const [row] = await db.select().from(s.promoCodes).where(eq(s.promoCodes.code, cleaned));
  if (!row || !row.active) {
    return { code: null, discountPercent: 0, error: 'Promo code is invalid or no longer active.' };
  }
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
    return { code: null, discountPercent: 0, error: 'Promo code has expired.' };
  }
  if (row.redemptionCount >= row.maxRedemptions) {
    return { code: null, discountPercent: 0, error: 'Promo code has reached its redemption limit.' };
  }
  return { code: row.code, discountPercent: row.discountPercent };
}

function getAppOrigin(req: Request): string {
  const configured = (process.env['APP_URL'] || '').trim().replace(/\/$/, '');
  if (configured && configured.startsWith('http')) return configured;
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

/**
 * Mounted BEFORE express.json() using express.raw({ type: 'application/json' }).
 */
export function createPaystackWebhookHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || ''), 'utf8');
    const sig = req.headers['x-paystack-signature'] as string | undefined;
    const secret = getPaystackWebhookSecret();

    if (!secret) {
      res.status(503).json({ error: 'Paystack webhook secret is not configured.' });
      return;
    }

    const valid = verifyPaystackWebhookSignature(rawBody, sig, secret);
    let parsed: { event?: string; data?: Record<string, unknown> } = {};
    try {
      parsed = JSON.parse(rawBody.toString('utf8')) as { event?: string; data?: Record<string, unknown> };
    } catch {
      res.status(400).json({ error: 'Malformed webhook payload.' });
      return;
    }

    const eventType = String(parsed.event || 'unknown');
    const reference = String(parsed.data?.['reference'] || '');

    if (!valid) {
      await bypassScope(() =>
        db.insert(s.webhookEvents).values({
          id: `wev_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: null,
          providerKey: 'paystack',
          eventType,
          signatureVerified: false,
          status: 'rejected',
          payloadSummary: `Rejected invalid signature for event ${eventType}.`,
        }).catch(() => {}),
      );
      res.status(401).json({ error: 'Invalid webhook signature.' });
      return;
    }

    await bypassScope(async () => {
    try {
      let orgId: string | null = null;
      if (reference) {
        const [tx] = await db
          .select()
          .from(s.paystackTransactions)
          .where(eq(s.paystackTransactions.reference, reference));
        if (tx) {
          orgId = tx.organizationId;
          if (eventType === 'charge.success') {
            const paidAmount = Number(parsed.data?.['amount'] || 0);
            const auth = (parsed.data?.['authorization'] || {}) as Record<string, string>;
            const customer = (parsed.data?.['customer'] || {}) as Record<string, string>;
            const eventCurrency = String(parsed.data?.['currency'] || tx.currency || '');
            if (eventCurrency !== tx.currency) {
              await db.insert(s.webhookEvents).values({
                id: `wev_${crypto.randomBytes(6).toString('hex')}`,
                organizationId: tx.organizationId,
                providerKey: 'paystack',
                eventType,
                signatureVerified: true,
                status: 'rejected',
                payloadSummary: `Rejected charge.success with currency mismatch (${eventCurrency} vs ${tx.currency}).`,
              }).catch(() => {});
            } else if (paidAmount >= tx.amountMinor) {
              await activateSubscriptionFromTransaction(tx.id, {
                actorLabel: 'Paystack Webhook',
                channel: String(parsed.data?.['channel'] || tx.channel),
                gatewayResponse: String(parsed.data?.['gateway_response'] || 'Webhook charge.success'),
                cardBrand: auth['brand'] || auth['card_type'] || null,
                cardLast4: auth['last4'] || null,
                cardBank: auth['bank'] || null,
                customerCode: customer['customer_code'] || null,
              });
            }
          } else if (eventType === 'invoice.payment_failed') {
            await db
              .update(s.subscriptions)
              .set({ status: 'past_due', updatedAt: new Date() })
              .where(eq(s.subscriptions.organizationId, tx.organizationId));
          } else if (eventType === 'subscription.disable') {
            await db
              .update(s.subscriptions)
              .set({ cancelAtPeriodEnd: true, updatedAt: new Date() })
              .where(eq(s.subscriptions.organizationId, tx.organizationId));
          }
        }
      }

      await db.insert(s.webhookEvents).values({
        id: `wev_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: orgId,
        providerKey: 'paystack',
        eventType,
        signatureVerified: true,
        status: 'processed',
        payloadSummary: reference ? `${eventType} · ref ${reference}` : eventType,
      });

      res.status(200).json({ received: true });
    } catch (err) {
      console.error('Paystack webhook processing error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Webhook processing error.' });
    }
    });
  };
}

export function createBillingRouter(): Router {
  const router = Router();

  router.get('/billing/overview', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      await ensurePromoCodes();
      const [subRows, profileRows, txRows, invoiceRows, promoRows] = await Promise.all([
        db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, actor.organizationId)),
        db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId)),
        db
          .select()
          .from(s.paystackTransactions)
          .where(eq(s.paystackTransactions.organizationId, actor.organizationId))
          .orderBy(desc(s.paystackTransactions.createdAt))
          .limit(30),
        db
          .select()
          .from(s.invoices)
          .where(eq(s.invoices.organizationId, actor.organizationId))
          .orderBy(desc(s.invoices.issuedAt))
          .limit(30),
        db.select().from(s.promoCodes).where(eq(s.promoCodes.active, true)),
      ]);

      res.json({
        paystackConfigured: isPaystackConfigured(),
        paystackMode: actor.isSandbox ? 'sandbox' : getPaystackMode(),
        isSandbox: actor.isSandbox,
        subscription: subRows[0] ?? null,
        billingProfile: profileRows[0] ?? null,
        transactions: txRows,
        invoices: invoiceRows,
        availablePromos: promoRows
          .filter((p) => (!p.expiresAt || p.expiresAt.getTime() > Date.now()) && p.redemptionCount < p.maxRedemptions)
          .map((p) => ({ code: p.code, description: p.description, discountPercent: p.discountPercent })),
        plans: Object.values(BILLING_PLANS),
        addons: BILLING_ADDONS,
        currencies: Object.values(CURRENCIES),
      });
    } catch (err) {
      console.error('GET /billing/overview failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load billing overview.' });
    }
  });

  router.post('/billing/quote', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = quoteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid quote parameters.' });
        return;
      }
      const d = parsed.data;
      const promo = await resolvePromo(d.promoCode);
      const [sub] = await db
        .select()
        .from(s.subscriptions)
        .where(eq(s.subscriptions.organizationId, actor.organizationId));

      const quote = calculateBillingQuote({
        planKey: d.planKey as PlanKey,
        billingCycle: d.billingCycle,
        currency: d.currency as CurrencyCode,
        extraSeats: d.extraSeats,
        addonKeys: d.addonKeys,
        promoDiscountPercent: promo.discountPercent,
        promoCode: promo.code,
        currentMonthlyUsd: sub && sub.status === 'active' ? sub.monthlyPriceUsd : 0,
      });

      const curDef = CURRENCIES[quote.currency];
      const settlementCurrency = curDef.paystackSupported ? quote.currency : 'USD';
      const settlementAmountMinor = curDef.paystackSupported ? quote.totalMinor : quote.totalUsd * 100;

      res.json({
        quote,
        promoError: promo.error || null,
        settlementCurrency,
        settlementAmountMinor,
        convertedForSettlement: !curDef.paystackSupported,
      });
    } catch {
      res.status(500).json({ error: 'Unable to calculate quote.' });
    }
  });

  router.put('/billing/profile', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        legalName: z.string().min(2).max(160),
        billingEmail: z.string().email().max(160),
        addressLine: z.string().max(240).optional().default(''),
        city: z.string().max(100).optional().default(''),
        country: z.string().max(100).optional().default('Nigeria'),
        taxId: z.string().max(80).optional().default(''),
        preferredCurrency: z.enum(['USD', 'NGN', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR']).default('USD'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid billing profile.' });
        return;
      }
      const [existing] = await db
        .select()
        .from(s.billingProfiles)
        .where(eq(s.billingProfiles.organizationId, actor.organizationId));

      let saved;
      if (existing) {
        [saved] = await db
          .update(s.billingProfiles)
          .set({ ...parsed.data, updatedAt: new Date() })
          .where(eq(s.billingProfiles.organizationId, actor.organizationId))
          .returning();
      } else {
        [saved] = await db
          .insert(s.billingProfiles)
          .values({
            id: `bp_${crypto.randomBytes(6).toString('hex')}`,
            organizationId: actor.organizationId,
            ...parsed.data,
            isDemo: actor.isSandbox,
          })
          .returning();
      }

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'billing.profile_updated',
        resourceType: 'billing_profile',
        resourceId: saved.id,
        summary: `Updated billing entity "${saved.legalName}" (${saved.country}, ${saved.preferredCurrency}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      res.json({ billingProfile: saved });
    } catch {
      res.status(500).json({ error: 'Unable to save billing profile.' });
    }
  });

  router.post('/billing/checkout/initialize', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = quoteSchema.extend({
        channel: z.enum(['card', 'bank_transfer', 'ussd', 'mobile_money', 'bank']).default('card'),
        billingEmail: z.string().email().max(160).optional(),
        legalName: z.string().max(160).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid checkout payload.' });
        return;
      }
      const d = parsed.data;
      const promo = await resolvePromo(d.promoCode);
      if (d.promoCode && promo.error) {
        res.status(400).json({ error: promo.error });
        return;
      }

      const [sub] = await db
        .select()
        .from(s.subscriptions)
        .where(eq(s.subscriptions.organizationId, actor.organizationId));
      const [profile] = await db
        .select()
        .from(s.billingProfiles)
        .where(eq(s.billingProfiles.organizationId, actor.organizationId));

      const quote = calculateBillingQuote({
        planKey: d.planKey as PlanKey,
        billingCycle: d.billingCycle,
        currency: d.currency as CurrencyCode,
        extraSeats: d.extraSeats,
        addonKeys: d.addonKeys,
        promoDiscountPercent: promo.discountPercent,
        promoCode: promo.code,
        currentMonthlyUsd: sub && sub.status === 'active' ? sub.monthlyPriceUsd : 0,
      });

      const curDef = CURRENCIES[quote.currency];
      const settlementCurrency = curDef.paystackSupported ? quote.currency : 'USD';
      const settlementAmountMinor = curDef.paystackSupported ? quote.totalMinor : quote.totalUsd * 100;
      const customerEmail = d.billingEmail || profile?.billingEmail || actor.email;
      const ym = new Date().toISOString().slice(0, 7).replace('-', '');
      const reference = `TSR-${actor.isSandbox ? 'SBX' : 'PAY'}-${ym}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

      // Path A: Isolated sandbox workspace checkout (never hits live Paystack)
      if (actor.isSandbox) {
        const [tx] = await db
          .insert(s.paystackTransactions)
          .values({
            id: `ptx_${crypto.randomBytes(6).toString('hex')}`,
            organizationId: actor.organizationId,
            userId: actor.userId,
            reference,
            planKey: quote.planKey,
            billingCycle: quote.billingCycle,
            currency: settlementCurrency,
            amountMinor: settlementAmountMinor,
            amountUsd: quote.totalUsd,
            extraSeats: quote.extraSeats,
            addons: quote.addonKeys,
            promoCode: quote.promoCode,
            discountMinor: quote.discountMinor,
            channel: d.channel,
            status: 'initialized',
            mode: 'sandbox',
            gatewayResponse: 'Awaiting sandbox checkout confirmation',
            isDemo: true,
          })
          .returning();

        res.status(201).json({
          mode: 'sandbox',
          reference,
          transaction: tx,
          quote,
          settlementCurrency,
          settlementAmountMinor,
          notice: 'Sandbox mode: no real card or bank account will be charged.',
        });
        return;
      }

      // Path B: Live tenant requires server-side PAYSTACK_SECRET_KEY
      if (!isPaystackConfigured()) {
        res.status(503).json({
          error: 'Live Paystack billing requires PAYSTACK_SECRET_KEY to be configured in server environment secrets. No payment was initialized.',
          code: 'PAYSTACK_NOT_CONFIGURED',
          requiredEnvVars: ['PAYSTACK_SECRET_KEY', 'PAYSTACK_WEBHOOK_SECRET'],
        });
        return;
      }

      const callbackUrl = `${getAppOrigin(req)}/org/checkout?reference=${encodeURIComponent(reference)}`;
      const init = await initializePaystackTransaction({
        email: customerEmail,
        amountMinor: settlementAmountMinor,
        currency: settlementCurrency,
        reference,
        callbackUrl,
        channels: [d.channel, 'card', 'bank_transfer'].filter((v, i, arr) => arr.indexOf(v) === i),
        metadata: {
          organization_id: actor.organizationId,
          plan_key: quote.planKey,
          billing_cycle: quote.billingCycle,
          extra_seats: quote.extraSeats,
          addons: quote.addonKeys,
          promo_code: quote.promoCode,
          custom_fields: [
            { display_name: 'Organization', variable_name: 'organization', value: d.legalName || profile?.legalName || actor.organizationId },
            { display_name: 'Plan', variable_name: 'plan', value: `${quote.planName} (${quote.billingCycle})` },
          ],
        },
      });

      const [tx] = await db
        .insert(s.paystackTransactions)
        .values({
          id: `ptx_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          reference: init.reference,
          planKey: quote.planKey,
          billingCycle: quote.billingCycle,
          currency: settlementCurrency,
          amountMinor: settlementAmountMinor,
          amountUsd: quote.totalUsd,
          extraSeats: quote.extraSeats,
          addons: quote.addonKeys,
          promoCode: quote.promoCode,
          discountMinor: quote.discountMinor,
          channel: d.channel,
          status: 'initialized',
          mode: 'live',
          authorizationUrl: init.authorizationUrl,
          accessCode: init.accessCode,
          gatewayResponse: 'Initialized with Paystack',
          isDemo: false,
        })
        .returning();

      res.status(201).json({
        mode: 'live',
        reference: init.reference,
        authorizationUrl: init.authorizationUrl,
        accessCode: init.accessCode,
        transaction: tx,
        quote,
        settlementCurrency,
        settlementAmountMinor,
      });
    } catch (err) {
      console.error('Checkout initialize failed:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to initialize Paystack checkout.',
      });
    }
  });

  // Strictly isolated to synthetic sandbox sessions so real tenants can never fabricate payment
  router.post('/billing/checkout/sandbox-complete', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!actor.isSandbox) {
        res.status(403).json({
          error: 'Sandbox payment completion is strictly restricted to demonstration sessions.',
        });
        return;
      }
      const schema = z.object({
        reference: z.string().min(6).max(80),
        channel: z.enum(['card', 'bank_transfer', 'ussd', 'mobile_money', 'bank']).default('card'),
        cardBrand: z.string().max(32).optional().default('Visa'),
        cardLast4: z.string().regex(/^\d{4}$/).optional().default('4081'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid sandbox checkout reference.' });
        return;
      }

      const [tx] = await db
        .select()
        .from(s.paystackTransactions)
        .where(
          and(
            eq(s.paystackTransactions.reference, parsed.data.reference),
            eq(s.paystackTransactions.organizationId, actor.organizationId),
            eq(s.paystackTransactions.mode, 'sandbox'),
          ),
        );
      if (!tx) {
        res.status(404).json({ error: 'Sandbox checkout transaction not found.' });
        return;
      }

      const result = await activateSubscriptionFromTransaction(tx.id, {
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        channel: parsed.data.channel,
        gatewayResponse: `Approved via Paystack sandbox (${parsed.data.channel})`,
        cardBrand: parsed.data.channel === 'card' ? parsed.data.cardBrand : null,
        cardLast4: parsed.data.channel === 'card' ? parsed.data.cardLast4 : null,
        cardBank: parsed.data.channel === 'card' ? 'Paystack Sandbox Bank' : null,
        correlationId: req.correlationId,
      });

      res.json({
        ok: true,
        transaction: result.transaction,
        invoice: result.invoice,
        alreadyProcessed: result.alreadyProcessed,
      });
    } catch (err) {
      console.error('Sandbox checkout complete failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to complete sandbox checkout.' });
    }
  });

  router.post('/billing/checkout/verify', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const reference = String((req.body as { reference?: string })?.reference || '').trim();
      if (!reference) {
        res.status(400).json({ error: 'Provide a payment reference to verify.' });
        return;
      }
      const [tx] = await db
        .select()
        .from(s.paystackTransactions)
        .where(
          and(
            eq(s.paystackTransactions.reference, reference),
            eq(s.paystackTransactions.organizationId, actor.organizationId),
          ),
        );
      if (!tx) {
        res.status(404).json({ error: 'Transaction not found for this organization.' });
        return;
      }
      if (tx.mode === 'sandbox' || tx.status === 'success') {
        const [inv] = await db
          .select()
          .from(s.invoices)
          .where(eq(s.invoices.paystackReference, tx.reference))
          .limit(1);
        res.json({ transaction: tx, invoice: inv ?? null, verified: tx.status === 'success' });
        return;
      }

      if (!isPaystackConfigured()) {
        res.status(503).json({ error: 'Paystack verification requires PAYSTACK_SECRET_KEY.' });
        return;
      }

      const verified = await verifyPaystackTransaction(reference);
      if (verified.status === 'success' && verified.amount >= tx.amountMinor) {
        const result = await activateSubscriptionFromTransaction(tx.id, {
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          channel: verified.channel,
          gatewayResponse: verified.gatewayResponse,
          cardBrand: verified.cardBrand,
          cardLast4: verified.cardLast4,
          cardBank: verified.cardBank,
          customerCode: verified.customerCode,
          correlationId: req.correlationId,
        });
        res.json({ verified: true, transaction: result.transaction, invoice: result.invoice });
        return;
      }

      await db
        .update(s.paystackTransactions)
        .set({ status: verified.status === 'abandoned' ? 'abandoned' : 'failed', gatewayResponse: verified.gatewayResponse })
        .where(eq(s.paystackTransactions.id, tx.id));
      res.json({ verified: false, status: verified.status, message: verified.gatewayResponse || 'Payment not yet settled.' });
    } catch (err) {
      console.error('Checkout verify failed:', err instanceof Error ? err.message : err);
      res.status(502).json({ error: err instanceof Error ? err.message : 'Verification failed.' });
    }
  });

  router.post('/billing/subscription/cancel', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const reason = String((req.body as { reason?: string })?.reason || 'Requested by workspace admin').slice(0, 400);
      const [updated] = await db
        .update(s.subscriptions)
        .set({ cancelAtPeriodEnd: true, cancelledReason: reason, updatedAt: new Date() })
        .where(eq(s.subscriptions.organizationId, actor.organizationId))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Subscription not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'billing.subscription_cancel_scheduled',
        resourceType: 'subscription',
        resourceId: updated.id,
        summary: `Scheduled cancellation at period end. Reason: ${reason}`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ subscription: updated });
    } catch {
      res.status(500).json({ error: 'Unable to schedule cancellation.' });
    }
  });

  router.post('/billing/subscription/resume', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [updated] = await db
        .update(s.subscriptions)
        .set({ cancelAtPeriodEnd: false, cancelledReason: null, updatedAt: new Date() })
        .where(eq(s.subscriptions.organizationId, actor.organizationId))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Subscription not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'billing.subscription_resumed',
        resourceType: 'subscription',
        resourceId: updated.id,
        summary: 'Resumed automatic subscription renewal.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ subscription: updated });
    } catch {
      res.status(500).json({ error: 'Unable to resume subscription.' });
    }
  });

  router.get('/billing/invoices/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [invoice] = await db
        .select()
        .from(s.invoices)
        .where(and(eq(s.invoices.id, String(req.params.id)), eq(s.invoices.organizationId, actor.organizationId)));
      if (!invoice) {
        res.status(404).json({ error: 'Invoice not found.' });
        return;
      }
      const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      const [profile] = await db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId));
      res.json({ invoice, organization: org ?? null, billingProfile: profile ?? null });
    } catch {
      res.status(500).json({ error: 'Unable to load invoice.' });
    }
  });

  return router;
}
