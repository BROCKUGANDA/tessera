import crypto from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { BILLING_PLANS, CURRENCIES, calculateBillingQuote, type CurrencyCode, type PlanKey } from '../../domain/billingAndTools.ts';
import { appendAuditEvent } from './audit.ts';
import { fireAndForget, sendBillingReceiptEmail, sendFounderBillingEventEmail } from './email.ts';
import { syncUsageLimits } from './entitlements.ts';

const PAYSTACK_API_BASE = 'https://api.paystack.co';

export function getPaystackSecret(): string {
  return (process.env['PAYSTACK_SECRET_KEY'] || '').trim();
}

export function getPaystackPublicKey(): string {
  return (process.env['PAYSTACK_PUBLIC_KEY'] || '').trim();
}

/**
 * Paystack webhook signing secret (`whsec_...`) used to verify the current
 * `Paystack-Signature` header (HMAC-SHA512 over `${t}.${rawBody}`).
 * The deprecated `X-Paystack-Signature` header is verified with the secret key
 * (`PAYSTACK_SECRET_KEY`) instead — see verifyPaystackWebhookRequest().
 */
export function getPaystackWebhookSecret(): string {
  return (process.env['PAYSTACK_WEBHOOK_SECRET'] || '').trim();
}

export function isPaystackConfigured(): boolean {
  return getPaystackSecret().length >= 10;
}

export function getPaystackMode(): 'live' | 'test' | 'unconfigured' {
  const secret = getPaystackSecret();
  if (secret.length < 10) return 'unconfigured';
  if (secret.startsWith('sk_live_')) return 'live';
  return 'test';
}

