import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, desc, eq, gt, isNull, like, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { db, bypassScope, scopeRequestTenant, tenantAls } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import {
  BILLING_ADDONS,
  BILLING_PLANS,
  CURRENCIES,
  calculateBillingQuote,
  type BillingAddonDef,
  type BillingCycle,
  type BillingQuote,
  type CurrencyCode,
  type CurrencyDef,
  type PlanKey,
} from '../../domain/billingAndTools.ts';
import { verifyPaystackWebhookRequest } from '../../domain/securityGuards.ts';
import { calculateTax, type TaxConfiguration } from '../../domain/commercial/tax.ts';
import { requireBillingAccess, requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { appendAuditEvent, recordSecurityEvent } from '../services/audit.ts';
import { fireAndForget, sendFounderBillingEventEmail, sendOpsNotificationEmail, sendPaymentFailedEmail, sendSubscriptionChangedEmail, supportOpsEmail } from '../services/email.ts';
import { listUsage, loadEntitlement } from '../services/entitlements.ts';
import { disputeResolutionLost, recoveredAmountForReference, revokeSubscriptionAfterFullRecovery } from '../services/commercial/billingCorrections.ts';
import { fulfilMarketplacePurchaseInTransaction } from '../services/commercial/marketplaceFulfilment.ts';
import { getAutoTopupSettings, saveAutoTopupMandate } from '../services/commercial/autoTopup.ts';
import { recordSubscriptionMovement } from '../services/commercial/subscriptionMovements.ts';
import { normalizeProviderFeeMinor, postProviderFeeJournal } from '../services/commercial/providerFees.ts';
import { createCreditRecognitionScheduleInTransaction } from '../services/commercial/creditRecognition.ts';
import { activateSubscriptionFromTransaction, chargedUsdFromMinor, disablePaystackSubscription, enablePaystackSubscription, ensurePaystackPlan, expectedRenewalCharge, getPaystackMode, getPaystackSecret, getPaystackWebhookSecret, isPaystackConfigured, livePaystackInitializationAllowed, parsePaystackPlanName, paystackPlanName, periodEndAligned, settleSeatPurchaseTransaction, verifyPaystackTransaction } from '../services/paystack.ts';
import { protectSubscriptionCredentials, resolveSubscriptionCodeAndToken, subscriptionEmailTokenHash } from '../services/commercial/paystackCredentials.ts';
import { getPaymentProvider } from '../services/commercial/paystackProvider.ts';
import { billingPlanFromVersion, getActivePlanVersion, getAddonCatalog, getPlanVersionById, getPricingRule, listCurrencyRates, listPublicPlans, resolveCurrency } from '../services/commercial/catalog.ts';
import { getCreditPackage, getWallet, grantCredits, listCreditPackages, listCreditTransactions } from '../services/commercial/credits.ts';
import { generateInvoicePdf, getTaxConfiguration, issueCreditNote } from '../services/commercial/invoicing.ts';
import { scheduleDunning } from '../services/commercial/dunning.ts';
import { postLedgerEvent } from '../services/commercial/ledger.ts';
import { verifyMfaStepUpCode } from '../services/mfaStepUp.ts';
import {
  REFUND_POLICY_ACK_REQUIRED_CODE,
  REFUND_POLICY_ACK_REQUIRED_MESSAGE,
  refundPolicyAcknowledgementMetadata,
  refundPolicyErrorBody,
} from '../../domain/refundPolicy.ts';

interface CheckoutLineItem {
  kind: string;
  refKey: string;
  description: string;
  quantity: number;
  unitAmountMinor: number;
  amountMinor: number;
}

function buildCheckoutMetadata(
  quote: BillingQuote,
  addonCatalog: BillingAddonDef[],
  settlementCurrency: string,
  curDef: CurrencyDef,
  annualDiscountPercent: number,
  taxConfig: TaxConfiguration | null,
  minimumChargeUsd: number | undefined,
) {
  // Everything stored on the invoice/ledger must be denominated in the currency
  // actually charged. For currencies Paystack cannot settle (GBP/EUR) the quote
  // is converted to USD via totalUsd; subtotal/discount/tax must follow the same
  // conversion instead of staying in the quote currency.
  const factor = settlementCurrency === quote.currency ? curDef.rateFromUsd * curDef.minorFactor : 100;
  const lineItems: CheckoutLineItem[] = [
    {
      kind: 'plan',
      refKey: quote.planKey,
      description: `${quote.planName} plan`,
      quantity: quote.monthsBilled,
      unitAmountMinor: Math.round(quote.baseMonthlyUsd * factor),
      amountMinor: Math.round(quote.baseMonthlyUsd * quote.monthsBilled * factor),
    },
  ];
  if (quote.extraSeats > 0) {
    lineItems.push({
      kind: 'seat',
      refKey: 'extra_seats',
      description: 'Extra seats',
      quantity: quote.monthsBilled,
      unitAmountMinor: Math.round((quote.extraSeatsMonthlyUsd / quote.extraSeats) * factor),
      amountMinor: Math.round(quote.extraSeatsMonthlyUsd * quote.monthsBilled * factor),
    });
  }
  for (const key of quote.addonKeys) {
    const addon = addonCatalog.find((a) => a.key === key);
    if (!addon) continue;
    lineItems.push({
      kind: 'addon',
      refKey: addon.key,
      description: addon.name,
      quantity: quote.monthsBilled,
      unitAmountMinor: Math.round(addon.monthlyUsd * factor),
      amountMinor: Math.round(addon.monthlyUsd * quote.monthsBilled * factor),
    });
  }
  // A configured minimum charge can raise the amount due above the catalog
  // price. It must appear as its own line so invoice subtotal/discount/tax
  // reconcile to the amount actually captured.
  const afterDiscountUsd = quote.subtotalUsd - quote.annualDiscountUsd - quote.promoDiscountUsd - quote.prorationCreditUsd;
  const effectiveMinimumUsd = minimumChargeUsd != null ? Math.max(0, Math.floor(minimumChargeUsd)) : quote.subtotalUsd === 0 ? 0 : 1;
  const minimumAdjustmentUsd = Math.max(0, effectiveMinimumUsd - afterDiscountUsd);
  if (minimumAdjustmentUsd > 0) {
    lineItems.push({
      kind: 'minimum',
      refKey: 'minimum_charge',
      description: 'Minimum charge adjustment',
      quantity: 1,
      unitAmountMinor: Math.round(minimumAdjustmentUsd * factor),
      amountMinor: Math.round(minimumAdjustmentUsd * factor),
    });
  }
  if (quote.annualDiscountUsd > 0) {
    lineItems.push({
      kind: 'discount',
      refKey: 'annual_discount',
      description: `Annual discount (${annualDiscountPercent}%)`,
      quantity: 1,
      unitAmountMinor: -Math.round(quote.annualDiscountUsd * factor),
      amountMinor: -Math.round(quote.annualDiscountUsd * factor),
    });
  }
  if (quote.promoDiscountUsd > 0) {
    lineItems.push({
      kind: 'promo',
      refKey: quote.promoCode ?? 'promo',
      description: `Promo ${quote.promoCode ?? ''} (${quote.promoDiscountPercent}%)`.trim(),
      quantity: 1,
      unitAmountMinor: -Math.round(quote.promoDiscountUsd * factor),
      amountMinor: -Math.round(quote.promoDiscountUsd * factor),
    });
  }
  if (quote.prorationCreditUsd > 0) {
    lineItems.push({
      kind: 'proration',
      refKey: 'proration_credit',
      description: 'Upgrade proration credit',
      quantity: 1,
      unitAmountMinor: -Math.round(quote.prorationCreditUsd * factor),
      amountMinor: -Math.round(quote.prorationCreditUsd * factor),
    });
  }
  const sumItems = (kind: string, sign: 1 | -1) => lineItems.filter((item) => sign * item.amountMinor > 0 && (kind === '*' || item.kind === kind)).reduce((sum, item) => sum + item.amountMinor, 0);
  let subtotalMinor = sumItems('*', 1);
  let discountMinor = -sumItems('*', -1);
  const preTaxGrossMinor = subtotalMinor - discountMinor;
  const settlementTotalMinor = settlementCurrency === quote.currency ? quote.totalMinor : Math.round(quote.totalUsd * 100);
  let taxMinor = 0;
  if (taxConfig && taxConfig.ratePercent > 0) {
    if (taxConfig.inclusive) {
      // Inclusive tax: restate subtotal/discount excluding the embedded tax so
      // that subtotal - discount + tax === total, which is what the invoice
      // template and ledger posting assume (tax is not added on top).
      const taxBeforeDiscount = calculateTax(subtotalMinor, taxConfig).taxMinor;
      const taxAfterDiscount = calculateTax(preTaxGrossMinor, taxConfig).taxMinor;
      const netSubtotal = subtotalMinor - taxBeforeDiscount;
      const netDiscount = discountMinor - (taxBeforeDiscount - taxAfterDiscount);
      const restate = (items: CheckoutLineItem[], target: number, gross: number) => {
        if (items.length === 0 || gross === 0) return;
        let allocated = 0;
        items.forEach((item, index) => {
          if (index === items.length - 1) {
            item.amountMinor = target - allocated;
          } else {
            item.amountMinor = Math.round((item.amountMinor * target) / gross);
            allocated += item.amountMinor;
          }
          item.unitAmountMinor = item.quantity > 0 ? Math.round(item.amountMinor / item.quantity) : item.amountMinor;
        });
      };
      restate(lineItems.filter((item) => item.amountMinor > 0), netSubtotal, subtotalMinor);
      restate(lineItems.filter((item) => item.amountMinor < 0), netDiscount, discountMinor);
      subtotalMinor = netSubtotal;
      discountMinor = netDiscount;
      taxMinor = taxAfterDiscount;
    } else {
      // For USD fallback the FX-rounded total is authoritative; derive the tax
      // portion so the invoice lines always sum to the captured amount.
      taxMinor = Math.max(0, settlementTotalMinor - preTaxGrossMinor);
    }
  }
  return {
    quote: {
      subtotalMinor,
      discountMinor,
      annualDiscountMinor: -sumItems('discount', -1),
      promoDiscountMinor: -sumItems('promo', -1),
      prorationCreditMinor: -sumItems('proration', -1),
      taxMinor,
      taxName: quote.taxName,
      taxRatePercent: quote.taxRatePercent,
      taxInclusive: Boolean(taxConfig?.inclusive),
      minimumChargeUsd: effectiveMinimumUsd,
      currency: settlementCurrency,
      totalMinor: settlementTotalMinor,
      lineItems,
    },
  };
}

/**
 * Financial step-up guard for refunds: platform operators must have MFA enabled
 * and present a valid `x-mfa-step-up` code. Mirrors the platform commercial
 * refund route; customers (org_admin) must not be able to initiate provider
 * refunds against their own invoices.
 */
async function requireFinancialStepUp(req: AuthedRequest, res: Response): Promise<boolean> {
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

const quoteSchema = z.object({
  planKey: z.enum(['free', 'professional', 'team', 'network', 'enterprise']),
  billingCycle: z.enum(['monthly', 'annual']).default('annual'),
  currency: z.enum(['USD', 'NGN', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR']).default('USD'),
  extraSeats: z.number().int().min(0).max(750).default(0),
  addonKeys: z.array(z.string().max(60)).max(10).default([]),
  promoCode: z.string().max(40).optional().nullable(),
  idempotencyKey: z.string().max(120).optional(),
});

/**
 * Checkout initialization requires an explicit acknowledgement of the
 * no-refund policy before either a live Paystack transaction or a sandbox
 * transaction can be created. `z.literal(true)` rejects missing, false and
 * non-boolean values; the route returns a dedicated error code before any
 * database or provider work happens.
 */
export const checkoutInitializeSchema = quoteSchema.extend({
  channel: z.enum(['card', 'bank_transfer', 'ussd', 'mobile_money', 'bank']).default('card'),
  billingEmail: z.string().email().max(160).optional(),
  legalName: z.string().max(160).optional(),
  refundPolicyAcknowledged: z.literal(true, {
    error: REFUND_POLICY_ACK_REQUIRED_MESSAGE,
  }),
});

async function resolvePromo(code: string | null | undefined): Promise<{
  code: string | null;
  discountPercent: number;
  error?: string;
}> {
  const cleaned = (code || '').trim().toUpperCase();
  if (!cleaned) return { code: null, discountPercent: 0 };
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

function forwardedProto(req: Request): string {
  const raw = req.headers['x-forwarded-proto'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  const value = typeof first === 'string' ? first.split(',')[0].trim() : '';
  return /^https?$/.test(value) ? value : '';
}

function hostHeaderShape(req: Request): string {
  const hostHeader = String(req.headers.host || '').trim();
  return /^[a-zA-Z0-9.:\[\]-]+$/.test(hostHeader) ? hostHeader : '';
}

function getAppOrigin(req: Request): string {
  const hostHeader = hostHeaderShape(req);
  const hostname = hostHeader.split(':')[0].toLowerCase();
  const isLocalDev =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost');
  // Local dev follows the host the browser is actually on so spare-port
  // journeys (checkout callback, OAuth redirect_uri, invitation links) stay on
  // the booted origin; APP_URL still wins for production hostnames.
  if (isLocalDev && hostHeader) {
    const proto = forwardedProto(req) || req.protocol || 'http';
    return `${proto}://${hostHeader}`;
  }
  const configured = (process.env['APP_URL'] || '').trim().replace(/\/$/, '');
  if (configured && configured.startsWith('http')) return configured;
  const proto = forwardedProto(req) || req.protocol || 'http';
  const host = hostHeader || 'localhost:3000';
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

/**
 * Narrow webhook code-candidate window: subscription lookups by Paystack code resolve
 * the owning tenant before any tenant GUC exists, so they run under the narrow
 * app_bypass role with RLS gated open only for this window (app.webhook_resolve).
 */
async function withWebhookResolve<T>(fn: () => Promise<T>): Promise<T> {
  const ctx = tenantAls.getStore();
  if (!ctx) return fn();
  try {
    await ctx.client.query("SELECT set_config('app.webhook_resolve', 'on', false)");
  } catch { /* client already gone */ }
  try {
    return await fn();
  } finally {
    try { await ctx.client.query('RESET app.webhook_resolve'); } catch { /* client already gone */ }
  }
}

/**
 * C2: subscription.* webhook handlers serialize per subscription_code (org id
 * fallback) so duplicate/late deliveries of different event ids cannot interleave
 * last-write-wins on the same subscription row.
 */
function subscriptionWebhookLockKey(data: Record<string, unknown>, organizationId: string | null): string {
  const sub = (data['subscription'] && typeof data['subscription'] === 'object' ? data['subscription'] : {}) as Record<string, unknown>;
  const code = webhookString(data['subscription_code']) || webhookString(sub['subscription_code']) || '';
  if (code) return `paystack-sub:${code}`;
  return `paystack-sub-org:${organizationId || 'unknown'}`;
}

/** Paystack webhook payload createdAt, ISO-8601 when parseable, else null. */
function webhookEventCreatedAt(data: Record<string, unknown>): Date | null {
  const raw = webhookString(data['created_at']) || webhookString((data as Record<string, unknown>)['createdAt']);
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * C2 ordering guard: a stale provider event (older than the row's last write)
 * must not clobber newer state. Returns true when the event is stale and should
 * be skipped.
 */
function webhookEventStale(subUpdatedAt: Date | null | undefined, eventAt: Date | null): boolean {
  if (!eventAt) return false;
  if (!subUpdatedAt) return false;
  return eventAt.getTime() < subUpdatedAt.getTime();
}

const recentInvalidSignatures = new Map<string, number>();
function recentInvalidSignatureSeen(clientIp: string): boolean {
  const now = Date.now();
  const last = recentInvalidSignatures.get(clientIp);
  if (last !== undefined && now - last < 60_000) return true;
  if (recentInvalidSignatures.size >= 50_000) recentInvalidSignatures.clear();
  recentInvalidSignatures.set(clientIp, now);
  return false;
}
interface SeatPurchaseWebhookInput { reference: string; paid: number; currency: string; eventId: string; data: Record<string, unknown>; customer: Record<string, unknown>; auth: Record<string, unknown>; }

async function applySeatPurchaseWebhook(input: SeatPurchaseWebhookInput): Promise<{ organizationId: string | null; applied: boolean; response: { status: number; body: unknown } }> {
  const reject = (status: number, error: string) => ({ organizationId: null, applied: false, response: { status, body: { received: true, rejected: true, error } } });
  try {
    const [tx] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, input.reference)).limit(1);
    if (!tx) return reject(502, 'Seat purchase transaction not found; retryable.');
    if (input.currency !== tx.currency.toUpperCase() || input.paid !== tx.amountMinor) {
      await db.update(s.webhookEvents).set({ status: 'rejected', organizationId: tx.organizationId, payloadSummary: `Rejected seat purchase amount/currency ${input.currency}/${input.paid} vs ${tx.currency}/${tx.amountMinor}.` }).where(eq(s.webhookEvents.id, input.eventId));
      await recordSecurityEvent({ organizationId: tx.organizationId, severity: 'medium', eventType: 'billing.seat_purchase_amount_mismatch', summary: `Rejected seat purchase ${input.reference}: paid does not match initialized amount; retryable.` });
      return { organizationId: tx.organizationId, applied: false, response: { status: 502, body: { received: true, rejected: true, error: 'Seat purchase amount does not match initialized transaction; retryable webhook error recorded.' } } };
    }
    await settleSeatPurchaseTransaction(tx.id, {
      paidMinor: input.paid,
      currency: tx.currency,
      channel: webhookString(input.data['channel']) || tx.channel,
      gatewayResponse: webhookString(input.data['gateway_response']) || 'Webhook charge.success',
      actorLabel: 'Paystack Webhook',
      providerFeeMinor: normalizeProviderFeeMinor(input.data['fees'], Number(tx.amountMinor)),
    });
    await db.update(s.webhookEvents).set({ organizationId: tx.organizationId, status: 'processed', payloadSummary: `charge.success · seat purchase ref ${tx.reference}` }).where(eq(s.webhookEvents.id, input.eventId));
    return { organizationId: tx.organizationId, applied: true, response: { status: 200, body: { received: true } } };
  } catch (err) {
    console.error('Seat purchase webhook processing error:', err instanceof Error ? err.message : err);
    await db.update(s.webhookEvents).set({ status: 'rejected', payloadSummary: 'Seat purchase failed processing' }).where(eq(s.webhookEvents.id, input.eventId)).catch(() => undefined);
    return reject(502, 'Seat purchase processing error; retryable.');
  }
}

type OneOffSettlementResult =
  | { ok: true; organizationId: string; alreadySettled: boolean }
  | { ok: false; organizationId: string | null; status: number; error: string };

/**
 * Shared credit-package settlement used by BOTH the charge.success webhook and
 * the customer checkout verify endpoint. Credits are keyed by an idempotency
 * key and the ledger posting by `credit-purchase:<reference>`, so verify and a
 * following webhook settle exactly once. A one-off credit transaction must
 * never be routed into subscription activation.
 */
async function settleCreditPurchaseTransaction(
  tx: typeof s.paystackTransactions.$inferSelect,
  input: { paid: number; currency: string; feeMinor?: number | null },
): Promise<OneOffSettlementResult> {
  if (input.currency !== tx.currency.toUpperCase() || input.paid !== Number(tx.amountMinor)) {
    return { ok: false, organizationId: tx.organizationId, status: 502, error: 'Credit purchase amount does not match initialized transaction; retryable.' };
  }
  if (tx.planKey !== 'credit' || !tx.reference.startsWith('TSR-CREDIT')) {
    return { ok: false, organizationId: tx.organizationId, status: 422, error: 'Transaction is not a credit package purchase.' };
  }
  // Verify may already have settled this transaction before the webhook lands.
  // Returning alreadySettled keeps the webhook idempotent (it still marks the
  // webhook event processed) without granting credits or posting a ledger row
  // a second time.
  if (tx.status === 'success') return { ok: true, organizationId: tx.organizationId, alreadySettled: true };
  const providerFeeMinor = normalizeProviderFeeMinor(input.feeMinor, Number(tx.amountMinor));
  const packageId = Array.isArray(tx.addons) && typeof tx.addons[0] === 'string' ? tx.addons[0] : '';
  // Honor the grant terms snapshotted into the server-created transaction at
  // checkout. Admin edits to the package after the customer paid must not
  // change what they receive, and a deactivated package must still settle.
  const meta = (tx.metadata && typeof tx.metadata === 'object' ? tx.metadata : {}) as Record<string, unknown>;
  const snapshotCredits = Number(meta['credits']);
  const hasCreditsSnapshot = Number.isFinite(snapshotCredits) && snapshotCredits > 0;
  const snapshotExpiresInDays = typeof meta['expiresInDays'] === 'number' && Number.isFinite(meta['expiresInDays']) ? meta['expiresInDays'] : null;
  let grantAmount: number;
  let packageName: string;
  let expiresInDays: number | null;
  if (hasCreditsSnapshot) {
    grantAmount = Math.floor(snapshotCredits);
    expiresInDays = snapshotExpiresInDays;
    packageName = typeof meta['packageName'] === 'string' && meta['packageName'] ? meta['packageName'] : 'Credit package';
  } else {
    // Older transactions predate the snapshot: fall back to the package row,
    // including inactive packages (the customer already paid).
    const [pkg] = packageId ? await db.select().from(s.creditPackages).where(eq(s.creditPackages.id, packageId)).limit(1) : [];
    if (!pkg) return { ok: false, organizationId: tx.organizationId, status: 422, error: 'Credit package for this paid transaction no longer exists.' };
    grantAmount = pkg.credits;
    expiresInDays = pkg.expiresInDays ?? null;
    packageName = pkg.name;
  }
  if (!Number.isFinite(grantAmount) || grantAmount <= 0) {
    return { ok: false, organizationId: tx.organizationId, status: 422, error: 'Credit package has no grantable credits.' };
  }
  const expiresAt = expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000) : null;
  const grant = await grantCredits({
    organizationId: tx.organizationId,
    category: 'purchased',
    amount: grantAmount,
    reason: `Purchased ${packageName}`,
    expiresAt,
    idempotencyKey: `credit-purchase:${tx.reference}`,
    actor: 'Paystack Webhook',
    kind: 'purchase',
    referenceType: 'paystack_transaction',
    referenceId: tx.reference,
  });
  if (!tx.isDemo) {
    await db.transaction((scheduleTx) => createCreditRecognitionScheduleInTransaction(scheduleTx, {
      organizationId: tx.organizationId,
      creditTransactionId: grant.id,
      totalCredits: grantAmount,
      totalDeferredMinor: Number(tx.amountMinor),
      currency: tx.currency,
    }));
  }
  // G: ledger posting happens before the transaction is marked success and a
  // failure fails the settlement retryable, so the webhook event stays
  // unprocessed and Paystack retries instead of acked-processed-with-missing-ledger.
  if (!tx.isDemo) {
    try {
      await postLedgerEvent({
        organizationId: tx.organizationId,
        referenceType: 'payment',
        referenceId: tx.reference,
        currency: tx.currency,
        idempotencyKey: `credit-purchase:${tx.reference}`,
        entries: [
          { account: 'cash', debitMinor: Number(tx.amountMinor), description: `Credit package payment ${tx.reference}` },
          { account: 'deferred_revenue', creditMinor: Number(tx.amountMinor), description: `Credit package ${packageName}` },
        ],
      });
      if (providerFeeMinor && providerFeeMinor > 0) {
        await postProviderFeeJournal({ organizationId: tx.organizationId, reference: tx.reference, currency: tx.currency, feeMinor: providerFeeMinor });
      }
    } catch (e) {
      console.error('Credit purchase ledger posting failed:', e instanceof Error ? e.message : e);
      return { ok: false, organizationId: tx.organizationId, status: 502, error: 'Credit purchase ledger posting failed; retryable.' };
    }
  }
  await db.update(s.paystackTransactions).set({ status: 'success', paidAt: new Date(), gatewayResponse: 'Credit purchase settled via Paystack', ...(providerFeeMinor !== null ? { providerFeeMinor } : {}) }).where(and(eq(s.paystackTransactions.id, tx.id), ne(s.paystackTransactions.status, 'success')));
  return { ok: true, organizationId: tx.organizationId, alreadySettled: false };
}

async function applyCreditPurchaseWebhook(input: { reference: string; paid: number; currency: string; eventId: string; feeMinor?: number | null }): Promise<{ organizationId: string | null; applied: boolean; response: { status: number; body: unknown } }> {
  const [tx] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, input.reference)).limit(1);
  if (!tx) return { organizationId: null, applied: false, response: { status: 502, body: { received: true, rejected: true, error: 'Credit purchase transaction not found; retryable.' } } };
  const outcome = await settleCreditPurchaseTransaction(tx, { paid: input.paid, currency: input.currency, feeMinor: input.feeMinor });
  if (!outcome.ok) {
    await db.update(s.webhookEvents).set({ status: 'rejected', organizationId: outcome.organizationId, payloadSummary: `Rejected credit purchase: ${outcome.error}` }).where(eq(s.webhookEvents.id, input.eventId));
    return { organizationId: outcome.organizationId, applied: false, response: { status: outcome.status, body: { received: true, rejected: true, error: outcome.error } } };
  }
  await db.update(s.webhookEvents).set({ status: 'processed', organizationId: tx.organizationId, payloadSummary: `charge.success · credit purchase ref ${input.reference}` }).where(eq(s.webhookEvents.id, input.eventId));
  return { organizationId: tx.organizationId, applied: true, response: { status: 200, body: { received: true } } };
}

/**
 * Shared marketplace one-off settlement used by BOTH the charge.success webhook
 * and the checkout verify endpoint. The listing is resolved from the
 * server-initialized transaction (never the request) and the price/currency
 * must equal what was initialized. A one-off marketplace transaction must never
 * be routed into subscription activation.
 */
async function settleMarketplacePurchaseTransaction(
  tx: typeof s.paystackTransactions.$inferSelect,
  input: { paid: number; currency: string; feeMinor?: number | null },
  actor?: { userId: string | null; displayName: string },
): Promise<OneOffSettlementResult> {
  if (input.currency !== tx.currency.toUpperCase() || input.paid !== Number(tx.amountMinor)) {
    return { ok: false, organizationId: tx.organizationId, status: 502, error: 'Marketplace purchase amount does not match initialized transaction; retryable.' };
  }
  if (tx.planKey !== 'marketplace' || !tx.reference.startsWith('TSR-MKT-')) {
    return { ok: false, organizationId: tx.organizationId, status: 422, error: 'Transaction is not a marketplace purchase.' };
  }
  // Verify may already have settled this transaction before the webhook lands.
  if (tx.status === 'success') return { ok: true, organizationId: tx.organizationId, alreadySettled: true };
  const providerFeeMinor = normalizeProviderFeeMinor(input.feeMinor, Number(tx.amountMinor));
  const listingId = Array.isArray(tx.addons) && typeof tx.addons[0] === 'string' ? tx.addons[0] : '';
  const [listing] = listingId ? await db.select().from(s.marketplaceListings).where(eq(s.marketplaceListings.id, listingId)).limit(1) : [];
  // The listing was approved and priced when the server initialized this
  // transaction. A later retirement/unapproval must not strand a paid order
  // (Paystack would retry forever), so only a missing listing blocks settlement.
  if (!listing) {
    return { ok: false, organizationId: tx.organizationId, status: 422, error: `Marketplace listing ${listingId || 'unknown'} no longer exists.` };
  }
  await db.transaction(async (txDb) => {
    await txDb.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`marketplace-purchase:${tx.reference}`}))`);
    await txDb.update(s.paystackTransactions).set({ status: 'success', paidAt: new Date(), gatewayResponse: 'Marketplace purchase settled via Paystack', ...(providerFeeMinor !== null ? { providerFeeMinor } : {}) }).where(and(eq(s.paystackTransactions.id, tx.id), ne(s.paystackTransactions.status, 'success')));
    const [existingPurchase] = await txDb.select().from(s.marketplacePurchases).where(eq(s.marketplacePurchases.providerReference, tx.reference)).limit(1);
    let purchase = existingPurchase;
    if (!existingPurchase) {
      [purchase] = await txDb.insert(s.marketplacePurchases).values({ id: `mp_${crypto.randomBytes(6).toString('hex')}`, organizationId: tx.organizationId, listingId: listing.id, status: 'active', providerReference: tx.reference }).returning();
    }
    if (purchase) await fulfilMarketplacePurchaseInTransaction(txDb, purchase.id, actor?.userId);
    // G: ledger entries post inside the settlement transaction; a failure rolls
    // the whole settlement back so the webhook stays retryable instead of
    // acked-processed with a missing cash entry.
    if (!tx.isDemo) {
      await postLedgerEvent({ organizationId: tx.organizationId, referenceType: 'payment', referenceId: tx.reference, currency: tx.currency, idempotencyKey: `marketplace-purchase:${tx.reference}`, entries: [{ account: 'cash', debitMinor: Number(tx.amountMinor), description: `Marketplace purchase ${tx.reference}` }, { account: 'marketplace_revenue', creditMinor: Number(tx.amountMinor), description: listing.name }] }, txDb);
      if (providerFeeMinor && providerFeeMinor > 0) {
        await postProviderFeeJournal({ organizationId: tx.organizationId, reference: tx.reference, currency: tx.currency, feeMinor: providerFeeMinor }, txDb);
      }
    }
  });
  await appendAuditEvent({ organizationId: tx.organizationId, actorUserId: actor?.userId ?? null, actorLabel: actor?.displayName ?? 'Paystack Webhook', action: 'billing.marketplace_purchase_settled', resourceType: 'marketplace_purchase', resourceId: tx.reference, summary: `Marketplace purchase ${listing.name} settled.`, isDemo: tx.isDemo });
  return { ok: true, organizationId: tx.organizationId, alreadySettled: false };
}

async function applyMarketplacePurchaseWebhook(input: { reference: string; paid: number; currency: string; eventId: string; feeMinor?: number | null }): Promise<{ organizationId: string | null; applied: boolean; response: { status: number; body: unknown } }> {
  const [tx] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, input.reference)).limit(1);
  if (!tx) return { organizationId: null, applied: false, response: { status: 502, body: { received: true, rejected: true, error: 'Marketplace purchase transaction not found; retryable.' } } };
  const outcome = await settleMarketplacePurchaseTransaction(tx, { paid: input.paid, currency: input.currency, feeMinor: input.feeMinor });
  if (!outcome.ok) {
    await db.update(s.webhookEvents).set({ status: 'rejected', organizationId: outcome.organizationId, payloadSummary: `Rejected marketplace purchase: ${outcome.error}` }).where(eq(s.webhookEvents.id, input.eventId));
    return { organizationId: outcome.organizationId, applied: false, response: { status: outcome.status, body: { received: true, rejected: true, error: outcome.error } } };
  }
  await db.update(s.webhookEvents).set({ status: 'processed', organizationId: tx.organizationId, payloadSummary: `charge.success · marketplace purchase ref ${input.reference}` }).where(eq(s.webhookEvents.id, input.eventId));
  return { organizationId: tx.organizationId, applied: true, response: { status: 200, body: { received: true } } };
}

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
      const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
      if (!recentInvalidSignatureSeen(clientIp)) {
        await bypassScope(() => db.insert(s.webhookEvents).values({ id: `wev_${crypto.randomBytes(6).toString('hex')}`, organizationId: null, providerKey: 'paystack', eventType: 'invalid_signature', signatureVerified: false, status: 'rejected', payloadSummary: 'Rejected invalid Paystack signature.' }).catch((e) => console.error('Webhook event insert failed:', e instanceof Error ? e.message : e)));
        await recordSecurityEvent({ organizationId: null, severity: 'low', eventType: 'webhook.invalid_signature', summary: `Rejected webhook request with invalid Paystack signature from ${clientIp}.` }).catch((e) => console.error('Invalid signature security event failed:', e instanceof Error ? e.message : e));
      }
      res.status(401).json({ error: 'Invalid webhook signature.' }); return;
    }
    let parsed: { event?: string; data?: Record<string, unknown> } = {};
    try { parsed = JSON.parse(rawBody.toString('utf8')); } catch { res.status(400).json({ error: 'Malformed webhook payload.' }); return; }
    const paystackWebhookSchema = z
      .object({
        event: z.string().min(1),
        data: z.record(z.string(), z.unknown()).optional(),
      })
      .strict();
    const webhookParsed = paystackWebhookSchema.safeParse(parsed);
    if (!webhookParsed.success) {
      res.status(400).json({ error: firstFieldMessage(webhookParsed.error, 'Malformed webhook payload.') });
      return;
    }
    const eventType = String(webhookParsed.data.event || 'unknown');
    const data = (webhookParsed.data.data || {}) as Record<string, unknown>;
    const nestedTransaction = (data['transaction'] && typeof data['transaction'] === 'object' ? data['transaction'] : {}) as Record<string, unknown>;
    const reference = webhookString(data['reference']) || webhookString(nestedTransaction['reference']) || (typeof data['transaction'] === 'string' ? data['transaction'] : '');
    const customer = (data['customer'] && typeof data['customer'] === 'object' ? data['customer'] : {}) as Record<string, unknown>;
    const planObj = (data['plan'] && typeof data['plan'] === 'object' ? data['plan'] : {}) as Record<string, unknown>;
    const metadata = (data['metadata'] && typeof data['metadata'] === 'object' ? data['metadata'] : {}) as Record<string, unknown>;
    const auth = (data['authorization'] && typeof data['authorization'] === 'object' ? data['authorization'] : {}) as Record<string, unknown>;
    const fingerprint = `${eventType}:${webhookString(data['id']) || webhookString(data['invoice_code']) || reference || webhookString(data['subscription_code']) || webhookString(customer['customer_code'])}`;
    const eventId = `wev_${crypto.createHash('sha256').update(fingerprint || rawBody.toString('utf8')).digest('hex').slice(0, 24)}`;
    const claim = await withWebhookResolve(() => bypassScope(async () => {
      return db.transaction(async (txDb) => {
        await txDb.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${eventId}))`);
        const ins = await txDb.insert(s.webhookEvents).values({ id: eventId, organizationId: null, providerKey: 'paystack', eventType, signatureVerified: true, status: 'processing', payloadSummary: reference ? `${eventType} · ref ${reference}` : eventType }).onConflictDoNothing().returning({ id: s.webhookEvents.id });
        if (ins.length) return { duplicate: false };
        const [existing] = await txDb.select().from(s.webhookEvents).where(eq(s.webhookEvents.id, eventId));
        if (existing?.status === 'processed') return { duplicate: true };
        // C-08: a worker that crashed after claiming leaves "processing" forever.
        // Reclaim only after a 5-minute lease so a concurrent live handler is not
        // duplicated; received rows are immediately reclaimable.
        const staleBefore = new Date(Date.now() - 5 * 60_000);
        const reclaimed = await txDb
          .update(s.webhookEvents)
          .set({ status: 'processing', attempts: sql`${s.webhookEvents.attempts} + 1` })
          .where(
            and(
              eq(s.webhookEvents.id, eventId),
              ne(s.webhookEvents.status, 'processed'),
              or(ne(s.webhookEvents.status, 'processing'), lt(s.webhookEvents.createdAt, staleBefore)),
            ),
          )
          .returning({ id: s.webhookEvents.id });
        return { duplicate: reclaimed.length === 0 };
      });
    }));
    if (claim.duplicate) { res.status(200).json({ received: true, duplicate: true }); return; }
    const result = await (async () => {
      let orgId: string | null = null;
      let unhandledEvent: string | null = null;
      try {
        const parsedPlan = parsePaystackPlanName(webhookString(planObj['name']));
        const scopeCandidate = async (orgId: string | null): Promise<void> => { await scopeRequestTenant(orgId); };
        const resolveOrg = async () => {
          // Org resolution runs tenant-scoped with RLS on: every candidate scopes the
          // request client's app.tenant_id to the candidate org before reading, so a bug
          // or crafted metadata can never read another tenant's rows role-bypassed.
          const metaOrg = webhookString(metadata['organization_id']);
          if (metaOrg) {
            await scopeCandidate(metaOrg);
            const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, metaOrg));
            if (sub) return { organizationId: metaOrg, subscription: sub };
            await scopeCandidate(null);
          }
          if (parsedPlan?.organizationId) {
            await scopeCandidate(parsedPlan.organizationId);
            const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, parsedPlan.organizationId));
            if (sub) return { organizationId: parsedPlan.organizationId, subscription: sub };
            await scopeCandidate(null);
          }
          if (reference) {
            const [tx] = await bypassScope(() => db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, reference)), { strictOrg: true });
            if (tx) {
              await scopeCandidate(tx.organizationId);
              const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, tx.organizationId));
              return { organizationId: tx.organizationId, subscription: sub ?? null };
            }
          }
          const subCode = webhookString(data['subscription_code']);
          const emailToken = webhookString(data['email_token']);
          if (subCode || emailToken) {
            const subscriptionLookup = [
              ...(subCode ? [eq(s.subscriptions.paystackSubscriptionCode, subCode), like(s.subscriptions.paystackSubscriptionCode, `${subCode}|%`)] : []),
              ...(emailToken
                ? [
                    eq(s.subscriptions.paystackEmailTokenHash, subscriptionEmailTokenHash(emailToken)),
                    like(s.subscriptions.paystackSubscriptionCode, `%|${emailToken}`),
                  ]
                : []),
            ];
            const [sub] = await withWebhookResolve(() => bypassScope(() => db.select().from(s.subscriptions).where(or(...subscriptionLookup))));
            if (sub) { await scopeCandidate(sub.organizationId); return { organizationId: sub.organizationId, subscription: sub }; }
          }
          const custCode = webhookString(customer['customer_code']);
          if (custCode) {
            const [sub] = await withWebhookResolve(() => bypassScope(() => db.select().from(s.subscriptions).where(eq(s.subscriptions.paystackCustomerCode, custCode))));
            if (sub) { await scopeCandidate(sub.organizationId); return { organizationId: sub.organizationId, subscription: sub }; }
          }
          return { organizationId: null, subscription: null };
        };
        const resolved = await resolveOrg(); orgId = resolved.organizationId;
        if (eventType === 'charge.success') {
          const paid = Number(data['amount'] || 0); const currency = String(data['currency'] || '').toUpperCase();
          const feeMinor = normalizeProviderFeeMinor(data['fees'], paid);
          if (reference && reference.startsWith('TSR-SEAT')) {
            const seatOutcome = await applySeatPurchaseWebhook({ reference, paid, currency, eventId, data, customer, auth });
            orgId = seatOutcome.organizationId;
            return seatOutcome.response;
          }
          if (reference && reference.startsWith('TSR-CREDIT')) {
            const creditOutcome = await applyCreditPurchaseWebhook({ reference, paid, currency, eventId, feeMinor });
            orgId = creditOutcome.organizationId;
            return creditOutcome.response;
          }
          if (reference && reference.startsWith('TSR-MKT-')) {
            const marketplaceOutcome = await applyMarketplacePurchaseWebhook({ reference, paid, currency, eventId, feeMinor });
            orgId = marketplaceOutcome.organizationId;
            return marketplaceOutcome.response;
          }
          let tx: typeof s.paystackTransactions.$inferSelect | null = null;
          if (reference) { const [row] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, reference)); tx = row ?? null; }
          if (!tx && resolved.organizationId && resolved.subscription && reference) {
            if (resolved.subscription.status === 'cancelled' || resolved.subscription.cancelAtPeriodEnd === true) {
              await db.update(s.webhookEvents).set({ status: 'rejected', organizationId: resolved.organizationId, payloadSummary: `Rejected renewal for cancelled subscription ${reference}.` }).where(eq(s.webhookEvents.id, eventId));
              await recordSecurityEvent({ organizationId: resolved.organizationId, severity: 'medium', eventType: 'billing.renewal_cancelled_subscription', summary: `Refused Paystack renewal ${reference}: subscription is cancelled or scheduled to cancel; renewal not applied.` });
              fireAndForget('renewal-cancelled-founder', () => sendOpsNotificationEmail(supportOpsEmail(), `Refused Paystack renewal for cancelled subscription`, reference || eventId, [['Subscription', resolved.subscription.id], ['Reference', reference || '']], `Renewal charge ${reference} refused: subscription is cancelled or scheduled to cancel.`));
              return { status: 200, body: { received: true, rejected: true } };
            }
            const exp = await expectedRenewalCharge(resolved.subscription);
            if (currency !== exp.currency || paid !== exp.amountMinor) { await bypassScope(() => db.update(s.webhookEvents).set({ status: 'rejected', organizationId: resolved.organizationId, payloadSummary: `Rejected renewal ${currency}/${paid}.` }).where(eq(s.webhookEvents.id, eventId))); await recordSecurityEvent({ organizationId: resolved.organizationId, severity: 'medium', eventType: 'billing.renewal_amount_mismatch', summary: `Rejected Paystack renewal ${reference} with unexpected amount/currency; retryable.` }); return { status: 502, body: { received: true, rejected: true, error: 'Renewal amount does not match expected catalog charge; retryable webhook error recorded.' } }; }
            const renewalUsd = chargedUsdFromMinor(paid, currency);
            const [inserted] = await db.insert(s.paystackTransactions).values({ id: `ptx_${crypto.randomBytes(6).toString('hex')}`, organizationId: resolved.organizationId, userId: null, reference, planKey: resolved.subscription.planKey, billingCycle: resolved.subscription.billingCycle, currency: exp.currency, amountMinor: paid, amountUsd: renewalUsd, extraSeats: resolved.subscription.extraSeats, addons: Array.isArray(resolved.subscription.addons) ? resolved.subscription.addons : [], channel: String(data['channel'] || 'card'), status: 'initialized', mode: 'live', gatewayResponse: 'Renewal charge.success received', isDemo: false }).onConflictDoNothing().returning();
            tx = inserted ?? (await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.reference, reference)))[0] ?? null;
          }
          if (tx) {
            orgId = tx.organizationId;
            // W-02: a pre-existing transaction row must not resurrect a cancelled or
            // cancel-at-period-end subscription. Webhook-initialized renewal rows
            // carry no payer (userId null); a deliberate checkout row keeps userId
            // set and legitimately reactivates cancelled rows (R3-C-02). Refuse the
            // stale renewal before any grant.
            {
              const [subForTx] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, tx.organizationId)).limit(1);
              if (subForTx && !tx.userId && (subForTx.status === 'cancelled' || subForTx.cancelAtPeriodEnd === true)) {
                await db.update(s.webhookEvents).set({ status: 'rejected', organizationId: tx.organizationId, payloadSummary: `Rejected stale renewal for cancelled subscription ${reference}.` }).where(eq(s.webhookEvents.id, eventId));
                await recordSecurityEvent({ organizationId: tx.organizationId, severity: 'medium', eventType: 'billing.renewal_cancelled_subscription', summary: `Refused stale Paystack renewal ${reference}: subscription is cancelled or scheduled to cancel; renewal not applied.` });
                fireAndForget('renewal-cancelled-founder', () => sendOpsNotificationEmail(supportOpsEmail(), `Refused stale Paystack renewal for cancelled subscription`, reference || eventId, [['Subscription', subForTx.id], ['Reference', reference || '']], `Renewal charge ${reference} refused: subscription is cancelled or scheduled to cancel.`));
                return { status: 200, body: { received: true, rejected: true } };
              }
            }
            if (currency !== tx.currency.toUpperCase() || paid !== tx.amountMinor) {
              await bypassScope(() => db.update(s.webhookEvents).set({ status: 'rejected', organizationId: tx.organizationId, payloadSummary: `Rejected charge.success amount/currency ${currency}/${paid} vs expected ${tx.currency}/${tx.amountMinor}.` }).where(eq(s.webhookEvents.id, eventId)));
              await recordSecurityEvent({ organizationId: tx.organizationId, severity: 'medium', eventType: 'billing.charge_amount_mismatch', summary: `Rejected charge.success ${reference}: paid ${currency} ${paid} does not equal expected ${tx.currency} ${tx.amountMinor}; transaction left retryable.` });
              fireAndForget('charge-mismatch-founder', () => sendOpsNotificationEmail(supportOpsEmail(), `Rejected Paystack charge.success amount mismatch`, reference || eventId, [['Reference', reference || ''], ['Paid', `${currency} ${paid}`], ['Expected', `${tx.currency} ${tx.amountMinor}`]], `Under/overpayment rejected; Paystack retries.`));
              return { status: 502, body: { received: true, rejected: true, error: 'Charge amount does not match the initialized transaction; retryable webhook error recorded.' } };
            }
            await activateSubscriptionFromTransaction(tx.id, { actorLabel: 'Paystack Webhook', channel: String(data['channel'] || tx.channel), gatewayResponse: String(data['gateway_response'] || 'Webhook charge.success'), cardBrand: webhookString(auth['brand']) || webhookString(auth['card_type']) || null, cardLast4: webhookString(auth['last4']) || null, cardBank: webhookString(auth['bank']) || null, customerCode: webhookString(customer['customer_code']) || null, authorizationCode: webhookString(auth['authorization_code']) || null, expMonth: Number.isFinite(Number(auth['exp_month'])) ? Number(auth['exp_month']) : null, expYear: Number.isFinite(Number(auth['exp_year'])) ? Number(auth['exp_year']) : null, providerFeeMinor: data['fees'] !== undefined && data['fees'] !== null && Number.isFinite(Number(data['fees'])) ? Number(data['fees']) : null });
          } else if (reference) {
            // R3-C-12: never silently accept a paid charge that matched no local
            // transaction or subscription. Surface it for reconciliation.
            const safeRef = reference.slice(0, 120);
            console.error(`Orphan Paystack charge.success ${safeRef}: matched no local transaction or subscription.`);
            fireAndForget('orphan-charge-founder', () =>
              sendOpsNotificationEmail(supportOpsEmail(), 'Orphan Paystack charge.success', safeRef, [['Reference', safeRef], ['Amount', `${currency} ${paid}`]], 'Paid webhook matched no local transaction; investigate and reconcile manually.'),
            );
            return { status: 200, body: { received: true, unmatched: true } };
          }
        } else if (eventType === 'subscription.create' && resolved.organizationId) {
          await db.transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${subscriptionWebhookLockKey(data, resolved.organizationId)}))`);
            const [sub] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, resolved.organizationId!)).limit(1).for('update');
            if (!sub) return;
            const eventAt = webhookEventCreatedAt(data);
            if (webhookEventStale(sub.updatedAt, eventAt)) return;
            const subCode = webhookString(data['subscription_code']); const token = webhookString(data['email_token']); const next = webhookString(data['next_payment_date']); const nextDate = next && !Number.isNaN(new Date(next).getTime()) ? new Date(next) : null;
            // C2: never resurrect a different (older) subscription code over the
            // stored one; codes/customer/renewal only move forward.
            const storedCode = webhookString(sub.paystackSubscriptionCode);
            if (subCode && storedCode && storedCode !== subCode) return;
            const custCode = webhookString(customer['customer_code']);
            const storedCust = webhookString(sub.paystackCustomerCode);
            const renewsNewer = !nextDate || !sub.renewsAt || nextDate.getTime() > sub.renewsAt.getTime();
            if (subCode || custCode || (nextDate && renewsNewer)) {
              await tx
                .update(s.subscriptions)
                .set({
                  ...(token ? protectSubscriptionCredentials(subCode, token) : subCode ? { paystackSubscriptionCode: subCode } : {}),
                  ...(custCode && (!storedCust || storedCust === custCode) ? { paystackCustomerCode: custCode } : {}),
                  ...(nextDate && renewsNewer ? { renewsAt: nextDate } : {}),
                  updatedAt: new Date(),
                })
                .where(eq(s.subscriptions.organizationId, resolved.organizationId!));
            }
          });
        } else if (eventType === 'subscription.not_renew' && resolved.organizationId) {
          await db.transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${subscriptionWebhookLockKey(data, resolved.organizationId)}))`);
            const [sub] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, resolved.organizationId!)).limit(1).for('update');
            if (!sub) return;
            const eventAt = webhookEventCreatedAt(data);
            if (webhookEventStale(sub.updatedAt, eventAt)) return;
            // C2: conditional write - only a subscription that still renews can be
            // told to stop renewing; enable's cancelAtPeriodEnd=false cannot be
            // resurrected by a stale not_renew.
            await tx
              .update(s.subscriptions)
              .set({ cancelAtPeriodEnd: true, updatedAt: new Date() })
              .where(
                and(
                  eq(s.subscriptions.organizationId, resolved.organizationId!),
                  eq(s.subscriptions.cancelAtPeriodEnd, false),
                  ne(s.subscriptions.status, 'cancelled'),
                ),
              );
          });
        }
        else if (eventType === 'subscription.enable' && resolved.organizationId) {
          const enableLock = subscriptionWebhookLockKey(data, resolved.organizationId);
          await db.execute(sql`SELECT pg_advisory_lock(hashtext(${enableLock}))`);
          try {
            await db.transaction(async (tx) => {
              const [previous] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, resolved.organizationId!)).limit(1).for('update');
              if (!previous) return;
              const eventAt = webhookEventCreatedAt(data);
              if (webhookEventStale(previous.updatedAt, eventAt)) return;
              const now = new Date();
              const [next] = await tx.update(s.subscriptions).set({ status: 'active', cancelAtPeriodEnd: false, cancelledReason: null, trialStartAt: null, trialEndsAt: null, updatedAt: now }).where(eq(s.subscriptions.organizationId, resolved.organizationId!)).returning();
              if (next) await recordSubscriptionMovement(tx, { previous, next, sourceReference: `paystack:${eventType}:${eventId}`, occurredAt: now });
            });
          } finally {
            await db.execute(sql`SELECT pg_advisory_unlock(hashtext(${enableLock}))`).catch(() => undefined);
          }
        }
        else if (eventType === 'subscription.disable' && resolved.organizationId) {
          const disableLock = subscriptionWebhookLockKey(data, resolved.organizationId);
          await db.execute(sql`SELECT pg_advisory_lock(hashtext(${disableLock}))`);
          try {
            await db.transaction(async (tx) => {
              const [previous] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, resolved.organizationId!)).limit(1).for('update');
              if (!previous) return;
              const eventAt = webhookEventCreatedAt(data);
              if (webhookEventStale(previous.updatedAt, eventAt)) return;
              const now = new Date();
              const [next] = await tx.update(s.subscriptions).set({ status: 'cancelled', cancelAtPeriodEnd: true, cancelledReason: 'Paystack subscription disabled', updatedAt: now }).where(eq(s.subscriptions.organizationId, resolved.organizationId!)).returning();
              if (next) await recordSubscriptionMovement(tx, { previous, next, sourceReference: `paystack:${eventType}:${eventId}`, occurredAt: now });
            });
          } finally {
            await db.execute(sql`SELECT pg_advisory_unlock(hashtext(${disableLock}))`).catch(() => undefined);
          }
        }
        else if (eventType === 'invoice.payment_failed' && resolved.organizationId) {
          const failedLock = subscriptionWebhookLockKey(data, resolved.organizationId);
          await db.execute(sql`SELECT pg_advisory_lock(hashtext(${failedLock}))`);
          try {
            await db.transaction(async (tx) => {
              const [subRow] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, resolved.organizationId!)).limit(1).for('update');
              if (!subRow) return;
              const eventAt = webhookEventCreatedAt(data);
              if (webhookEventStale(subRow.updatedAt, eventAt)) return;
              await tx
                .update(s.subscriptions)
                .set({ status: 'past_due', updatedAt: new Date() })
                .where(
                  and(
                    eq(s.subscriptions.organizationId, resolved.organizationId!),
                    ne(s.subscriptions.status, 'cancelled'),
                    ne(s.subscriptions.status, 'past_due'),
                  ),
                );
            });
          } finally {
            await db.execute(sql`SELECT pg_advisory_unlock(hashtext(${failedLock}))`).catch(() => undefined);
          }
          if (resolved.subscription?.id) {
            await scheduleDunning({
              organizationId: resolved.organizationId,
              subscriptionId: resolved.subscription.id,
              invoiceId: typeof data['invoice_code'] === 'string' ? data['invoice_code'] : null,
            }).catch((err) => console.error('Dunning schedule failed:', err instanceof Error ? err.message : err));
          }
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
              const correctionIdentity = webhookString(data['refund_reference']) || webhookString(data['id']) || eventId;
              const [existingAdjustment] = await db
                .select({ id: s.billingAdjustments.id })
                .from(s.billingAdjustments)
                .where(and(eq(s.billingAdjustments.organizationId, tx.organizationId), or(eq(s.billingAdjustments.paystackEventId, eventId), eq(s.billingAdjustments.providerEventId, eventId))))
                .limit(1);
              if (!existingAdjustment) {
                // Reconcile provider refund events with the request reservation
                // written by requestRefund (paystackEventId = "refundreq:<key>").
                // Updating that reservation instead of inserting a second row keeps
                // the cumulative refunded total from double-counting one refund.
                const [reservation] = eventType === 'refund.pending'
                  ? []
                  : await db
                      .select()
                      .from(s.billingAdjustments)
                      .where(
                        and(
                          eq(s.billingAdjustments.organizationId, tx.organizationId),
                          eq(s.billingAdjustments.reference, reference),
                          eq(s.billingAdjustments.kind, 'refund'),
                          eq(s.billingAdjustments.status, 'pending'),
                          like(s.billingAdjustments.paystackEventId, 'refundreq:%'),
                          eq(s.billingAdjustments.amountMinor, amountMinor),
                          isNull(s.billingAdjustments.providerEventId),
                        ),
                      )
                      .limit(1);
                if (reservation) {
                  const providerMessage = webhookString(data['gateway_response']);
                  await db
                    .update(s.billingAdjustments)
                    .set({
                      status,
                      providerEventId: eventId,
                      providerObjectId: correctionIdentity,
                      gatewayResponse: [reservation.gatewayResponse, providerMessage].filter(Boolean).join(' · ') || eventType,
                      updatedAt: new Date(),
                    })
                    .where(eq(s.billingAdjustments.id, reservation.id));
                } else {
                  await db.insert(s.billingAdjustments).values({
                    id: `badj_${crypto.randomBytes(6).toString('hex')}`,
                    organizationId: tx.organizationId,
                    reference,
                    kind: 'refund',
                    status,
                    amountMinor,
                    currency,
                    paystackEventId: eventId,
                    providerEventId: eventId,
                    providerObjectId: correctionIdentity,
                    reason: webhookString(data['merchant_note']) || webhookString(data['customer_note']) || eventType,
                    gatewayResponse: webhookString(data['gateway_response']) || eventType,
                    isDemo: tx.isDemo,
                  });
                }
              }
              if (eventType === 'refund.processed') {
                const [refundInvoice] = await db.select().from(s.invoices).where(and(eq(s.invoices.paystackReference, reference), eq(s.invoices.organizationId, tx.organizationId))).limit(1);
                if (refundInvoice) {
                  const reason = webhookString(data['merchant_note']) || webhookString(data['customer_note']) || eventType;
                  // A paid invoice is never erased or voided by a refund. The
                  // correction is the credit note plus its ledger entry; the
                  // source reference makes webhook retries idempotent.
                  await issueCreditNote({
                    invoiceId: refundInvoice.id,
                    amountMinor,
                    reason,
                    actor: null,
                    sourceRef: `refund:${correctionIdentity}`,
                  });
                  const recovered = await recoveredAmountForReference(tx.organizationId, reference);
                  const fullyRefunded = recovered >= Number(refundInvoice.amountPaidMinor || refundInvoice.amountMinor);
                  await db
                    .update(s.paystackTransactions)
                    .set(fullyRefunded
                      ? { status: 'refunded', gatewayResponse: 'Paystack refund processed' }
                      : { gatewayResponse: `Partial refund processed (${currency} ${(amountMinor / 100).toFixed(2)})` })
                    .where(eq(s.paystackTransactions.id, tx.id));
                  if (fullyRefunded && !tx.isDemo && amountMinor > 0) {
                    await revokeSubscriptionAfterFullRecovery(tx.organizationId, `Full refund processed for ${reference}`, reference);
                  }
                } else {
                  // No local invoice to correct: retain the payment record and
                  // surface the provider status for finance reconciliation.
                  await db.update(s.paystackTransactions).set({ gatewayResponse: 'Paystack refund processed; no linked invoice' }).where(eq(s.paystackTransactions.id, tx.id));
                }
              }
              await appendAuditEvent({ organizationId: tx.organizationId, actorUserId: null, actorLabel: 'Paystack Webhook', action: `billing.${eventType}`, resourceType: 'paystack_transaction', resourceId: reference, summary: `${eventType} recorded for ${currency} ${(amountMinor / 100).toFixed(2)} (${status}).`, isDemo: tx.isDemo });
              fireAndForget('refund-founder', () => sendFounderBillingEventEmail(`Refund ${status}`, { organizationName: '', plan: '', amount: `${currency} ${(amountMinor / 100).toFixed(2)}`, reference: reference || undefined, status, email: undefined }));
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
              const disputeIdentity = webhookString(data['id']) || eventId;
              if (eventType !== 'charge.dispute.remind') {
                const [existingAdjustment] = await db
                  .select({ id: s.billingAdjustments.id })
                  .from(s.billingAdjustments)
                  .where(and(eq(s.billingAdjustments.organizationId, tx.organizationId), or(eq(s.billingAdjustments.paystackEventId, eventId), eq(s.billingAdjustments.providerEventId, eventId))))
                  .limit(1);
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
                    providerEventId: eventId,
                    providerObjectId: disputeIdentity,
                    reason: webhookString(data['reason']) || webhookString(data['merchant_note']) || eventType,
                    gatewayResponse: resolution || eventType,
                    isDemo: tx.isDemo,
                  });
                }
              }
              if (eventType === 'charge.dispute.create') {
                await recordSecurityEvent({ organizationId: tx.organizationId, severity: 'high', eventType: 'billing.dispute_created', summary: `Paystack dispute created on transaction ${reference}.` });
              }
              if (eventType === 'charge.dispute.resolve' && disputeResolutionLost(resolution)) {
                const [disputeInvoice] = await db.select().from(s.invoices).where(and(eq(s.invoices.paystackReference, reference), eq(s.invoices.organizationId, tx.organizationId))).limit(1);
                if (disputeInvoice) {
                  await issueCreditNote({
                    invoiceId: disputeInvoice.id,
                    amountMinor,
                    reason: `Merchant-lost dispute (${resolution})`,
                    actor: null,
                    sourceRef: `dispute:${disputeIdentity}`,
                  });
                  const recovered = await recoveredAmountForReference(tx.organizationId, reference);
                  const fullyRecovered = recovered >= Number(disputeInvoice.amountPaidMinor || disputeInvoice.amountMinor);
                  await db
                    .update(s.paystackTransactions)
                    .set(fullyRecovered
                      ? { status: 'refunded', gatewayResponse: `Dispute resolved: ${resolution}` }
                      : { gatewayResponse: `Partial dispute loss: ${resolution}` })
                    .where(eq(s.paystackTransactions.id, tx.id));
                  if (fullyRecovered && !tx.isDemo && amountMinor > 0) {
                    await revokeSubscriptionAfterFullRecovery(tx.organizationId, `Merchant-lost dispute resolved ${resolution} for ${reference}`, reference);
                  }
                } else {
                  await db.update(s.paystackTransactions).set({ gatewayResponse: `Dispute resolved: ${resolution}; no linked invoice` }).where(eq(s.paystackTransactions.id, tx.id));
                }
              }
              await appendAuditEvent({ organizationId: tx.organizationId, actorUserId: null, actorLabel: 'Paystack Webhook', action: `billing.${eventType}`, resourceType: 'paystack_transaction', resourceId: reference, summary: `${eventType} recorded${resolution ? ` (${resolution})` : ''} for ${currency} ${(amountMinor / 100).toFixed(2)}.`, isDemo: tx.isDemo });
              fireAndForget('dispute-founder', () => sendFounderBillingEventEmail(`Dispute ${eventType}${resolution ? ` (${resolution})` : ''}`, { organizationName: '', plan: '', amount: `${currency} ${(amountMinor / 100).toFixed(2)}`, reference: reference || undefined, status, email: undefined }));
            }
          }
        } else if (eventType === 'charge.failed' && reference) await db.update(s.paystackTransactions).set({ status: 'failed', gatewayResponse: String(data['gateway_response'] || 'Charge failed') }).where(and(eq(s.paystackTransactions.reference, reference), eq(s.paystackTransactions.status, 'initialized')));
        else if (eventType.startsWith('transfer.')) {
          const transferCode = webhookString(data['transfer_code']) || webhookString(data['id']) || reference || eventType;
          await recordSecurityEvent({ organizationId: orgId, severity: 'low', eventType: 'billing.payout_event', summary: `Paystack payout/transfer event ${eventType} received for ${transferCode}; recorded for payout reconciliation.` });
          fireAndForget('paystack-transfer', () => sendOpsNotificationEmail(supportOpsEmail(), `Paystack payout event ${eventType}`, transferCode, [['Event', eventType], ['Transfer code', transferCode]], `Payout event ${eventType} received for ${transferCode}; reconcile payouts.`));
        }
        else if (eventType === 'invoice.create' && (resolved.organizationId || orgId)) {
          // W-09: Paystack's own invoice events update the invoice ledger; they never
          // re-grant entitlements (charge.success owns that) so no double settlement.
          const invOrg: string = (resolved.organizationId ?? orgId) ?? '';
          const invRef = webhookString(data['reference']) || reference || '';
          const amountMinor = Number(data['amount'] || 0);
          const [existingInv] = invRef ? await db.select().from(s.invoices).where(eq(s.invoices.paystackReference, invRef)).limit(1) : [];
          if (existingInv) {
            await db.update(s.invoices).set({ status: 'open' }).where(eq(s.invoices.id, existingInv.id));
          } else {
            await db
              .insert(s.invoices)
              .values({
                id: `inv_${crypto.randomBytes(6).toString('hex')}`,
                organizationId: invOrg,
                invoiceNumber: `INV-WH-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
                amountUsd: Math.max(0, Math.round((amountMinor / 100) * (webhookString(data['currency'] || 'USD').toUpperCase() === 'USD' ? 1 : 1))),
                currency: (webhookString(data['currency'] || 'USD').toUpperCase().slice(0, 8) || 'USD'),
                amountMinor,
                planName: webhookString(data['plan'] || data['plan_name'] || 'Network').slice(0, 80) || 'Network',
                billingCycle: 'annual',
                paystackReference: invRef || null,
                status: 'open',
                periodLabel: `Paystack invoice ${invRef || eventType} ${new Date().toISOString().slice(0, 7)}`,
                issuedAt: new Date(),
                isDemo: false,
              })
              .onConflictDoNothing();
          }
          await appendAuditEvent({ organizationId: invOrg, actorUserId: null, actorLabel: 'Paystack Webhook', action: 'billing.invoice_created', resourceType: 'invoice', resourceId: invRef || eventType, summary: `Paystack invoice.create recorded for ${invRef || 'unknown reference'}; ledger row opened without entitlement changes.`, correlationId: (req as { correlationId?: string }).correlationId, isDemo: false });
        }
        else if (eventType === 'invoice.paid' && (resolved.organizationId || orgId)) {
          // W-09: mark the invoice paid in the ledger only; entitlements stay owned by
          // charge.success so a retried invoice.paid never double-grants.
          const invOrg: string = (resolved.organizationId ?? orgId) ?? '';
          const invRef = webhookString(data['reference']) || reference || '';
          if (invRef) {
            const [existingPaidInv] = await db.select({ id: s.invoices.id }).from(s.invoices).where(and(eq(s.invoices.paystackReference, invRef), eq(s.invoices.organizationId, invOrg))).limit(1);
            if (existingPaidInv) {
              await db.update(s.invoices).set({ status: 'paid' }).where(eq(s.invoices.id, existingPaidInv.id));
            } else {
              await db.insert(s.invoices).values({
                id: `inv_${crypto.randomBytes(6).toString('hex')}`,
                organizationId: invOrg,
                invoiceNumber: `INV-WH-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
                amountUsd: Math.max(0, Math.round(Number(data['amount'] || 0) / 100)),
                currency: (webhookString(data['currency'] || 'USD').toUpperCase().slice(0, 8) || 'USD'),
                amountMinor: Number(data['amount'] || 0),
                planName: 'Network',
                billingCycle: 'annual',
                paystackReference: invRef,
                status: 'paid',
                periodLabel: `Paystack invoice ${invRef} paid ${new Date().toISOString().slice(0, 7)}`,
                issuedAt: new Date(),
                isDemo: false,
              }).onConflictDoNothing();
            }
          }
          await appendAuditEvent({ organizationId: invOrg, actorUserId: null, actorLabel: 'Paystack Webhook', action: 'billing.invoice_paid', resourceType: 'invoice', resourceId: invRef || eventType, summary: `Paystack invoice.paid recorded for ${invRef || 'unknown reference'}; ledger marked paid without re-granting entitlements.`, correlationId: (req as { correlationId?: string }).correlationId, isDemo: false });
        }
        else { unhandledEvent = eventType; }
        if (unhandledEvent) {
          await bypassScope(() => db.update(s.webhookEvents).set({ organizationId: orgId, status: 'rejected', payloadSummary: `Unhandled Paystack event ${unhandledEvent}` }).where(eq(s.webhookEvents.id, eventId)));
          await recordSecurityEvent({ organizationId: orgId, severity: 'low', eventType: 'billing.webhook_unhandled', summary: `Paystack event ${unhandledEvent} has no handler; explicitly rejected with alert.` });
          fireAndForget('paystack-unhandled', () => sendOpsNotificationEmail(supportOpsEmail(), `Unhandled Paystack webhook ${unhandledEvent}`, reference || eventId, [['Event', unhandledEvent], ['Reference', reference || '']], `Paystack event ${unhandledEvent} was not handled and was explicitly rejected.`));
          return { status: 200, body: { received: true, rejected: true, unhandled: unhandledEvent } };
        }
        await bypassScope(() => db.update(s.webhookEvents).set({ organizationId: orgId, status: 'processed', payloadSummary: reference ? `${eventType} · ref ${reference}` : eventType }).where(eq(s.webhookEvents.id, eventId)));
        return { status: 200, body: { received: true } };
      } catch (err) { console.error('Paystack webhook processing error:', err instanceof Error ? err.message : err); await bypassScope(() => db.update(s.webhookEvents).set({ organizationId: orgId, status: 'failed', payloadSummary: `${eventType} failed processing` }).where(eq(s.webhookEvents.id, eventId)).catch((e) => console.error('Webhook failure event insert failed:', e instanceof Error ? e.message : e))); return { status: 500, body: { error: 'Webhook processing error.' } }; }
    })();
    res.status(result.status).json(result.body);
  };
}

