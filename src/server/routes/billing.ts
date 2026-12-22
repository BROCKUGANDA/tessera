import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { and, desc, eq, like, ne, or } from 'drizzle-orm';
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
import { verifyPaystackWebhookRequest } from '../../domain/securityGuards.ts';
import { requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { appendAuditEvent, recordSecurityEvent } from '../services/audit.ts';
import { fireAndForget, sendFounderBillingEventEmail, sendPaymentFailedEmail, sendSubscriptionChangedEmail } from '../services/email.ts';
import { listUsage, loadEntitlement } from '../services/entitlements.ts';
import { activateSubscriptionFromTransaction, ensurePaystackPlan, expectedRenewalCharge, getPaystackMode, getPaystackSecret, getPaystackWebhookSecret, initializePaystackTransaction, isPaystackConfigured, parsePaystackPlanName, paystackPlanName, verifyPaystackTransaction } from '../services/paystack.ts';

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

async function orgDisplayName(organizationId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ name: s.organizations.name })
    .from(s.organizations)
    .where(eq(s.organizations.id, organizationId))
    .limit(1)
    .catch(() => []);
  return row?.name;
}

/**
 * Mounted BEFORE express.json() using express.raw({ type: 'application/json' }).
 */
function webhookString(v: unknown): string { return typeof v === 'string' ? v : ''; }
export function createPaystackWebhookHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || ''), 'utf8');
    const verification = verifyPaystackWebhookRequest(
      rawBody,
      {
        paystackSignature: req.headers['paystack-signature'] as string | undefined,
        xPaystackSignature: req.headers['x-paystack-signature'] as string | undefined,
      },
      {
        webhookSigningSecret: getPaystackWebhookSecret(),
        secretKey: getPaystackSecret(),
      },
    );
    if (!verification.ok) {
      if (verification.reason?.includes('not configured')) {
        res.status(503).json({ error: 'Paystack webhook secret is not configured.' }); return;
      }
      await bypassScope(() => db.insert(s.webhookEvents).values({ id: `wev_${crypto.randomBytes(6).toString('hex')}`, organizationId: null, providerKey: 'paystack', eventType: 'invalid_signature', signatureVerified: false, status: 'rejected', payloadSummary: 'Rejected invalid Paystack signature.' }).catch((e) => console.error('Webhook event insert failed:', e instanceof Error ? e.message : e)));
      res.status(401).json({ error: 'Invalid webhook signature.' }); return;
    }
    let parsed: { event?: string; data?: Record<string, unknown> } = {};
    try { parsed = JSON.parse(rawBody.toString('utf8')); } catch { res.status(400).json({ error: 'Malformed webhook payload.' }); return; }
    const eventType = String(parsed.event || 'unknown');
    const data = (parsed.data || {}) as Record<string, unknown>;
    const nestedTransaction = (data['transaction'] && typeof data['transaction'] === 'object' ? data['transaction'] : {}) as Record<string, unknown>;
    const reference = webhookString(data['reference']) || webhookString(nestedTransaction['reference']) || (typeof data['transaction'] === 'string' ? data['transaction'] : '');
    const customer = (data['customer'] && typeof data['customer'] === 'object' ? data['customer'] : {}) as Record<string, unknown>;
    const planObj = (data['plan'] && typeof data['plan'] === 'object' ? data['plan'] : {}) as Record<string, unknown>;
    const metadata = (data['metadata'] && typeof data['metadata'] === 'object' ? data['metadata'] : {}) as Record<string, unknown>;
    const auth = (data['authorization'] && typeof data['authorization'] === 'object' ? data['authorization'] : {}) as Record<string, unknown>;
    const fingerprint = `${eventType}:${webhookString(data['id']) || webhookString(data['invoice_code']) || reference || webhookString(data['subscription_code']) || webhookString(customer['customer_code'])}`;
    const eventId = `wev_${crypto.createHash('sha256').update(fingerprint || rawBody.toString('utf8')).digest('hex').slice(0, 24)}`;
    const claim = await bypassScope(async () => {
      const ins = await db.insert(s.webhookEvents).values({ id: eventId, organizationId: null, providerKey: 'paystack', eventType, signatureVerified: true, status: 'processing', payloadSummary: reference ? `${eventType} · ref ${reference}` : eventType }).onConflictDoNothing().returning({ id: s.webhookEvents.id });
      if (ins.length) return { duplicate: false };
      const [existing] = await db.select().from(s.webhookEvents).where(eq(s.webhookEvents.id, eventId));
      if (existing?.status === 'processed') return { duplicate: true };
      const reclaimed = await db.update(s.webhookEvents).set({ status: 'processing' }).where(and(eq(s.webhookEvents.id, eventId), ne(s.webhookEvents.status, 'processing'))).returning({ id: s.webhookEvents.id });
      return { duplicate: reclaimed.length === 0 };
    });
    if (claim.duplicate) { res.status(200).json({ received: true, duplicate: true }); return; }
    const result = await bypassScope(async () => {
      let orgId: string | null = null;
      try {
        const parsedPlan = parsePaystackPlanName(webhookString(planObj['name']));
        const resolveOrg = async () => {
          const metaOrg = webhookString(metadata['organization_id']);
          if (metaOrg) { const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, metaOrg)); if (sub) return { organizationId: metaOrg, subscription: sub }; }
          if (parsedPlan?.organizationId) { const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, parsedPlan.organizationId)); if (sub) return { organizationId: parsedPlan.organizationId, subscription: sub }; }
          if (reference) { const [tx] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, reference)); if (tx) { const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, tx.organizationId)); return { organizationId: tx.organizationId, subscription: sub ?? null }; } }
          const subCode = webhookString(data['subscription_code']);
          if (subCode) { const [sub] = await db.select().from(s.subscriptions).where(or(eq(s.subscriptions.paystackSubscriptionCode, subCode), like(s.subscriptions.paystackSubscriptionCode, `${subCode}|%`))); if (sub) return { organizationId: sub.organizationId, subscription: sub }; }
          const custCode = webhookString(customer['customer_code']);
          if (custCode) { const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.paystackCustomerCode, custCode)); if (sub) return { organizationId: sub.organizationId, subscription: sub }; }
          return { organizationId: null, subscription: null };
        };
        const resolved = await resolveOrg(); orgId = resolved.organizationId;
        if (eventType === 'charge.success') {
          const paid = Number(data['amount'] || 0); const currency = String(data['currency'] || '').toUpperCase();
          let tx: typeof s.paystackTransactions.$inferSelect | null = null;
          if (reference) { const [row] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, reference)); tx = row ?? null; }
          if (!tx && resolved.organizationId && resolved.subscription && reference) {
            const exp = expectedRenewalCharge(resolved.subscription);
            if (currency !== exp.currency || paid < exp.amountMinor) { await db.update(s.webhookEvents).set({ status: 'rejected', organizationId: resolved.organizationId, payloadSummary: `Rejected renewal ${currency}/${paid}.` }).where(eq(s.webhookEvents.id, eventId)); await recordSecurityEvent({ organizationId: resolved.organizationId, severity: 'medium', eventType: 'billing.renewal_amount_mismatch', summary: `Rejected Paystack renewal ${reference} with unexpected amount/currency.` }); return { status: 200, body: { received: true, rejected: true } }; }
            const [inserted] = await db.insert(s.paystackTransactions).values({ id: `ptx_${crypto.randomBytes(6).toString('hex')}`, organizationId: resolved.organizationId, userId: null, reference, planKey: resolved.subscription.planKey, billingCycle: resolved.subscription.billingCycle, currency: exp.currency, amountMinor: paid, amountUsd: exp.amountUsd, extraSeats: resolved.subscription.extraSeats, addons: Array.isArray(resolved.subscription.addons) ? resolved.subscription.addons : [], channel: String(data['channel'] || 'card'), status: 'initialized', mode: 'live', gatewayResponse: 'Renewal charge.success received', isDemo: false }).onConflictDoNothing().returning();
            tx = inserted ?? (await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, reference)))[0] ?? null;
          }
          if (tx) {
            orgId = tx.organizationId;
            if (currency !== tx.currency.toUpperCase()) await recordSecurityEvent({ organizationId: tx.organizationId, severity: 'medium', eventType: 'billing.webhook_currency_mismatch', summary: `Rejected charge.success currency mismatch (${currency} vs ${tx.currency}).` });
            else if (paid >= tx.amountMinor) await activateSubscriptionFromTransaction(tx.id, { actorLabel: 'Paystack Webhook', channel: String(data['channel'] || tx.channel), gatewayResponse: String(data['gateway_response'] || 'Webhook charge.success'), cardBrand: webhookString(auth['brand']) || webhookString(auth['card_type']) || null, cardLast4: webhookString(auth['last4']) || null, cardBank: webhookString(auth['bank']) || null, customerCode: webhookString(customer['customer_code']) || null });
          }
        } else if (eventType === 'subscription.create' && resolved.organizationId) {
          const subCode = webhookString(data['subscription_code']); const token = webhookString(data['email_token']); const next = webhookString(data['next_payment_date']); const nextDate = next && !Number.isNaN(new Date(next).getTime()) ? new Date(next) : null;
          if (subCode) await db.update(s.subscriptions).set({ paystackSubscriptionCode: token ? `${subCode}|${token}` : subCode, ...(webhookString(customer['customer_code']) ? { paystackCustomerCode: webhookString(customer['customer_code']) } : {}), ...(nextDate ? { renewsAt: nextDate } : {}), updatedAt: new Date() }).where(eq(s.subscriptions.organizationId, resolved.organizationId));
        } else if (eventType === 'subscription.not_renew' && resolved.organizationId) await db.update(s.subscriptions).set({ cancelAtPeriodEnd: true, updatedAt: new Date() }).where(eq(s.subscriptions.organizationId, resolved.organizationId));
        else if (eventType === 'subscription.enable' && resolved.organizationId) await db.update(s.subscriptions).set({ status: 'active', cancelAtPeriodEnd: false, cancelledReason: null, updatedAt: new Date() }).where(eq(s.subscriptions.organizationId, resolved.organizationId));
        else if (eventType === 'subscription.disable' && resolved.organizationId) await db.update(s.subscriptions).set({ status: 'cancelled', cancelAtPeriodEnd: true, cancelledReason: 'Paystack subscription disabled', updatedAt: new Date() }).where(eq(s.subscriptions.organizationId, resolved.organizationId));
        else if (eventType === 'invoice.payment_failed' && resolved.organizationId) {
          await db.update(s.subscriptions).set({ status: 'past_due', updatedAt: new Date() }).where(eq(s.subscriptions.organizationId, resolved.organizationId));
          await appendAuditEvent({ organizationId: resolved.organizationId, actorUserId: null, actorLabel: 'Paystack Webhook', action: 'billing.payment_failed', resourceType: 'subscription', resourceId: resolved.subscription?.id || resolved.organizationId, summary: 'Renewal payment failed; subscription marked past_due.' });
          const [profile] = await db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, resolved.organizationId));
          const [orgRow] = await db.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, resolved.organizationId)).limit(1);
          let fallbackEmail = '';
          if (!profile?.billingEmail) {
            const [adminMember] = await db
              .select({ email: s.users.email })
              .from(s.organizationMembers)
              .innerJoin(s.users, eq(s.organizationMembers.userId, s.users.id))
              .where(and(eq(s.organizationMembers.organizationId, resolved.organizationId), eq(s.organizationMembers.roleKey, 'org_admin'), eq(s.organizationMembers.status, 'active')))
              .limit(1);
            fallbackEmail = adminMember?.email || '';
          }
          const failedTo = (profile?.billingEmail || fallbackEmail || '').trim();
          const failedAmount = `${String(data['currency'] || resolved.subscription?.currency || 'USD').toUpperCase()} ${(Number(data['amount'] || 0) / 100).toFixed(2)}`;
          if (failedTo) {
            fireAndForget('payment-failed-user', () =>
              sendPaymentFailedEmail(failedTo, resolved.subscription?.planName || 'Tessera', { amount: failedAmount, orgName: orgRow?.name }),
            );
          }
          fireAndForget('payment-failed-founder', () =>
            sendFounderBillingEventEmail('Payment failed', {
              organizationName: orgRow?.name,
              plan: resolved.subscription?.planName,
              amount: failedAmount,
              reference: reference || undefined,
              status: 'past_due',
              email: failedTo || undefined,
            }),
          );
        } else if (eventType === 'refund.pending' || eventType === 'refund.processed' || eventType === 'refund.failed') {
          if (reference) {
            const [tx] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, reference));
            if (tx) {
              orgId = tx.organizationId;
              const status = eventType === 'refund.processed' ? 'processed' : eventType === 'refund.failed' ? 'failed' : 'pending';
              const amountMinor = Number(data['amount'] ?? tx.amountMinor);
              const currency = (webhookString(data['currency']) || tx.currency).toUpperCase();
              const [existingAdjustment] = await db.select({ id: s.billingAdjustments.id }).from(s.billingAdjustments).where(eq(s.billingAdjustments.paystackEventId, eventId)).limit(1);
              if (!existingAdjustment) {
                await db.insert(s.billingAdjustments).values({
                  id: `badj_${crypto.randomBytes(6).toString('hex')}`,
                  organizationId: tx.organizationId,
                  reference,
                  kind: 'refund',
                  status,
                  amountMinor,
                  currency,
                  paystackEventId: eventId,
                  reason: webhookString(data['merchant_note']) || webhookString(data['customer_note']) || eventType,
                  gatewayResponse: webhookString(data['gateway_response']) || eventType,
                  isDemo: tx.isDemo,
                });
              }
              if (eventType === 'refund.processed') {
                await db.update(s.paystackTransactions).set({ status: 'refunded', gatewayResponse: 'Paystack refund processed' }).where(eq(s.paystackTransactions.id, tx.id));
                await db.update(s.invoices).set({ status: 'void' }).where(eq(s.invoices.paystackReference, reference));
              }
              await appendAuditEvent({ organizationId: tx.organizationId, actorUserId: null, actorLabel: 'Paystack Webhook', action: `billing.${eventType}`, resourceType: 'paystack_transaction', resourceId: reference, summary: `${eventType} recorded for ${currency} ${(amountMinor / 100).toFixed(2)} (${status}).`, isDemo: tx.isDemo });
            }
          }
        } else if (eventType === 'charge.dispute.create' || eventType === 'charge.dispute.remind' || eventType === 'charge.dispute.resolve') {
          if (reference) {
            const [tx] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, reference));
            if (tx) {
              orgId = tx.organizationId;
              const resolution = webhookString(data['resolution']) || webhookString(data['status']);
              const status = eventType === 'charge.dispute.resolve' ? `resolved:${resolution || 'unknown'}` : eventType === 'charge.dispute.remind' ? 'reminded' : 'created';
              const amountMinor = Number(data['amount'] ?? tx.amountMinor);
              const currency = (webhookString(data['currency']) || tx.currency).toUpperCase();
              if (eventType !== 'charge.dispute.remind') {
                const [existingAdjustment] = await db.select({ id: s.billingAdjustments.id }).from(s.billingAdjustments).where(eq(s.billingAdjustments.paystackEventId, eventId)).limit(1);
                if (!existingAdjustment) {
                  await db.insert(s.billingAdjustments).values({
                    id: `badj_${crypto.randomBytes(6).toString('hex')}`,
                    organizationId: tx.organizationId,
                    reference,
                    kind: 'dispute',
                    status,
                    amountMinor,
                    currency,
                    paystackEventId: eventId,
                    reason: webhookString(data['reason']) || webhookString(data['merchant_note']) || eventType,
                    gatewayResponse: resolution || eventType,
                    isDemo: tx.isDemo,
                  });
                }
              }
              if (eventType === 'charge.dispute.create') {
                await recordSecurityEvent({ organizationId: tx.organizationId, severity: 'high', eventType: 'billing.dispute_created', summary: `Paystack dispute created on transaction ${reference}.` });
              }
              if (eventType === 'charge.dispute.resolve' && /accept|lost|refund|chargeback/i.test(resolution)) {
                await db.update(s.paystackTransactions).set({ status: 'refunded', gatewayResponse: `Dispute resolved: ${resolution}` }).where(eq(s.paystackTransactions.id, tx.id));
                await db.update(s.invoices).set({ status: 'void' }).where(eq(s.invoices.paystackReference, reference));
              }
              await appendAuditEvent({ organizationId: tx.organizationId, actorUserId: null, actorLabel: 'Paystack Webhook', action: `billing.${eventType}`, resourceType: 'paystack_transaction', resourceId: reference, summary: `${eventType} recorded${resolution ? ` (${resolution})` : ''} for ${currency} ${(amountMinor / 100).toFixed(2)}.`, isDemo: tx.isDemo });
            }
          }
        } else if (eventType === 'charge.failed' && reference) await db.update(s.paystackTransactions).set({ status: 'failed', gatewayResponse: String(data['gateway_response'] || 'Charge failed') }).where(and(eq(s.paystackTransactions.reference, reference), eq(s.paystackTransactions.status, 'initialized')));
        await db.update(s.webhookEvents).set({ organizationId: orgId, status: 'processed', payloadSummary: reference ? `${eventType} · ref ${reference}` : eventType }).where(eq(s.webhookEvents.id, eventId));
        return { status: 200, body: { received: true } };
      } catch (err) { console.error('Paystack webhook processing error:', err instanceof Error ? err.message : err); await db.update(s.webhookEvents).set({ organizationId: orgId, status: 'failed', payloadSummary: `${eventType} failed processing` }).where(eq(s.webhookEvents.id, eventId)).catch((e) => console.error('Webhook failure event insert failed:', e instanceof Error ? e.message : e)); return { status: 500, body: { error: 'Webhook processing error.' } }; }
    });
    res.status(result.status).json(result.body);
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
        entitlement: await loadEntitlement(actor.organizationId),
        usage: await listUsage(actor.organizationId),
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
      const planCode = await ensurePaystackPlan({ name: paystackPlanName({ organizationId: actor.organizationId, planKey: quote.planKey as PlanKey, billingCycle: quote.billingCycle, totalSeats: quote.totalSeats, addonKeys: quote.addonKeys, currency: settlementCurrency }), interval: quote.billingCycle === 'annual' ? 'annually' : 'monthly', amountMinor: settlementAmountMinor, currency: settlementCurrency });
      const init = await initializePaystackTransaction({
        email: customerEmail,
        amountMinor: settlementAmountMinor,
        currency: settlementCurrency,
        reference,
        callbackUrl,
        planCode,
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
      if (verified.status === 'success' && verified.currency.toUpperCase() === tx.currency.toUpperCase() && verified.amount >= tx.amountMinor) {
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
      if (!actor.isSandbox) {
        const [profile] = await db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId));
        const recipient = (profile?.billingEmail || actor.email).trim();
        const orgName = await orgDisplayName(actor.organizationId);
        if (recipient) {
          fireAndForget('subscription-cancel-user', () =>
            sendSubscriptionChangedEmail(recipient, actor.displayName, 'scheduled_cancellation', updated.planName, `Reason recorded: ${reason}`),
          );
        }
        fireAndForget('subscription-cancel-founder', () =>
          sendFounderBillingEventEmail('Subscription cancellation scheduled', {
            organizationName: orgName,
            plan: updated.planName,
            status: 'cancel_at_period_end',
            email: recipient,
          }),
        );
      }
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
      if (!actor.isSandbox) {
        const [profile] = await db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId));
        const recipient = (profile?.billingEmail || actor.email).trim();
        const orgName = await orgDisplayName(actor.organizationId);
        if (recipient) {
          fireAndForget('subscription-resume-user', () =>
            sendSubscriptionChangedEmail(recipient, actor.displayName, 'resumed', updated.planName),
          );
        }
        fireAndForget('subscription-resume-founder', () =>
          sendFounderBillingEventEmail('Subscription renewal resumed', {
            organizationName: orgName,
            plan: updated.planName,
            status: 'active',
            email: recipient,
          }),
        );
      }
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