export interface PaystackInitParams {
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  callbackUrl: string;
  channels: string[];
  metadata: Record<string, unknown>;
  planCode?: string;
}
const paystackPlanCache = new Map<string, string>();
export function paystackPlanName(input: { organizationId: string; planKey: PlanKey; billingCycle: 'monthly' | 'annual'; totalSeats: number; addonKeys: string[]; currency: string }): string {
  const addonsHash = crypto.createHash('sha256').update([...input.addonKeys].sort().join(',')).digest('hex').slice(0, 8);
  const safeOrg = input.organizationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  return `TESSERA:${safeOrg}:${input.planKey}:${input.billingCycle}:${input.totalSeats}:${addonsHash}:${input.currency.toUpperCase()}`;
}
export function parsePaystackPlanName(name: string | null | undefined): { organizationId: string; planKey: string; billingCycle: string; totalSeats: number } | null {
  const parts = String(name || '').split(':');
  const totalSeats = Number(parts[4]);
  if (parts.length < 5 || parts[0] !== 'TESSERA' || !parts[1] || !parts[2] || !Number.isFinite(totalSeats)) return null;
  return { organizationId: parts[1], planKey: parts[2], billingCycle: parts[3], totalSeats };
}
export async function ensurePaystackPlan(input: { name: string; interval: 'monthly' | 'annually'; amountMinor: number; currency: string }): Promise<string> {
  const cached = paystackPlanCache.get(input.name); if (cached) return cached;
  const secret = getPaystackSecret(); if (secret.length < 10) throw new Error('PAYSTACK_NOT_CONFIGURED');
  for (let page = 1; page <= 5; page += 1) {
    const resp = await fetch(`${PAYSTACK_API_BASE}/plan?perPage=100&page=${page}`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(12_000) });
    const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: Array<{ name?: string; plan_code?: string }>; meta?: { pageCount?: number } };
    if (!resp.ok || !json.status) throw new Error(json.message || `Paystack plan lookup failed (${resp.status}).`);
    const existing = (json.data || []).find((p) => p.name === input.name && p.plan_code);
    if (existing?.plan_code) { paystackPlanCache.set(input.name, existing.plan_code); return existing.plan_code; }
    if (!json.meta?.pageCount || page >= json.meta.pageCount) break;
  }
  const resp = await fetch(`${PAYSTACK_API_BASE}/plan`, { method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: input.name, interval: input.interval, amount: Math.round(input.amountMinor), currency: input.currency.toUpperCase(), send_invoices: true, send_sms: false }), signal: AbortSignal.timeout(12_000) });
  const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: { plan_code?: string } };
  if (!resp.ok || !json.status || !json.data?.plan_code) throw new Error(json.message || `Paystack plan creation failed (${resp.status}).`);
  paystackPlanCache.set(input.name, json.data.plan_code); return json.data.plan_code;
}
export async function disablePaystackSubscription(input: { code: string; emailToken?: string | null }): Promise<{ disabled: boolean; message?: string }> {
  if (!isPaystackConfigured()) return { disabled: false, message: 'PAYSTACK_NOT_CONFIGURED' };
  const body: Record<string, string> = { code: input.code }; if (input.emailToken) body['token'] = input.emailToken;
  const resp = await fetch(`${PAYSTACK_API_BASE}/subscription/disable`, { method: 'POST', headers: { Authorization: `Bearer ${getPaystackSecret()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
  const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string };
  return resp.ok && json.status ? { disabled: true } : { disabled: false, message: json.message || `Paystack disable failed (${resp.status}).` };
}
export function expectedRenewalCharge(subscription: { planKey: string; billingCycle: string; currency: string; extraSeats: number; addons: string[] | null }) {
  const plan = BILLING_PLANS[(subscription.planKey as PlanKey)] ?? BILLING_PLANS.professional;
  const cycle = subscription.billingCycle === 'monthly' ? 'monthly' : 'annual';
  const currency = ((subscription.currency || 'USD').toUpperCase() in CURRENCIES ? (subscription.currency || 'USD').toUpperCase() : 'USD') as CurrencyCode;
  const quote = calculateBillingQuote({ planKey: plan.key, billingCycle: cycle, currency, extraSeats: Math.max(0, subscription.extraSeats || 0), addonKeys: Array.isArray(subscription.addons) ? subscription.addons : [] });
  const cur = CURRENCIES[quote.currency];
  return { currency: cur.paystackSupported ? quote.currency : 'USD', amountMinor: cur.paystackSupported ? quote.totalMinor : quote.totalUsd * 100, amountUsd: quote.totalUsd };
}

export interface PaystackInitResult {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

export async function initializePaystackTransaction(
  params: PaystackInitParams,
): Promise<PaystackInitResult> {
  const secret = getPaystackSecret();
  if (!secret || secret.length < 10) {
    throw new Error('PAYSTACK_NOT_CONFIGURED');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const resp = await fetch(`${PAYSTACK_API_BASE}/transaction/initialize`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: params.email,
        amount: Math.round(params.amountMinor),
        currency: params.currency.toUpperCase(),
        reference: params.reference,
        callback_url: params.callbackUrl,
        channels: params.channels,
        metadata: params.metadata,
        ...(params.planCode ? { plan: params.planCode } : {}),
      }),
      signal: controller.signal,
    });
    const json = (await resp.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; access_code?: string; reference?: string };
    };
    if (!resp.ok || !json.status || !json.data?.authorization_url) {
      throw new Error(json.message || `Paystack initialization failed (${resp.status}).`);
    }
    return {
      authorizationUrl: json.data.authorization_url,
      accessCode: json.data.access_code || '',
      reference: json.data.reference || params.reference,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface PaystackVerifyResult {
  status: string;
  amount: number;
  currency: string;
  channel: string;
  gatewayResponse: string;
  paidAt: string | null;
  customerCode: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  cardBank: string | null;
}

export async function verifyPaystackTransaction(reference: string): Promise<PaystackVerifyResult> {
  const secret = getPaystackSecret();
  if (!secret || secret.length < 10) {
    throw new Error('PAYSTACK_NOT_CONFIGURED');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const resp = await fetch(
      `${PAYSTACK_API_BASE}/transaction/verify/${encodeURIComponent(reference)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${secret}`,
        },
        signal: controller.signal,
      },
    );
    const json = (await resp.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: {
        status?: string;
        amount?: number;
        currency?: string;
        channel?: string;
        gateway_response?: string;
        paid_at?: string | null;
        customer?: { customer_code?: string };
        authorization?: { brand?: string; card_type?: string; last4?: string; bank?: string };
      };
    };
    if (!resp.ok || !json.status || !json.data) {
      throw new Error(json.message || `Paystack verification failed (${resp.status}).`);
    }
    return {
      status: json.data.status || 'failed',
      amount: Number(json.data.amount || 0),
      currency: (json.data.currency || 'USD').toUpperCase(),
      channel: json.data.channel || 'card',
      gatewayResponse: json.data.gateway_response || '',
      paidAt: json.data.paid_at || null,
      customerCode: json.data.customer?.customer_code || null,
      cardBrand: json.data.authorization?.brand || json.data.authorization?.card_type || null,
      cardLast4: json.data.authorization?.last4 || null,
      cardBank: json.data.authorization?.bank || null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function activateSubscriptionFromTransaction(txId: string, meta: { actorUserId?: string | null; actorLabel?: string; channel?: string; gatewayResponse?: string; cardBrand?: string | null; cardLast4?: string | null; cardBank?: string | null; customerCode?: string | null; correlationId?: string } = {}): Promise<{ transaction: typeof s.paystackTransactions.$inferSelect; invoice: typeof s.invoices.$inferSelect | null; alreadyProcessed: boolean }> {
  const settled = await db.transaction(async (txDb) => {
    const [tx] = await txDb.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.id, txId)).for('update');
    if (!tx) throw new Error('Transaction not found.');
    if (tx.status === 'success') { const [inv] = await txDb.select().from(s.invoices).where(eq(s.invoices.paystackReference, tx.reference)).limit(1); return { transaction: tx, invoice: inv ?? null, alreadyProcessed: true, planName: '', invoiceNumber: '', totalSeats: 0 }; }
    const paidAt = new Date();
    const [updatedTx] = await txDb.update(s.paystackTransactions).set({ status: 'success', channel: meta.channel || tx.channel, gatewayResponse: meta.gatewayResponse || (tx.mode === 'sandbox' ? 'Approved (synthetic sandbox checkout)' : 'Approved via Paystack'), paidAt }).where(and(eq(s.paystackTransactions.id, tx.id), eq(s.paystackTransactions.status, 'initialized'))).returning();
    if (!updatedTx) throw new Error('Transaction settlement raced with another request.');
    const plan = BILLING_PLANS[(tx.planKey as PlanKey)] ?? BILLING_PLANS.professional;
    const totalSeats = plan.includedSeats + Math.max(0, tx.extraSeats || 0);
    const renewsAt = new Date(Date.now() + (tx.billingCycle === 'annual' ? 365 : 30) * 86_400_000);
    const monthlyPriceUsd = tx.billingCycle === 'annual' ? Math.max(1, Math.round(tx.amountUsd / 12)) : tx.amountUsd;
    const [existingSub] = await txDb.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, tx.organizationId)).for('update');
    if (existingSub) await txDb.update(s.subscriptions).set({ planKey: plan.key, planName: plan.name, billingCycle: tx.billingCycle, seatLimit: totalSeats, extraSeats: tx.extraSeats || 0, addons: Array.isArray(tx.addons) ? tx.addons : [], currency: tx.currency, monthlyPriceUsd, status: 'active', cancelAtPeriodEnd: false, cancelledReason: null, ...(meta.customerCode ? { paystackCustomerCode: meta.customerCode } : {}), renewsAt, updatedAt: paidAt }).where(eq(s.subscriptions.organizationId, tx.organizationId));
    else await txDb.insert(s.subscriptions).values({ id: `sub_${crypto.randomBytes(6).toString('hex')}`, organizationId: tx.organizationId, planKey: plan.key, planName: plan.name, billingCycle: tx.billingCycle, seatLimit: totalSeats, seatsUsed: 1, extraSeats: tx.extraSeats || 0, addons: Array.isArray(tx.addons) ? tx.addons : [], currency: tx.currency, monthlyPriceUsd, status: 'active', paystackCustomerCode: meta.customerCode ?? null, renewsAt, isDemo: tx.isDemo });
    await txDb.update(s.organizations).set({ planTier: plan.key, updatedAt: paidAt }).where(eq(s.organizations.id, tx.organizationId));
    if (meta.cardLast4) { const [p] = await txDb.select({ id: s.billingProfiles.id }).from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, tx.organizationId)); if (p) await txDb.update(s.billingProfiles).set({ lastCardBrand: meta.cardBrand || 'Card', lastCardLast4: meta.cardLast4.slice(-4), lastCardBank: meta.cardBank || (tx.mode === 'sandbox' ? 'Paystack Sandbox' : 'Card Issuer'), preferredCurrency: tx.currency, updatedAt: paidAt }).where(eq(s.billingProfiles.organizationId, tx.organizationId)); }
    const ym = `${paidAt.getUTCFullYear()}${String(paidAt.getUTCMonth() + 1).padStart(2, '0')}`;
    const invoiceNumber = `INV-TSR-${ym}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [invoice] = await txDb.insert(s.invoices).values({ id: `inv_${crypto.randomBytes(6).toString('hex')}`, organizationId: tx.organizationId, invoiceNumber, amountUsd: tx.amountUsd, currency: tx.currency, amountMinor: tx.amountMinor, planName: plan.name, billingCycle: tx.billingCycle, paystackReference: tx.reference, status: 'paid', periodLabel: `${paidAt.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })} · ${tx.billingCycle === 'annual' ? 'Annual' : 'Monthly'}${tx.isDemo ? ' (Sandbox)' : ''}`, issuedAt: paidAt, isDemo: tx.isDemo }).returning();
    if (tx.promoCode && !tx.isDemo) await txDb.update(s.promoCodes).set({ redemptionCount: sql`${s.promoCodes.redemptionCount} + 1` }).where(and(eq(s.promoCodes.code, tx.promoCode.toUpperCase()), sql`${s.promoCodes.maxRedemptions} <= 0 OR ${s.promoCodes.redemptionCount} < ${s.promoCodes.maxRedemptions}`));
    return { transaction: updatedTx, invoice: invoice ?? null, alreadyProcessed: false, planName: plan.name, invoiceNumber, totalSeats };
  });
  if (settled.alreadyProcessed) return { transaction: settled.transaction, invoice: settled.invoice, alreadyProcessed: true };
  const tx = settled.transaction;
  await appendAuditEvent({ organizationId: tx.organizationId, actorUserId: meta.actorUserId ?? tx.userId, actorLabel: meta.actorLabel || 'Paystack Billing', action: 'billing.payment_settled', resourceType: 'paystack_transaction', resourceId: tx.reference, summary: `Settled ${settled.planName} (${tx.billingCycle}, ${settled.totalSeats} seats) via ${meta.channel || tx.channel} [${tx.mode}] — ${tx.currency} ${(tx.amountMinor / 100).toFixed(2)}.`, correlationId: meta.correlationId, isDemo: tx.isDemo });
  // Re-align seat allowances and usage meters with the purchased plan immediately.
  await syncUsageLimits(tx.organizationId, (tx.planKey as PlanKey) ?? 'professional').catch((e) => console.error('Usage sync after checkout failed:', e instanceof Error ? e.message : e));
  if (tx.userId) {
    await db.insert(s.notifications).values({ id: `not_${crypto.randomBytes(6).toString('hex')}`, organizationId: tx.organizationId, userId: tx.userId, kind: 'system', title: `Subscription updated to ${settled.planName}`, body: `Receipt ${settled.invoiceNumber} recorded for reference ${tx.reference}.`, actionUrl: '/org/billing', read: false, isDemo: tx.isDemo }).catch((e) => console.error('Subscription notification insert failed:', e instanceof Error ? e.message : e));
  }
  if (!tx.isDemo) {
    // Resolve the receipt recipient: billing profile first, then payer, then org admin.
    const [profile] = await db.select({ billingEmail: s.billingProfiles.billingEmail }).from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, tx.organizationId)).limit(1).catch(() => []);
    let payerEmail = '';
    if (tx.userId) {
      const [payer] = await db.select({ email: s.users.email }).from(s.users).where(eq(s.users.id, tx.userId)).limit(1).catch(() => []);
      payerEmail = payer?.email || '';
    }
    let orgName = '';
    const [orgRow] = await db.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, tx.organizationId)).limit(1).catch(() => []);
    orgName = orgRow?.name || '';
    const receiptTo = (profile?.billingEmail || payerEmail || '').trim();
    const amountLabel = `${tx.currency} ${(tx.amountMinor / 100).toFixed(2)}`;
    if (receiptTo) {
      fireAndForget('billing-receipt', () =>
        sendBillingReceiptEmail(receiptTo, amountLabel, settled.planName, {
          invoiceNumber: settled.invoiceNumber,
          reference: tx.reference,
          cycle: tx.billingCycle,
          seats: settled.totalSeats,
          orgName,
        }),
      );
    }
    fireAndForget('billing-founder-receipt', () =>
      sendFounderBillingEventEmail('Payment received', {
        organizationName: orgName,
        plan: `${settled.planName} (${tx.billingCycle})`,
        amount: amountLabel,
        reference: tx.reference,
        invoiceNumber: settled.invoiceNumber,
        status: 'success',
        email: receiptTo || undefined,
      }),
    );
  }
  return { transaction: tx, invoice: settled.invoice, alreadyProcessed: false };
}