const idParamSchema = z.object({
  id: z.string().min(1).max(256).refine((v) => !/[\x00-\x1f\x7f]/.test(v), { message: 'Identifier contains invalid characters.' }),
});

export function createBillingRouter(): Router {
  const router = createSafeRouter();

  router.get('/billing/overview', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [subRows, profileRows, txRows, invoiceRows, promoRows, planRows, currencyRows, addonRows, paymentMethodRows, addonPurchaseRows, creditNoteRows] = await Promise.all([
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
        listPublicPlans(),
        listCurrencyRates(),
        getAddonCatalog(),
        db
          .select({
            id: s.paymentMethods.id,
            provider: s.paymentMethods.provider,
            brand: s.paymentMethods.brand,
            last4: s.paymentMethods.last4,
            expMonth: s.paymentMethods.expMonth,
            expYear: s.paymentMethods.expYear,
            isDefault: s.paymentMethods.isDefault,
            status: s.paymentMethods.status,
          })
          .from(s.paymentMethods)
          .where(eq(s.paymentMethods.organizationId, actor.organizationId))
          .orderBy(desc(s.paymentMethods.isDefault), desc(s.paymentMethods.createdAt)),
        db
          .select()
          .from(s.addOnPurchases)
          .where(eq(s.addOnPurchases.organizationId, actor.organizationId))
          .orderBy(desc(s.addOnPurchases.startsAt))
          .limit(20),
        db
          .select()
          .from(s.creditNotes)
          .where(eq(s.creditNotes.organizationId, actor.organizationId))
          .orderBy(desc(s.creditNotes.issuedAt))
          .limit(200),
      ]);
      const notesByInvoice = new Map<string, typeof creditNoteRows>();
      for (const note of creditNoteRows) {
        const list = notesByInvoice.get(note.invoiceId) ?? [];
        list.push(note);
        notesByInvoice.set(note.invoiceId, list);
      }
      const invoicesWithCredits = invoiceRows.map((invoice) => {
        const creditNotes = notesByInvoice.get(invoice.id) ?? [];
        return {
          ...invoice,
          creditNotes,
          creditedMinor: creditNotes.reduce((sum, note) => sum + Number(note.amountMinor || 0), 0),
        };
      });

      res.json({
        paystackConfigured: isPaystackConfigured(),
        paystackMode: actor.isSandbox ? 'sandbox' : getPaystackMode(),
        isSandbox: actor.isSandbox,
        subscription: subRows[0] ?? null,
        entitlement: await loadEntitlement(actor.organizationId),
        usage: await listUsage(actor.organizationId),
        billingProfile: profileRows[0] ?? null,
        transactions: txRows,
        invoices: invoicesWithCredits,
        availablePromos: promoRows
          .filter((p) => (!p.expiresAt || p.expiresAt.getTime() > Date.now()) && p.redemptionCount < p.maxRedemptions)
          .map((p) => ({ code: p.code, description: p.description, discountPercent: p.discountPercent })),
        plans: planRows,
        addons: addonRows,
        paymentMethods: paymentMethodRows,
        addOnPurchases: addonPurchaseRows,
        currencies: currencyRows,
      });
    } catch (err) {
      console.error('GET /billing/overview failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load billing overview.' });
    }
  });

  router.post('/billing/quote', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = quoteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid quote parameters.') });
        return;
      }
      const d = parsed.data;
      if (d.planKey === 'enterprise') {
        res.status(400).json({
          error: `Enterprise is custom-quote only - contact sales for a custom quote (${supportOpsEmail()}).`,
          code: 'ENTERPRISE_CUSTOM_QUOTE',
        });
        return;
      }
      const version = await getActivePlanVersion(d.planKey);
      if (!version) {
        res.status(400).json({ error: 'The selected plan is not available.' });
        return;
      }
      if (d.extraSeats > version.maxExtraSeats) {
        res.status(400).json({ error: `Your ${version.planName} plan allows at most ${version.maxExtraSeats} extra seats.` });
        return;
      }
      const addonCatalog = await getAddonCatalog();
      const unknownAddons = (d.addonKeys ?? []).filter((key) => !addonCatalog.some((a) => a.key === key));
      if (unknownAddons.length > 0) {
        res.status(400).json({ error: 'One or more add-on keys are not recognized. Choose from the available add-ons.' });
        return;
      }
      const promo = await resolvePromo(d.promoCode);
      const [[sub], [profile]] = await Promise.all([
        db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, actor.organizationId)),
        db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId)),
      ]);
      const country = (profile?.country || 'Nigeria').trim();
      const taxConfig = country ? await getTaxConfiguration(country) : null;
      const minimumRule = await getPricingRule('pricing', 'minimum_charge_usd');
      const minimumChargeUsd = typeof minimumRule?.usd === 'number' ? minimumRule.usd : undefined;

      const curDef = await resolveCurrency(d.currency);
      const quote = calculateBillingQuote({
        planKey: d.planKey as PlanKey,
        billingCycle: d.billingCycle,
        currency: d.currency as CurrencyCode,
        extraSeats: d.extraSeats,
        addonKeys: d.addonKeys,
        promoDiscountPercent: promo.discountPercent,
        promoCode: promo.code,
        currentMonthlyUsd: sub && sub.status === 'active' ? sub.monthlyPriceUsd : 0,
        currentRenewsAt: sub && sub.status === 'active' ? sub.renewsAt : null,
        currentBillingCycle: sub && sub.status === 'active' ? (sub.billingCycle as BillingCycle) : null,
        currentPlanKey: sub && sub.status === 'active' ? (sub.planKey as PlanKey) : null,
        currentExtraSeats: sub && sub.status === 'active' ? (sub.extraSeats ?? 0) : null,
        currentAddons: sub && sub.status === 'active' && Array.isArray(sub.addons) ? (sub.addons as string[]) : null,
        plan: billingPlanFromVersion(version),
        addonsCatalog: addonCatalog,
        annualDiscountPercent: version.annualDiscountPercent,
        currencyCatalog: { [curDef.code]: curDef },
        taxConfig,
        minimumChargeUsd,
      });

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

  router.put('/billing/profile', requireBillingAccess, async (req: AuthedRequest, res) => {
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid billing profile.') });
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

  router.post('/billing/checkout/initialize', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = checkoutInitializeSchema.safeParse(req.body);
      if (!parsed.success) {
        // The no-refund acknowledgement is validated before anything else so a
        // missing/false acknowledgement always returns the dedicated code and
        // can never reach live Paystack initialization or sandbox creation.
        if (parsed.error.issues.some((issue) => issue.path[0] === 'refundPolicyAcknowledged')) {
          res.status(400).json({
            error: REFUND_POLICY_ACK_REQUIRED_MESSAGE,
            code: REFUND_POLICY_ACK_REQUIRED_CODE,
          });
          return;
        }
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid checkout payload.') });
        return;
      }
      const d = parsed.data;
      if (d.planKey === 'enterprise') {
        res.status(400).json({
          error: `Enterprise is custom-quote only - contact sales for a custom quote (${supportOpsEmail()}).`,
          code: 'ENTERPRISE_CUSTOM_QUOTE',
        });
        return;
      }
      if (d.planKey === 'free') {
        res.status(400).json({ error: 'The Free plan does not require checkout.', code: 'FREE_PLAN_NO_CHECKOUT' });
        return;
      }
      const version = await getActivePlanVersion(d.planKey);
      if (!version) {
        res.status(400).json({ error: 'The selected plan is not available.' });
        return;
      }
      if (d.extraSeats > version.maxExtraSeats) {
        res.status(400).json({ error: `Your ${version.planName} plan allows at most ${version.maxExtraSeats} extra seats.` });
        return;
      }
      const addonCatalog = await getAddonCatalog();
      const unknownAddons = (d.addonKeys ?? []).filter((key) => !addonCatalog.some((a) => a.key === key));
      if (unknownAddons.length > 0) {
        res.status(400).json({ error: 'One or more add-on keys are not recognized. Choose from the available add-ons.' });
        return;
      }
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
      const country = (profile?.country || 'Nigeria').trim();
      const taxConfig = country ? await getTaxConfiguration(country) : null;
      const minimumRule = await getPricingRule('pricing', 'minimum_charge_usd');
      const minimumChargeUsd = typeof minimumRule?.usd === 'number' ? minimumRule.usd : undefined;

      const curDef = await resolveCurrency(d.currency);
      const quote = calculateBillingQuote({
        planKey: d.planKey as PlanKey,
        billingCycle: d.billingCycle,
        currency: d.currency as CurrencyCode,
        extraSeats: d.extraSeats,
        addonKeys: d.addonKeys,
        promoDiscountPercent: promo.discountPercent,
        promoCode: promo.code,
        currentMonthlyUsd: sub && sub.status === 'active' ? sub.monthlyPriceUsd : 0,
        currentRenewsAt: sub && sub.status === 'active' ? sub.renewsAt : null,
        currentBillingCycle: sub && sub.status === 'active' ? (sub.billingCycle as BillingCycle) : null,
        currentPlanKey: sub && sub.status === 'active' ? (sub.planKey as PlanKey) : null,
        currentExtraSeats: sub && sub.status === 'active' ? (sub.extraSeats ?? 0) : null,
        currentAddons: sub && sub.status === 'active' && Array.isArray(sub.addons) ? (sub.addons as string[]) : null,
        plan: billingPlanFromVersion(version),
        addonsCatalog: addonCatalog,
        annualDiscountPercent: version.annualDiscountPercent,
        currencyCatalog: { [curDef.code]: curDef },
        taxConfig,
        minimumChargeUsd,
      });

      const settlementCurrency = curDef.paystackSupported ? quote.currency : 'USD';
      const settlementAmountMinor = curDef.paystackSupported ? quote.totalMinor : quote.totalUsd * 100;
      const refundAcknowledgement = refundPolicyAcknowledgementMetadata();
      const checkoutMetadata = {
        ...buildCheckoutMetadata(quote, addonCatalog, settlementCurrency, curDef, version.annualDiscountPercent, taxConfig, minimumChargeUsd),
        ...refundAcknowledgement,
      };
      const idempotencyKey = String(req.headers['idempotency-key'] || d.idempotencyKey || '').trim() || null;
      if (idempotencyKey) {
        const [existing] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.idempotencyKey, idempotencyKey)).limit(1);
        if (existing) {
          const sameRequest =
            existing.organizationId === actor.organizationId &&
            existing.planKey === quote.planKey &&
            existing.billingCycle === quote.billingCycle &&
            existing.currency === settlementCurrency &&
            Number(existing.amountMinor) === settlementAmountMinor &&
            existing.extraSeats === quote.extraSeats;
          if (!sameRequest) {
            res.status(409).json({ error: 'This idempotency key was already used for a different checkout.', code: 'IDEMPOTENCY_CONFLICT' });
            return;
          }
          res.status(200).json({
            mode: existing.mode,
            reference: existing.reference,
            authorizationUrl: existing.authorizationUrl,
            accessCode: existing.accessCode,
            transaction: existing,
            quote,
            settlementCurrency,
            settlementAmountMinor,
            idempotent: true,
          });
          return;
        }
      }
      const sameActiveConfiguration =
        sub &&
        sub.status === 'active' &&
        sub.planKey === quote.planKey &&
        sub.billingCycle === quote.billingCycle &&
        (sub.extraSeats ?? 0) === quote.extraSeats &&
        JSON.stringify([...(sub.addons ?? [])].sort()) === JSON.stringify([...quote.addonKeys].sort());
      if (sameActiveConfiguration && sub?.paystackSubscriptionCode) {
        res.status(409).json({ error: 'This subscription is already active. Use billing management to change or renew it.', code: 'SUBSCRIPTION_ALREADY_ACTIVE' });
        return;
      }
      if (!actor.isSandbox && !taxConfig) {
        res.status(409).json({
          error: `Tax configuration is required for ${country} before live checkout can start. An administrator must configure the applicable tax rate.`,
          code: 'TAX_CONFIG_REQUIRED',
          country,
        });
        return;
      }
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
            metadata: checkoutMetadata,
            idempotencyKey,
            isDemo: true,
          })
          .onConflictDoNothing()
          .returning();
        if (!tx) {
          res.status(409).json({ error: 'A checkout with this idempotency key is already in progress.', code: 'IDEMPOTENCY_CONFLICT' });
          return;
        }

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
          error: 'Live Paystack billing is not configured in this environment, so no payment was initialized.',
          code: 'PAYSTACK_NOT_CONFIGURED',
          requiredEnvVars: ['PAYSTACK_SECRET_KEY', 'PAYSTACK_WEBHOOK_SECRET'],
        });
        return;
      }
      // Local dev must never mint a live payment page from `.env` defaults: a
      // real charge needs PAYSTACK_FORCE_LIVE=true (production NODE_ENV aside).
      if (getPaystackSecret().startsWith('sk_live_') && !livePaystackInitializationAllowed()) {
        res.status(503).json({
          error: 'Live Paystack initialization is only allowed in production. Point the Paystack secret at a test secret for local checkout; no payment was initialized.',
          code: 'PAYSTACK_LIVE_REFUSED',
        });
        return;
      }

      const callbackUrl = `${getAppOrigin(req)}/org/checkout?reference=${encodeURIComponent(reference)}`;
      // Recurring plan price is the catalog price for this config (seats/addons/
      // cycle/currency) without promo or proration; promo/proration are one-off
      // line items on the first charge only, so the subscription renews at the
      // charged plan price instead of a discounted amount baked into recurrence.
      const recurringQuote = calculateBillingQuote({
        planKey: quote.planKey,
        billingCycle: quote.billingCycle,
        currency: quote.currency as CurrencyCode,
        extraSeats: quote.extraSeats,
        addonKeys: quote.addonKeys,
        plan: billingPlanFromVersion(version),
        addonsCatalog: addonCatalog,
        annualDiscountPercent: version.annualDiscountPercent,
        currencyCatalog: { [curDef.code]: curDef },
        taxConfig,
        minimumChargeUsd,
      });
      const recurringCurDef = curDef;
      const recurringSettlementCurrency = recurringCurDef.paystackSupported ? recurringQuote.currency : 'USD';
      const recurringSettlementAmountMinor = recurringCurDef.paystackSupported ? recurringQuote.totalMinor : recurringQuote.totalUsd * 100;
      const planCode = await ensurePaystackPlan({ name: paystackPlanName({ organizationId: actor.organizationId, planKey: quote.planKey as PlanKey, billingCycle: quote.billingCycle, totalSeats: quote.totalSeats, addonKeys: quote.addonKeys, currency: settlementCurrency, amountMinor: recurringSettlementAmountMinor }), interval: quote.billingCycle === 'annual' ? 'annually' : 'monthly', amountMinor: recurringSettlementAmountMinor, currency: settlementCurrency });
      // R3-C-11: persist the local transaction before calling Paystack. A fast
      // charge.success webhook can arrive before initialize returns; it must find
      // the row by reference instead of being acknowledged as orphaned.
      const [preTx] = await db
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
          status: 'initializing',
          mode: 'live',
          gatewayResponse: 'Awaiting Paystack initialization',
          metadata: checkoutMetadata,
          idempotencyKey,
          isDemo: false,
        })
        .onConflictDoNothing()
        .returning();
      if (!preTx) {
        res.status(409).json({ error: 'A checkout with this idempotency key is already in progress.', code: 'IDEMPOTENCY_CONFLICT' });
        return;
      }
      const init = await getPaymentProvider('paystack').createCheckout({
        email: customerEmail,
        amountMinor: settlementAmountMinor,
        currency: settlementCurrency,
        reference,
        callbackUrl,
        planCode,
        channels: [d.channel].filter((v, i, arr) => arr.indexOf(v) === i),
        metadata: {
          organization_id: actor.organizationId,
          plan_key: quote.planKey,
          billing_cycle: quote.billingCycle,
          extra_seats: quote.extraSeats,
          addons: quote.addonKeys,
          promo_code: quote.promoCode,
          refund_policy_acknowledged: true,
          refund_policy_acknowledged_at: refundAcknowledgement.refundPolicyAcknowledgedAt,
          refund_policy_version: refundAcknowledgement.refundPolicyVersion,
          custom_fields: [
            { display_name: 'Organization', variable_name: 'organization', value: d.legalName || profile?.legalName || actor.organizationId },
            { display_name: 'Plan', variable_name: 'plan', value: `${quote.planName} (${quote.billingCycle})` },
          ],
        },
      });

      await db
        .update(s.paystackTransactions)
        .set({
          status: 'initialized',
          authorizationUrl: init.authorizationUrl,
          accessCode: init.accessCode,
          gatewayResponse: 'Initialized with Paystack',
        })
        .where(and(eq(s.paystackTransactions.id, preTx.id), eq(s.paystackTransactions.status, 'initializing')));
      // If a fast webhook already advanced the row, return its current state.
      const [tx] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.id, preTx.id)).limit(1);
      if (!tx) {
        res.status(500).json({ error: 'Checkout transaction disappeared after initialization.' });
        return;
      }

      res.status(201).json({
        mode: 'live',
        reference,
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
        error: 'Unable to initialize Paystack checkout.',
      });
    }
  });

  // Strictly isolated to synthetic sandbox sessions so real tenants can never fabricate payment
  router.post('/billing/checkout/sandbox-complete', requireBillingAccess, async (req: AuthedRequest, res) => {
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
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid sandbox checkout reference.') });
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
      // Only synthetic subscription checkouts settle here. Credit and
      // marketplace one-offs have their own settlement endpoints and must
      // never be upgraded into a subscription via this generic completion.
      if (!['professional', 'team', 'network', 'enterprise'].includes(tx.planKey)) {
        res.status(409).json({ error: 'This sandbox transaction is not a subscription checkout.', code: 'NOT_SUBSCRIPTION_CHECKOUT' });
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

  router.post('/billing/checkout/verify', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const verifyParsed = z.object({ reference: z.string().nullable().optional() }).optional().safeParse(req.body);
      if (!verifyParsed.success) {
        res.status(400).json({ error: firstFieldMessage(verifyParsed.error, 'Provide a payment reference to verify.') });
        return;
      }
      const reference = String(verifyParsed.data?.reference ?? '').trim();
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
        res.status(503).json({ error: 'Paystack verification requires the Paystack secret key to be configured.' });
        return;
      }

      const verified = await verifyPaystackTransaction(reference);
      const verifiedCurrency = verified.currency.toUpperCase();
      const paidMatches = verifiedCurrency === tx.currency.toUpperCase() && verified.amount === Number(tx.amountMinor);
      if (verified.status === 'success' && !paidMatches) {
        await recordSecurityEvent({ organizationId: actor.organizationId, severity: 'medium', eventType: 'billing.charge_amount_mismatch', summary: `Checkout verify rejected ${reference}: paid ${verified.currency} ${verified.amount} does not equal expected ${tx.currency} ${tx.amountMinor}; no grant issued.` });
        await db.update(s.paystackTransactions).set({ status: 'failed', gatewayResponse: 'Amount mismatch at verify' }).where(eq(s.paystackTransactions.id, tx.id));
        res.json({ verified: false, status: 'amount_mismatch', error: 'Paid amount does not match the initialized transaction.' });
        return;
      }
      if (verified.status === 'success') {
        // One-off credit / marketplace purchases have their own idempotent
        // settlement services. They must NEVER be routed into subscription
        // activation (which would upgrade the workspace plan off a cheap
        // one-off payment and double-settle when the webhook arrives).
        if (tx.planKey === 'credit' || tx.planKey === 'marketplace') {
          const outcome = tx.planKey === 'credit'
            ? await settleCreditPurchaseTransaction(tx, { paid: verified.amount, currency: verified.currency, feeMinor: verified.feeMinor })
            : await settleMarketplacePurchaseTransaction(tx, { paid: verified.amount, currency: verified.currency, feeMinor: verified.feeMinor }, { userId: actor.userId, displayName: actor.displayName });
          if (!outcome.ok) {
            res.status(outcome.status).json({ verified: false, status: 'rejected', error: outcome.error });
            return;
          }
          const [freshTx] = await db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.id, tx.id)).limit(1);
          res.json({ verified: true, transaction: freshTx ?? tx, invoice: null, alreadySettled: outcome.alreadySettled });
          return;
        }
        if (!['professional', 'team', 'network', 'enterprise'].includes(tx.planKey)) {
          res.status(409).json({ verified: false, status: 'unsupported_transaction', error: 'This transaction is not a subscription checkout and cannot be verified here.' });
          return;
        }
        // One-off seat purchases settle separately: they must never rewrite the
        // subscription plan, recurring extras, add-ons, or renewal schedule.
        const result = reference.startsWith('TSR-SEAT')
          ? await settleSeatPurchaseTransaction(tx.id, {
              paidMinor: verified.amount,
              currency: tx.currency,
              channel: verified.channel,
              gatewayResponse: verified.gatewayResponse,
              actorUserId: actor.userId,
              actorLabel: actor.displayName,
              correlationId: req.correlationId,
              providerFeeMinor: verified.feeMinor ?? null,
            })
          : await activateSubscriptionFromTransaction(tx.id, {
              actorUserId: actor.userId,
              actorLabel: actor.displayName,
              channel: verified.channel,
              gatewayResponse: verified.gatewayResponse,
              cardBrand: verified.cardBrand,
              cardLast4: verified.cardLast4,
              cardBank: verified.cardBank,
              customerCode: verified.customerCode,
              authorizationCode: verified.authorizationCode,
              expMonth: verified.expMonth,
              expYear: verified.expYear,
              providerFeeMinor: verified.feeMinor ?? null,
              correlationId: req.correlationId,
            });
        res.json({ verified: true, transaction: result.transaction, invoice: result.invoice });
        return;
      }

      // Only a terminal non-payment closes the transaction row. Pending / ongoing /
      // queue / processing (bank transfer, USSD, mobile money) must stay 'initialized'
      // so the later charge.success webhook can still settle the payment (R3-C-04).
      const terminalNonPayment = ['abandoned', 'failed', 'reversed'].includes(String(verified.status || '').toLowerCase());
      if (terminalNonPayment) {
        await db
          .update(s.paystackTransactions)
          .set({ status: verified.status === 'abandoned' ? 'abandoned' : 'failed', gatewayResponse: verified.gatewayResponse })
          .where(and(eq(s.paystackTransactions.id, tx.id), eq(s.paystackTransactions.status, 'initialized')));
      } else {
        await db
          .update(s.paystackTransactions)
          .set({ gatewayResponse: verified.gatewayResponse })
          .where(and(eq(s.paystackTransactions.id, tx.id), eq(s.paystackTransactions.status, 'initialized')));
      }
      res.json({ verified: false, status: verified.status, message: verified.gatewayResponse || 'Payment not yet settled.' });
    } catch (err) {
      console.error('Checkout verify failed:', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Unable to verify the payment right now.' });
    }
  });

  router.post('/billing/seats/purchase', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (actor.isSandbox) {
        res.status(403).json({ error: 'Sandbox workspaces purchase extra seats through the checkout flow.', code: 'USE_BILLING_CHECKOUT' });
        return;
      }
      const schema = z.object({ seats: z.number().int().min(1).max(100) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid seat count to purchase.') });
        return;
      }
      const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, actor.organizationId)).limit(1);
      if (!sub) {
        res.status(404).json({ error: 'Subscription not found.' });
        return;
      }
      if (sub.status !== 'active') {
        res.status(402).json({ error: 'Extra seats can only be purchased on an active paid subscription.', code: 'SUBSCRIPTION_NOT_ACTIVE' });
        return;
      }
      const seatVersion = sub.planVersionId
        ? await getPlanVersionById(sub.planVersionId)
        : await getActivePlanVersion(sub.planKey);
      const planDef = seatVersion ? billingPlanFromVersion(seatVersion) : (BILLING_PLANS[(sub.planKey as PlanKey)] ?? BILLING_PLANS.professional);
      const annualDiscountPercent = seatVersion?.annualDiscountPercent ?? 20;
      const currentCapacity = typeof sub.seatLimit === 'number' ? sub.seatLimit : planDef.includedSeats;
      const seats = parsed.data.seats;
      if (currentCapacity + seats > planDef.includedSeats + planDef.maxExtraSeats) {
        res.status(400).json({ error: `Your ${planDef.name} plan allows at most ${planDef.maxExtraSeats} extra seats in total.` });
        return;
      }
      // Pro-rated extra-seat cost for the remainder of the current period.
      const renewsRaw = sub.renewsAt ? (sub.renewsAt instanceof Date ? sub.renewsAt : new Date(sub.renewsAt)) : new Date();
      const cycle = sub.billingCycle === 'annual' ? 'annual' : 'monthly';
      const periodDays = cycle === 'annual' ? 365 : 30;
      const monthsOfCycle = cycle === 'annual' ? 12 : 1;
      const remainingMs = Math.max(0, renewsRaw.getTime() - Date.now());
      const fraction = Math.min(1, remainingMs / (periodDays * 86_400_000));
      const monthsRemaining = fraction * monthsOfCycle;
      const seatMonthly = cycle === 'annual' ? Math.round(planDef.extraSeatMonthlyUsd * (1 - annualDiscountPercent / 100)) : planDef.extraSeatMonthlyUsd;
      const proratedUsd = Math.max(1, Math.round(seats * seatMonthly * monthsRemaining));
      const cur = CURRENCIES[(sub.currency || 'USD') as CurrencyCode] ?? CURRENCIES.USD;
      const settlementCurrency = cur.paystackSupported ? cur.code : 'USD';
      const settlementCur = CURRENCIES[settlementCurrency];
      const amountMinor = settlementCurrency === cur.code ? Math.round(proratedUsd * cur.rateFromUsd * cur.minorFactor) : Math.round(proratedUsd * 100);
      if (!isPaystackConfigured()) {
        res.status(503).json({ error: 'Live Paystack billing requires the Paystack secret key to be configured.', code: 'PAYSTACK_NOT_CONFIGURED' });
        return;
      }
      if (getPaystackSecret().startsWith('sk_live_') && !livePaystackInitializationAllowed()) {
        res.status(503).json({ error: 'Live Paystack initialization is only allowed in production; no charge was initialized.', code: 'PAYSTACK_LIVE_REFUSED' });
        return;
      }
      const ym = new Date().toISOString().slice(0, 7).replace('-', '');
      const reference = `TSR-SEAT-${ym}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const [profile] = await db.select({ billingEmail: s.billingProfiles.billingEmail }).from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId)).limit(1);
      const customerEmail = profile?.billingEmail || actor.email;
      const init = await getPaymentProvider('paystack').createCheckout({
        email: customerEmail,
        amountMinor,
        currency: settlementCurrency,
        reference,
        callbackUrl: `${getAppOrigin(req)}/org/checkout?reference=${encodeURIComponent(reference)}`,
        channels: ['card', 'bank_transfer', 'bank', 'ussd', 'mobile_money'],
        metadata: { organization_id: actor.organizationId, seat_purchase: seats, plan_key: sub.planKey },
      });
      await db.insert(s.paystackTransactions).values({
        id: `ptx_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: actor.organizationId,
        userId: actor.userId,
        reference: init.reference,
        planKey: sub.planKey as string,
        billingCycle: sub.billingCycle,
        currency: settlementCurrency,
        amountMinor,
        amountUsd: proratedUsd,
        extraSeats: seats,
        addons: [],
        promoCode: null,
        discountMinor: 0,
        channel: 'card',
        status: 'initialized',
        mode: 'live',
        authorizationUrl: init.authorizationUrl,
        accessCode: init.accessCode,
        gatewayResponse: 'Initialized extra-seat purchase with Paystack',
        isDemo: false,
      }).returning();
      res.status(201).json({ reference: init.reference, authorizationUrl: init.authorizationUrl, seats, proratedUsd, settlementCurrency, amountMinor, monthsRemaining });
    } catch (err) {
      console.error('Seat purchase initialize failed:', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Unable to initialize extra-seat purchase.' });
    }
  });

  router.post('/billing/subscription/cancel', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const cancelParsed = z.object({
        reason: z.string().max(400).nullable().optional(),
        reasonCode: z.enum(['too_expensive', 'missing_features', 'low_usage', 'switching', 'business_closed', 'temporary_pause', 'support_issue', 'other']).default('other'),
        offeredAlternative: z.enum(['downgrade', 'pause', 'reduce_seats', 'annual_switch', 'support', 'none']).default('none'),
      }).optional().safeParse(req.body);
      if (!cancelParsed.success) {
        res.status(400).json({ error: firstFieldMessage(cancelParsed.error, 'Invalid cancellation reason.') });
        return;
      }
      const reasonRaw = cancelParsed.data?.reason;
      const reasonCode = cancelParsed.data?.reasonCode ?? 'other';
      const offeredAlternative = cancelParsed.data?.offeredAlternative ?? 'none';
      const reason =
        typeof reasonRaw === 'string' && reasonRaw ? reasonRaw.slice(0, 400) : reasonCode;
      const [updated] = await db
        .update(s.subscriptions)
        .set({ cancelAtPeriodEnd: true, cancelledReason: reason, updatedAt: new Date() })
        .where(eq(s.subscriptions.organizationId, actor.organizationId))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Subscription not found.' });
        return;
      }
      await db.insert(s.cancellationEvents).values({
        id: `cancev_${crypto.randomBytes(8).toString('hex')}`,
        organizationId: actor.organizationId,
        reasonCode,
        reasonText: reason,
        offeredAlternative,
      }).catch(() => undefined);
      // Merchant cancel must stop Paystack subscription renewals at period end;
      // without disabling the remote subscription the next renewal charge would
      // silently undo the scheduled cancellation.
      if (!actor.isSandbox) {
        const parsed = resolveSubscriptionCodeAndToken(updated);
        if (parsed) {
          const disabled = await disablePaystackSubscription({ code: parsed.code, emailToken: parsed.token }).catch(() => ({ disabled: false, message: 'Paystack disable request failed' }));
          if (!disabled.disabled) {
            console.error('Paystack subscription disable failed for cancel:', disabled.message);
          }
        }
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

  router.post('/billing/subscription/resume', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [existing] = await db
        .select()
        .from(s.subscriptions)
        .where(eq(s.subscriptions.organizationId, actor.organizationId));
      if (!existing) {
        res.status(404).json({ error: 'Subscription not found.' });
        return;
      }
      // The cancel route disables the remote Paystack subscription, so a local-only
      // resume would leave the tenant without renewals (free access) or locked out of a
      // cancelled row. Re-enable remotely first, then clear the local flags (R3-C-03).
      if (!actor.isSandbox) {
        const parsed = resolveSubscriptionCodeAndToken(existing);
        if (parsed) {
          const enabled = await enablePaystackSubscription({ code: parsed.code, emailToken: parsed.token }).catch(() => ({ enabled: false, message: 'Paystack enable request failed' }));
          if (!enabled.enabled) {
            res.status(502).json({ error: `Unable to re-enable the Paystack subscription: ${enabled.message || 'provider error'}`, code: 'PAYSTACK_ENABLE_FAILED' });
            return;
          }
        }
      }
      const now = new Date();
      const existingRenews = existing.renewsAt ? new Date(existing.renewsAt) : null;
      const renewsLapsed = !existingRenews || !(existingRenews.getTime() > now.getTime());
      const [updated] = await db
        .update(s.subscriptions)
        .set({
          cancelAtPeriodEnd: false,
          cancelledReason: null,
          updatedAt: now,
          ...(existing.status === 'cancelled'
            ? {
                status: 'active',
                ...(renewsLapsed ? { renewsAt: periodEndAligned(now, existing.billingCycle === 'annual' ? 12 : 1) } : {}),
              }
            : {}),
        })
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

  router.get('/billing/credits', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [wallet, transactions, packages] = await Promise.all([
        getWallet(actor.organizationId),
        listCreditTransactions(actor.organizationId),
        listCreditPackages(),
      ]);
      res.json({ wallet, transactions, packages });
    } catch (err) {
      console.error('GET /billing/credits failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load credit wallet.' });
    }
  });

  router.post('/billing/credits/packages/:id/checkout', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const packageId = String(req.params.id || '').trim();
      const pkg = packageId ? await getCreditPackage(packageId) : null;
      if (!pkg) {
        res.status(404).json({ error: 'Credit package not found.' });
        return;
      }
      const ym = new Date().toISOString().slice(0, 7).replace('-', '');
      const reference = `TSR-CREDIT-${actor.isSandbox ? 'SBX' : 'PAY'}-${ym}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const amountUsd = Math.round(Number(pkg.priceMinor) / 100);
      if (actor.isSandbox) {
        await db.insert(s.paystackTransactions).values({
          id: `ptx_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          reference,
          planKey: 'credit',
          billingCycle: 'one_off',
          currency: pkg.currency,
          amountMinor: pkg.priceMinor,
          amountUsd,
          extraSeats: 0,
          addons: [pkg.id],
          promoCode: null,
          discountMinor: 0,
          channel: 'card',
          status: 'initialized',
          mode: 'sandbox',
          gatewayResponse: 'Awaiting sandbox credit purchase confirmation',
          metadata: { credit_package_id: pkg.id, credits: pkg.credits, expiresInDays: pkg.expiresInDays ?? null, packageName: pkg.name },
          isDemo: true,
        });
        res.status(201).json({ mode: 'sandbox', reference, package: pkg, notice: 'Sandbox credit purchase: no real charge.' });
        return;
      }
      if (!isPaystackConfigured()) {
        res.status(503).json({ error: 'Live Paystack billing is not configured.', code: 'PAYSTACK_NOT_CONFIGURED' });
        return;
      }
      const [profile] = await db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId)).limit(1);
      const customerEmail = profile?.billingEmail || actor.email;
      const init = await getPaymentProvider('paystack').createCheckout({
        email: customerEmail,
        amountMinor: Number(pkg.priceMinor),
        currency: pkg.currency,
        reference,
        callbackUrl: `${getAppOrigin(req)}/org/billing?reference=${encodeURIComponent(reference)}`,
        channels: ['card', 'bank_transfer', 'bank', 'ussd', 'mobile_money'],
        metadata: { organization_id: actor.organizationId, credit_package_id: pkg.id, credits: pkg.credits },
      });
      await db.insert(s.paystackTransactions).values({
        id: `ptx_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: actor.organizationId,
        userId: actor.userId,
        reference: init.reference,
        planKey: 'credit',
        billingCycle: 'one_off',
        currency: pkg.currency,
        amountMinor: pkg.priceMinor,
        amountUsd,
        extraSeats: 0,
        addons: [pkg.id],
        promoCode: null,
        discountMinor: 0,
        channel: 'card',
        status: 'initialized',
        mode: 'live',
        authorizationUrl: init.authorizationUrl,
        accessCode: init.accessCode,
        gatewayResponse: 'Initialized with Paystack',
        metadata: { credit_package_id: pkg.id, credits: pkg.credits, expiresInDays: pkg.expiresInDays ?? null, packageName: pkg.name },
        isDemo: false,
      });
      res.status(201).json({ mode: 'live', reference: init.reference, authorizationUrl: init.authorizationUrl, accessCode: init.accessCode, package: pkg });
    } catch (err) {
      console.error('POST /billing/credits/packages/:id/checkout failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to start credit purchase.' });
    }
  });

  router.get('/billing/marketplace', requireBillingAccess, async (_req: AuthedRequest, res) => {
    try {
      const listings = await db.select().from(s.marketplaceListings).where(and(eq(s.marketplaceListings.status, 'approved'), eq(s.marketplaceListings.pricingModel, 'one_time'))).orderBy(desc(s.marketplaceListings.createdAt));
      res.json({ listings });
    } catch {
      res.status(500).json({ error: 'Unable to load marketplace listings.' });
    }
  });

  router.get('/billing/marketplace/purchases', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const purchases = await db.select().from(s.marketplacePurchases).where(eq(s.marketplacePurchases.organizationId, req.actor!.organizationId)).orderBy(desc(s.marketplacePurchases.createdAt));
      res.json({ purchases });
    } catch {
      res.status(500).json({ error: 'Unable to load marketplace purchases.' });
    }
  });

  router.post('/billing/marketplace/listings/:id/checkout', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const listingId = String(req.params.id || '');
      const [listing] = await db.select().from(s.marketplaceListings).where(and(eq(s.marketplaceListings.id, listingId), eq(s.marketplaceListings.status, 'approved'))).limit(1);
      if (!listing) {
        res.status(404).json({ error: 'Marketplace listing not found or not approved.' });
        return;
      }
      if (listing.pricingModel !== 'one_time') {
        res.status(409).json({ error: 'Recurring marketplace billing is not yet supported. This listing cannot be purchased through one-off checkout.', code: 'LISTING_PRICING_UNSUPPORTED' });
        return;
      }
      // The listing price/currency are server-side data, but an admin can still
      // create a zero-price or unsupported-currency listing. Never open a
      // Paystack transaction for a listing that cannot be charged correctly.
      const priceMinor = Number(listing.priceMinor);
      const listingCurrency = String(listing.currency || '').trim().toUpperCase();
      const listingCurDef = CURRENCIES[listingCurrency as CurrencyCode];
      if (!Number.isFinite(priceMinor) || priceMinor <= 0) {
        res.status(409).json({ error: 'This marketplace listing is not available for purchase (invalid price).', code: 'LISTING_NOT_PURCHASABLE' });
        return;
      }
      if (!listingCurDef || !listingCurDef.paystackSupported) {
        res.status(409).json({ error: `Marketplace listings priced in ${listingCurrency || 'an unknown currency'} cannot be checked out; only Paystack-settled currencies are supported.`, code: 'LISTING_CURRENCY_UNSUPPORTED' });
        return;
      }
      const amountUsd = chargedUsdFromMinor(priceMinor, listingCurrency);
      const ym = new Date().toISOString().slice(0, 7).replace('-', '');
      const reference = `TSR-MKT-${actor.isSandbox ? 'SBX' : 'PAY'}-${ym}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const metadata = { marketplace_listing_id: listing.id };
      if (actor.isSandbox) {
        await db.insert(s.paystackTransactions).values({
          id: `ptx_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          reference,
          planKey: 'marketplace',
          billingCycle: 'one_off',
          currency: listingCurrency,
          amountMinor: priceMinor,
          amountUsd,
          extraSeats: 0,
          addons: [listing.id],
          promoCode: null,
          discountMinor: 0,
          channel: 'card',
          status: 'initialized',
          mode: 'sandbox',
          gatewayResponse: 'Awaiting sandbox marketplace purchase confirmation',
          metadata,
          isDemo: true,
        });
        res.status(201).json({ mode: 'sandbox', reference, listing });
        return;
      }
      if (!isPaystackConfigured()) {
        res.status(503).json({ error: 'Live Paystack billing is not configured.', code: 'PAYSTACK_NOT_CONFIGURED' });
        return;
      }
      const [profile] = await db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId)).limit(1);
      const init = await getPaymentProvider('paystack').createCheckout({
        email: profile?.billingEmail || actor.email,
        amountMinor: priceMinor,
        currency: listingCurrency,
        reference,
        callbackUrl: `${getAppOrigin(req)}/org/billing/marketplace?reference=${encodeURIComponent(reference)}`,
        channels: ['card', 'bank_transfer', 'bank', 'ussd', 'mobile_money'],
        metadata: { organization_id: actor.organizationId, marketplace_listing_id: listing.id },
      });
      await db.insert(s.paystackTransactions).values({
        id: `ptx_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: actor.organizationId,
        userId: actor.userId,
        reference: init.reference,
        planKey: 'marketplace',
        billingCycle: 'one_off',
        currency: listingCurrency,
        amountMinor: priceMinor,
        amountUsd,
        extraSeats: 0,
        addons: [listing.id],
        promoCode: null,
        discountMinor: 0,
        channel: 'card',
        status: 'initialized',
        mode: 'live',
        authorizationUrl: init.authorizationUrl,
        accessCode: init.accessCode,
        gatewayResponse: 'Initialized with Paystack',
        metadata,
        isDemo: false,
      });
      res.status(201).json({ mode: 'live', reference: init.reference, authorizationUrl: init.authorizationUrl, accessCode: init.accessCode, listing });
    } catch (err) {
      console.error('POST /billing/marketplace/listings/:id/checkout failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to start marketplace purchase.' });
    }
  });

  router.post('/billing/marketplace/purchases/sandbox-complete', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!actor.isSandbox) {
        res.status(403).json({ error: 'Sandbox completion is restricted to demonstration sessions.' });
        return;
      }
      const parsed = z.object({ reference: z.string().min(6).max(80) }).safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Provide a valid marketplace reference.' }); return; }
      const [tx] = await db.select().from(s.paystackTransactions).where(and(eq(s.paystackTransactions.reference, parsed.data.reference), eq(s.paystackTransactions.organizationId, actor.organizationId), eq(s.paystackTransactions.mode, 'sandbox'), eq(s.paystackTransactions.planKey, 'marketplace'))).limit(1);
      if (!tx) { res.status(404).json({ error: 'Marketplace transaction not found.' }); return; }
      const listingId = Array.isArray(tx.addons) && typeof tx.addons[0] === 'string' ? tx.addons[0] : '';
      const [listing] = listingId ? await db.select().from(s.marketplaceListings).where(eq(s.marketplaceListings.id, listingId)).limit(1) : [];
      if (!listing) { res.status(404).json({ error: 'Marketplace listing not found.' }); return; }
      const purchase = await db.transaction(async (txDb) => {
        await txDb.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`marketplace-purchase:${tx.reference}`}))`);
        await txDb.update(s.paystackTransactions).set({ status: 'success', paidAt: new Date(), gatewayResponse: 'Approved via sandbox marketplace checkout' }).where(eq(s.paystackTransactions.id, tx.id));
        const [existing] = await txDb.select().from(s.marketplacePurchases).where(eq(s.marketplacePurchases.providerReference, tx.reference)).limit(1);
        let row = existing;
        if (!row) {
          const [inserted] = await txDb.insert(s.marketplacePurchases).values({ id: `mp_${crypto.randomBytes(6).toString('hex')}`, organizationId: actor.organizationId, listingId: listing.id, status: 'active', providerReference: tx.reference }).returning();
          row = inserted;
        }
        // Sandbox purchases must grant the same entitlement as a settled live
        // purchase. Fulfilment is idempotent, so a replay also repairs an
        // earlier sandbox purchase that was left active/unfulfilled.
        if (row) {
          await fulfilMarketplacePurchaseInTransaction(txDb, row.id, actor.userId ?? null);
          const [refreshed] = await txDb.select().from(s.marketplacePurchases).where(eq(s.marketplacePurchases.id, row.id)).limit(1);
          if (refreshed) row = refreshed;
        }
        return row;
      });
      if (!purchase) throw new Error('Marketplace purchase row was not created.');
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'billing.marketplace_purchase_settled', resourceType: 'marketplace_purchase', resourceId: purchase.id, summary: `Sandbox marketplace purchase ${listing.name}.`, correlationId: req.correlationId, isDemo: true });
      res.json({ ok: true, purchase });
    } catch (err) {
      console.error('POST /billing/marketplace/purchases/sandbox-complete failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to complete marketplace purchase.' });
    }
  });

  router.get('/billing/payment-methods', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const rows = await db
        .select({
          id: s.paymentMethods.id,
          provider: s.paymentMethods.provider,
          brand: s.paymentMethods.brand,
          last4: s.paymentMethods.last4,
          expMonth: s.paymentMethods.expMonth,
          expYear: s.paymentMethods.expYear,
          isDefault: s.paymentMethods.isDefault,
          status: s.paymentMethods.status,
        })
        .from(s.paymentMethods)
        .where(eq(s.paymentMethods.organizationId, actor.organizationId))
        .orderBy(desc(s.paymentMethods.isDefault), desc(s.paymentMethods.createdAt));
      res.json({ paymentMethods: rows });
    } catch (err) {
      console.error('GET /billing/payment-methods failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load payment methods.' });
    }
  });

  router.patch('/billing/payment-methods/:id/default', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const id = String(req.params.id || '');
      const [method] = await db.select().from(s.paymentMethods).where(and(eq(s.paymentMethods.id, id), eq(s.paymentMethods.organizationId, actor.organizationId))).limit(1);
      if (!method) {
        res.status(404).json({ error: 'Payment method not found.' });
        return;
      }
      if (method.status !== 'active') {
        res.status(409).json({ error: 'A removed payment method cannot be made the default.', code: 'PAYMENT_METHOD_INACTIVE' });
        return;
      }
      await db.transaction(async (tx) => {
        await tx.update(s.paymentMethods).set({ isDefault: false }).where(eq(s.paymentMethods.organizationId, actor.organizationId));
        await tx.update(s.paymentMethods).set({ isDefault: true }).where(eq(s.paymentMethods.id, id));
        await tx.update(s.subscriptions).set({ paymentMethodId: id, updatedAt: new Date() }).where(eq(s.subscriptions.organizationId, actor.organizationId));
      });
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'billing.payment_method_default_changed', resourceType: 'payment_method', resourceId: id, summary: `Set ${method.brand || 'card'} ending ${method.last4} as default.`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.json({ ok: true });
    } catch (err) {
      console.error('PATCH /billing/payment-methods/:id/default failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to set default payment method.' });
    }
  });

  router.delete('/billing/payment-methods/:id', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const id = String(req.params.id || '');
      const [method] = await db.select().from(s.paymentMethods).where(and(eq(s.paymentMethods.id, id), eq(s.paymentMethods.organizationId, actor.organizationId))).limit(1);
      if (!method) {
        res.status(404).json({ error: 'Payment method not found.' });
        return;
      }
      await db.transaction(async (tx) => {
        await tx.update(s.paymentMethods).set({ status: 'removed', isDefault: false }).where(eq(s.paymentMethods.id, id));
        const [replacement] = await tx.select().from(s.paymentMethods).where(and(eq(s.paymentMethods.organizationId, actor.organizationId), eq(s.paymentMethods.status, 'active'))).orderBy(desc(s.paymentMethods.createdAt)).limit(1);
        if (replacement) {
          await tx.update(s.paymentMethods).set({ isDefault: true }).where(eq(s.paymentMethods.id, replacement.id));
        }
        const [sub] = await tx.select({ paymentMethodId: s.subscriptions.paymentMethodId }).from(s.subscriptions).where(eq(s.subscriptions.organizationId, actor.organizationId)).limit(1);
        if (sub && (sub.paymentMethodId === id || method.isDefault)) {
          await tx.update(s.subscriptions).set({ paymentMethodId: replacement?.id ?? null, updatedAt: new Date() }).where(eq(s.subscriptions.organizationId, actor.organizationId));
        }
      });
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'billing.payment_method_removed', resourceType: 'payment_method', resourceId: id, summary: `Removed ${method.brand || 'card'} ending ${method.last4}.`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.json({ ok: true });
    } catch (err) {
      console.error('DELETE /billing/payment-methods/:id failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to remove payment method.' });
    }
  });

  router.get('/org/billing/credits/allocations', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const organizationId = req.actor!.organizationId;
      const [rows, usageRows] = await Promise.all([
        db.select().from(s.creditAllocations).where(eq(s.creditAllocations.organizationId, organizationId)).orderBy(desc(s.creditAllocations.createdAt)),
        db.select({ allocationId: s.creditAllocationUsages.allocationId, amount: s.creditAllocationUsages.amount }).from(s.creditAllocationUsages).where(eq(s.creditAllocationUsages.organizationId, organizationId)),
      ]);
      const used = new Map<string, number>();
      for (const usage of usageRows) used.set(usage.allocationId, (used.get(usage.allocationId) ?? 0) + Number(usage.amount || 0));
      res.json({
        allocations: rows.map((allocation) => {
          const usedCredits = used.get(allocation.id) ?? 0;
          return { ...allocation, usedCredits, remainingCredits: Math.max(0, Number(allocation.amount) - usedCredits) };
        }),
      });
    } catch {
      res.status(500).json({ error: 'Unable to load credit allocations.' });
    }
  });

  router.get('/billing/credits/auto-topup', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      res.json(await getAutoTopupSettings(req.actor!.organizationId));
    } catch (err) {
      console.error('GET /billing/credits/auto-topup failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load auto top-up settings.' });
    }
  });

  router.put('/billing/credits/auto-topup', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!actor.userId) {
        res.status(403).json({ error: 'A signed-in workspace administrator is required.' });
        return;
      }
      const parsed = z.object({
        enabled: z.boolean(),
        packageId: z.string().min(1).max(256).optional(),
        paymentMethodId: z.string().min(1).max(256).optional(),
        thresholdCredits: z.number().int().min(0).optional(),
        monthlyMaxCharges: z.number().int().min(1).max(20).optional(),
        monthlyMaxSpendMinor: z.number().int().positive().optional(),
        contactEmail: z.string().email().max(320).optional(),
        consent: z.boolean().default(false),
      }).safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid auto top-up settings.' });
        return;
      }
      const mandate = await saveAutoTopupMandate({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        enabled: parsed.data.enabled,
        packageId: parsed.data.packageId,
        paymentMethodId: parsed.data.paymentMethodId,
        thresholdCredits: parsed.data.thresholdCredits,
        monthlyMaxCharges: parsed.data.monthlyMaxCharges,
        monthlyMaxSpendMinor: parsed.data.monthlyMaxSpendMinor,
        contactEmail: parsed.data.contactEmail,
        consent: parsed.data.consent,
      });
      res.json({ mandate });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to save auto top-up settings.';
      console.error('PUT /billing/credits/auto-topup failed:', message);
      res.status(400).json({ error: message });
    }
  });

  router.post('/org/billing/credits/allocations', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = z.object({
        userId: z.string().min(1).optional(),
        teamId: z.string().min(1).optional(),
        amount: z.number().int().positive(),
        expiresAt: z.string().datetime().nullable().optional(),
      }).refine((d) => Boolean(d.userId) !== Boolean(d.teamId), { message: 'Provide exactly one of userId or teamId.' }).safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credit allocation.' });
        return;
      }
      if (parsed.data.userId) {
        const [member] = await db.select({ id: s.organizationMembers.id }).from(s.organizationMembers).where(and(eq(s.organizationMembers.organizationId, actor.organizationId), eq(s.organizationMembers.userId, parsed.data.userId), eq(s.organizationMembers.status, 'active'))).limit(1);
        if (!member) { res.status(400).json({ error: 'User is not an active member of this organization.' }); return; }
      }
      if (parsed.data.teamId) {
        const [team] = await db.select({ id: s.teams.id }).from(s.teams).where(and(eq(s.teams.id, parsed.data.teamId), eq(s.teams.organizationId, actor.organizationId))).limit(1);
        if (!team) { res.status(400).json({ error: 'Team does not belong to this organization.' }); return; }
      }
      const expiresAt = parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null;
      if (expiresAt && expiresAt.getTime() <= Date.now()) {
        res.status(400).json({ error: 'Credit allocation expiry must be in the future.' });
        return;
      }
      // Serialize with credit consumption/expiry for this wallet (same advisory
      // lock key) so concurrent allocations cannot exceed the unallocated balance.
      const allocation = await db.transaction(async (txDb) => {
        await txDb.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`credits:${actor.organizationId}`}))`);
        await txDb.insert(s.creditWallets).values({ organizationId: actor.organizationId }).onConflictDoNothing();
        const [wallet] = await txDb.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, actor.organizationId)).limit(1).for('update');
        const totalBalance = (wallet?.purchasedBalance ?? 0) + (wallet?.promotionalBalance ?? 0) + (wallet?.grantedBalance ?? 0);
        const activeAllocations = await txDb.select({ id: s.creditAllocations.id, amount: s.creditAllocations.amount }).from(s.creditAllocations).where(and(eq(s.creditAllocations.organizationId, actor.organizationId), or(isNull(s.creditAllocations.expiresAt), gt(s.creditAllocations.expiresAt, new Date()))));
        const usageRows = await txDb.select({ allocationId: s.creditAllocationUsages.allocationId, amount: s.creditAllocationUsages.amount }).from(s.creditAllocationUsages).where(eq(s.creditAllocationUsages.organizationId, actor.organizationId));
        const usedByAllocation = new Map<string, number>();
        for (const usage of usageRows) usedByAllocation.set(usage.allocationId, (usedByAllocation.get(usage.allocationId) ?? 0) + Number(usage.amount || 0));
        const committedCapacity = activeAllocations.reduce((sum, row) => sum + Math.max(0, Number(row.amount || 0) - (usedByAllocation.get(row.id) ?? 0)), 0);
        if (committedCapacity + parsed.data.amount > totalBalance) {
          const error = new Error(`Allocation exceeds available wallet balance (${totalBalance - committedCapacity} unallocated credits).`);
          Object.assign(error, { status: 402, code: 'INSUFFICIENT_CREDITS' });
          throw error;
        }
        const [row] = await txDb.insert(s.creditAllocations).values({
          id: `ca_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: parsed.data.userId ?? null,
          teamId: parsed.data.teamId ?? null,
          amount: parsed.data.amount,
          expiresAt,
          createdBy: actor.userId,
        }).returning();
        return row;
      });
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'billing.credits_allocated', resourceType: 'credit_allocation', resourceId: allocation.id, summary: `Allocated ${allocation.amount} credits to ${allocation.userId ? `user ${allocation.userId}` : `team ${allocation.teamId}`}.`, correlationId: req.correlationId, isDemo: actor.isSandbox });
      res.status(201).json({ allocation: { ...allocation, usedCredits: 0, remainingCredits: allocation.amount } });
    } catch (err) {
      console.error('POST /org/billing/credits/allocations failed:', err instanceof Error ? err.message : err);
      const status = (err as { status?: number }).status;
      if (status === 402) {
        res.status(402).json({ error: err instanceof Error ? err.message : 'Insufficient unallocated credits.', code: 'INSUFFICIENT_CREDITS' });
        return;
      }
      res.status(500).json({ error: 'Unable to allocate credits.' });
    }
  });

  router.get('/billing/invoices', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [rows, creditNoteRows] = await Promise.all([
        db
          .select()
          .from(s.invoices)
          .where(eq(s.invoices.organizationId, actor.organizationId))
          .orderBy(desc(s.invoices.issuedAt))
          .limit(100),
        db
          .select()
          .from(s.creditNotes)
          .where(eq(s.creditNotes.organizationId, actor.organizationId))
          .orderBy(desc(s.creditNotes.issuedAt))
          .limit(500),
      ]);
      const notesByInvoice = new Map<string, typeof creditNoteRows>();
      for (const note of creditNoteRows) {
        const list = notesByInvoice.get(note.invoiceId) ?? [];
        list.push(note);
        notesByInvoice.set(note.invoiceId, list);
      }
      res.json({
        invoices: rows.map((invoice) => {
          const creditNotes = notesByInvoice.get(invoice.id) ?? [];
          return { ...invoice, creditNotes, creditedMinor: creditNotes.reduce((sum, note) => sum + Number(note.amountMinor || 0), 0) };
        }),
      });
    } catch (err) {
      console.error('GET /billing/invoices failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load invoices.' });
    }
  });

  router.get('/billing/invoices/:id/pdf', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const invoiceId = String(req.params.id || '').trim();
      const pdf = await generateInvoicePdf(invoiceId, actor.organizationId);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="invoice-${invoiceId}.pdf"`);
      res.send(pdf);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to generate invoice PDF.';
      res.status(message === 'Invoice not found.' ? 404 : 500).json({ error: message });
    }
  });

  // No-refund policy: no operator or customer-initiated refunds. Provider
  // refunds issued outside Tessera are still recorded by the webhook handler.
  router.post('/billing/invoices/:id/refund', requireRole('platform_admin'), (_req, res) => {
    res.status(403).json(refundPolicyErrorBody());
  });

  router.get('/billing/invoices/:id', requireBillingAccess, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const [invoice] = await db
        .select()
        .from(s.invoices)
        .where(and(eq(s.invoices.id, idParsed.data.id), eq(s.invoices.organizationId, actor.organizationId)));
      if (!invoice) {
        res.status(404).json({ error: 'Invoice not found.' });
        return;
      }
      const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      const [profile] = await db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, actor.organizationId));
      const creditNotes = await db
        .select()
        .from(s.creditNotes)
        .where(and(eq(s.creditNotes.organizationId, actor.organizationId), eq(s.creditNotes.invoiceId, invoice.id)))
        .orderBy(desc(s.creditNotes.issuedAt));
      res.json({
        invoice,
        creditNotes,
        creditedMinor: creditNotes.reduce((sum, note) => sum + Number(note.amountMinor || 0), 0),
        organization: org ?? null,
        billingProfile: profile ?? null,
      });
    } catch {
      res.status(500).json({ error: 'Unable to load invoice.' });
    }
  });

  return router;
}
