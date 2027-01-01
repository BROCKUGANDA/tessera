import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { BILLING_ADDONS, BILLING_PLANS, CURRENCIES, calculateBillingQuote, type CurrencyCode, type PlanKey } from '../../domain/billingAndTools.ts';
import { appendAuditEvent } from './audit.ts';
import { emitWebhookEvent } from './webhookDispatcher.ts';
import { fireAndForget, sendBillingReceiptEmail, sendFounderBillingEventEmail } from './email.ts';
import { currentPeriodLabel, syncSeatsUsed, syncUsageLimits } from './entitlements.ts';
import { PLAN_RETENTION_DAY_CAPS, clampRetentionDays, planRetentionCapDays } from '../../domain/entitlements.ts';
import { isRetryableHttpStatus, withRetry } from './retry.ts';
import { billingPlanFromVersion, getActivePlanVersion, getPlanVersionById, getPricingRule, listAllAddons } from './commercial/catalog.ts';
import { postLedgerEvent } from './commercial/ledger.ts';
import { recordSubscriptionMovement } from './commercial/subscriptionMovements.ts';
import { normalizeProviderFeeMinor, postProviderFeeJournal } from './commercial/providerFees.ts';
import { createRevenueRecognitionScheduleInTransaction } from './commercial/revenueRecognition.ts';
import { REFUND_POLICY_ERROR, REFUNDS_ALLOWED } from '../../domain/refundPolicy.ts';
import { protectPaymentMethodRef, resolveSubscriptionEmailToken } from './commercial/paystackCredentials.ts';
import { encryptPiiField } from './piiFieldEncryption.ts';

const PAYSTACK_API_BASE = 'https://api.paystack.co';

async function fetchPaystackRead(url: string, init: RequestInit = {}): Promise<Response> {
  return withRetry(
    async () => {
      const resp = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
      if (isRetryableHttpStatus(resp.status)) {
        const error = new Error(`Paystack temporarily unavailable (${resp.status}).`) as Error & { status?: number };
        error.status = resp.status;
        throw error;
      }
      return resp;
    },
    { attempts: 3, baseDelayMs: 250, maxDelayMs: 2000 },
  );
}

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
  const envMode = (process.env['PAYSTACK_MODE'] || '').trim().toLowerCase();
  let mode: 'live' | 'test';
  if (envMode === 'live' || envMode === 'test') mode = envMode;
  else mode = secret.startsWith('sk_live_') ? 'live' : 'test';
  // Local dev must never initialize live Paystack from `.env` defaults: a live
  // checkout page (or a completed charge) requires an explicit override.
  const isProd = process.env['NODE_ENV'] === 'production';
  const forceLive = (process.env['PAYSTACK_FORCE_LIVE'] || '').trim().toLowerCase() === 'true';
  if (!isProd && mode === 'live' && !forceLive) return 'test';
  return mode;
}

/** Live initialization is refused outside production unless explicitly forced. */
export function livePaystackInitializationAllowed(): boolean {
  const isProd = process.env['NODE_ENV'] === 'production';
  const forceLive = (process.env['PAYSTACK_FORCE_LIVE'] || '').trim().toLowerCase() === 'true';
  return isProd || forceLive;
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
export function paystackPlanName(input: { organizationId: string; planKey: PlanKey; billingCycle: 'monthly' | 'annual'; totalSeats: number; addonKeys: string[]; currency: string; amountMinor?: number }): string {
  const addonsHash = crypto.createHash('sha256').update([...input.addonKeys].sort().join(',')).digest('hex').slice(0, 8);
  const safeOrg = input.organizationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  const amountTag = typeof input.amountMinor === 'number' ? `:A${Math.round(input.amountMinor)}` : '';
  return `TESSERA:${safeOrg}:${input.planKey}:${input.billingCycle}:${input.totalSeats}:${addonsHash}:${input.currency.toUpperCase()}${amountTag}`;
}
export function parsePaystackPlanName(name: string | null | undefined): { organizationId: string; planKey: string; billingCycle: string; totalSeats: number } | null {
  const parts = String(name || '').split(':');
  const totalSeats = Number(parts[4]);
  if (parts.length < 5 || parts[0] !== 'TESSERA' || !parts[1] || !parts[2] || !Number.isFinite(totalSeats)) return null;
  return { organizationId: parts[1], planKey: parts[2], billingCycle: parts[3], totalSeats };
}
export async function ensurePaystackPlan(input: { name: string; interval: 'monthly' | 'annually'; amountMinor: number; currency: string }): Promise<string> {
  const secret = getPaystackSecret(); if (secret.length < 10) throw new Error('Paystack billing is not configured.');
  // Revalidate the requested recurring amount on every charge: a cached or
  // same-named plan is only trusted when its amount matches the current quote.
  const existing = await lookupPaystackPlanByAmount(input.name, Math.round(input.amountMinor), secret);
  if (existing) { paystackPlanCache.set(input.name, existing); return existing; }
  const resp = await fetch(`${PAYSTACK_API_BASE}/plan`, { method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: input.name, interval: input.interval, amount: Math.round(input.amountMinor), currency: input.currency.toUpperCase(), send_invoices: true, send_sms: false }), signal: AbortSignal.timeout(12_000) });
  const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: { plan_code?: string } };
  if (!resp.ok || !json.status || !json.data?.plan_code) throw new Error(json.message || 'Paystack plan creation failed.');
  paystackPlanCache.set(input.name, json.data.plan_code); return json.data.plan_code;
}

interface PaystackPlanRow { name?: string; plan_code?: string; amount?: number }

async function lookupPaystackPlanByAmount(name: string, amountMinor: number, secret: string): Promise<string | null> {
  let page = 1;
  for (;;) {
    const resp = await fetchPaystackRead(`${PAYSTACK_API_BASE}/plan?perPage=100&page=${page}`, { headers: { Authorization: `Bearer ${secret}` } });
    const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: PaystackPlanRow[]; meta?: { pageCount?: number } };
    if (!resp.ok || !json.status) throw new Error(json.message || 'Paystack plan lookup failed.');
    const rows = json.data || [];
    const match = rows.find((p) => p.name === name && p.plan_code && (typeof p.amount !== 'number' || Math.round(p.amount) === amountMinor));
    if (match?.plan_code) return match.plan_code;
    const pageCount = json.meta?.pageCount ?? 1;
    if (page >= pageCount) break;
    page += 1;
  }
  return null;
}
export function splitPaystackSubscriptionCode(raw: string | null | undefined): { code: string; token: string | null } | null {
  if (!raw) return null;
  const [code, token] = raw.split('|');
  return code?.startsWith('SUB_') ? { code, token: token || null } : null;
}

export async function disablePaystackSubscription(input: { code: string; emailToken?: string | null }): Promise<{ disabled: boolean; message?: string }> {
  if (!isPaystackConfigured()) return { disabled: false, message: 'Paystack billing is not configured.' };
  const body: Record<string, string> = { code: input.code }; if (input.emailToken) body['token'] = input.emailToken;
  const resp = await fetch(`${PAYSTACK_API_BASE}/subscription/disable`, { method: 'POST', headers: { Authorization: `Bearer ${getPaystackSecret()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
  const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string };
  return resp.ok && json.status ? { disabled: true } : { disabled: false, message: json.message || 'Paystack disable failed.' };
}
/** Re-enables a Paystack subscription previously disabled via disablePaystackSubscription (resume flow, R3-C-03). */
export async function enablePaystackSubscription(input: { code: string; emailToken?: string | null }): Promise<{ enabled: boolean; message?: string }> {
  if (!isPaystackConfigured()) return { enabled: false, message: 'Paystack billing is not configured.' };
  const body: Record<string, string> = { code: input.code }; if (input.emailToken) body['token'] = input.emailToken;
  const resp = await fetch(`${PAYSTACK_API_BASE}/subscription/enable`, { method: 'POST', headers: { Authorization: `Bearer ${getPaystackSecret()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
  const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string };
  return resp.ok && json.status ? { enabled: true } : { enabled: false, message: json.message || 'Paystack enable failed.' };
}
/** Converts a charged minor amount back to USD for ledger/invoice records. */
export function chargedUsdFromMinor(amountMinor: number, currency: string): number {
  const cur = CURRENCIES[(currency || 'USD').toUpperCase() as CurrencyCode] ?? CURRENCIES.USD;
  if (cur.code === 'USD') return Math.round(amountMinor / cur.minorFactor);
  return Math.round((amountMinor / cur.minorFactor) / cur.rateFromUsd);
}

export async function expectedRenewalCharge(subscription: { organizationId?: string; planKey: string; billingCycle: string; currency: string; extraSeats: number; addons: string[] | null; monthlyPriceUsd?: number | null; planVersionId?: string | null; metadata?: Record<string, unknown> | null }) {
  const version = subscription.planVersionId
    ? await getPlanVersionById(subscription.planVersionId).catch(() => null)
    : await getActivePlanVersion(subscription.planKey).catch(() => null);
  // The recurring Paystack plan amount is fixed when checkout initializes. Use
  // the tax and minimum-charge snapshot captured at checkout (if present) so
  // later admin tax edits or billing-country changes cannot make every renewal
  // webhook look like an amount mismatch. Legacy subscriptions fall back to the
  // current billing profile/config.
  const storedMeta = subscription.metadata && typeof subscription.metadata === 'object' ? subscription.metadata : {};
  const rawSnapshot = (storedMeta as Record<string, unknown>)['billingSnapshot'];
  const billingSnapshot = rawSnapshot && typeof rawSnapshot === 'object' ? (rawSnapshot as Record<string, unknown>) : null;
  let taxConfig: { countryCode: string; region: string; taxName: string; ratePercent: number; inclusive: boolean } | null = null;
  let minimumChargeUsd: number | undefined;
  if (billingSnapshot && typeof billingSnapshot['taxRatePercent'] === 'number') {
    taxConfig = {
      countryCode: '',
      region: '',
      taxName: typeof billingSnapshot['taxName'] === 'string' && billingSnapshot['taxName'] ? billingSnapshot['taxName'] : 'Tax',
      ratePercent: billingSnapshot['taxRatePercent'],
      inclusive: Boolean(billingSnapshot['inclusive']),
    };
    if (typeof billingSnapshot['minimumChargeUsd'] === 'number') minimumChargeUsd = billingSnapshot['minimumChargeUsd'];
  } else if (subscription.organizationId) {
    const [profile] = await db.select({ country: s.billingProfiles.country }).from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, subscription.organizationId)).limit(1);
    const country = (profile?.country || '').trim();
    if (country) {
      const taxRows = await db
        .select()
        .from(s.taxConfigurations)
        .where(and(eq(s.taxConfigurations.countryCode, country.toUpperCase()), eq(s.taxConfigurations.active, true)))
        .orderBy(desc(s.taxConfigurations.effectiveFrom));
      // Match getTaxConfiguration(country, '') exactly: no region fallback.
      const match = taxRows.find((row) => row.region === '') ?? null;
      if (match) {
        taxConfig = { countryCode: match.countryCode, region: match.region, taxName: match.taxName, ratePercent: Number(match.ratePercent), inclusive: match.inclusive };
      }
    }
  }
  if (minimumChargeUsd === undefined) {
    const minimumRule = await getPricingRule('pricing', 'minimum_charge_usd').catch(() => null);
    if (typeof minimumRule?.['usd'] === 'number') minimumChargeUsd = minimumRule['usd'];
  }
  // Renewal expectations must use the same DB-backed add-on catalog the
  // checkout used, including add-ons that have since been deactivated/removed
  // from the active catalog (the existing subscription still pays for them).
  const subscriptionAddonKeys = Array.isArray(subscription.addons) ? subscription.addons : [];
  const addonByKey = new Map<string, { key: string; name: string; description: string; monthlyUsd: number }>();
  const dbAddons = await listAllAddons().catch(() => []);
  for (const row of dbAddons) addonByKey.set(row.key, { key: row.key, name: row.name, description: row.description, monthlyUsd: row.monthlyPriceUsd });
  for (const key of subscriptionAddonKeys) {
    if (!addonByKey.has(key)) {
      const fallback = BILLING_ADDONS.find((addon) => addon.key === key);
      if (fallback) addonByKey.set(key, fallback);
    }
  }
  const addonCatalog = [...addonByKey.values()];
  const plan = version ? billingPlanFromVersion(version) : (BILLING_PLANS[(subscription.planKey as PlanKey)] ?? BILLING_PLANS.professional);
  const annualDiscountPercent = version?.annualDiscountPercent ?? 20;
  const cycle = subscription.billingCycle === 'monthly' ? 'monthly' : 'annual';
  const currency = ((subscription.currency || 'USD').toUpperCase() in CURRENCIES ? (subscription.currency || 'USD').toUpperCase() : 'USD') as CurrencyCode;
  // Custom-quote plans (Enterprise) have no catalog self-serve price: the
  // renewal expectation is the quoted amount already on the subscription row.
  if (plan.monthlyUsd == null) {
    const base = Math.max(0, Math.floor(Number(subscription.monthlyPriceUsd) || 0));
    const cur = CURRENCIES[currency];
    const extras = Math.max(0, subscription.extraSeats || 0) * (plan.extraSeatMonthlyUsd || 0);
    const addons = subscriptionAddonKeys.reduce((sum, k) => {
      const a = addonCatalog.find((x) => x.key === k);
      return sum + (a ? a.monthlyUsd : 0);
    }, 0);
    const months = cycle === 'annual' ? 12 : 1;
    const subtotal = (base + extras + addons) * months;
    const discount = cycle === 'annual' ? Math.round((subtotal * annualDiscountPercent) / 100) : 0;
    const total = Math.max(minimumChargeUsd ?? 1, subtotal - discount);
    const settle = cur.paystackSupported ? currency : 'USD';
    const minor = cur.paystackSupported ? Math.round(total * cur.rateFromUsd * cur.minorFactor) : total * 100;
    return { currency: settle, amountMinor: Math.round(minor), amountUsd: Math.round(total) };
  }
  const quote = calculateBillingQuote({
    planKey: plan.key,
    billingCycle: cycle,
    currency,
    extraSeats: Math.max(0, subscription.extraSeats || 0),
    addonKeys: subscriptionAddonKeys,
    plan,
    addonsCatalog: addonCatalog,
    annualDiscountPercent,
    taxConfig,
    minimumChargeUsd,
  });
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
    throw new Error('Paystack billing is not configured.');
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
      throw new Error(json.message || 'Paystack initialization failed.');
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

export interface PaystackRefundResult {
  ok: boolean;
  reference?: string;
  message?: string;
}

export async function initiatePaystackRefund(input: { reference: string; amountMinor: number; reason?: string }): Promise<PaystackRefundResult> {
  if (!REFUNDS_ALLOWED) return { ok: false, message: REFUND_POLICY_ERROR };
  const secret = getPaystackSecret();
  if (!secret || secret.length < 10) return { ok: false, message: 'Paystack billing is not configured.' };
  const body: Record<string, unknown> = { transaction: input.reference };
  if (input.amountMinor > 0) body['amount'] = Math.round(input.amountMinor);
  if (input.reason) body['merchant_note'] = input.reason.slice(0, 200);
  const resp = await fetch(`${PAYSTACK_API_BASE}/refund`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12_000),
  });
  const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: { reference?: string } };
  if (!resp.ok || !json.status) return { ok: false, message: json.message || 'Paystack refund failed.' };
  return { ok: true, reference: json.data?.reference };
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
  feeMinor: number | null;
  authorizationCode: string | null;
  expMonth: number | null;
  expYear: number | null;
}

export async function verifyPaystackTransaction(reference: string): Promise<PaystackVerifyResult> {
  const secret = getPaystackSecret();
  if (!secret || secret.length < 10) {
    throw new Error('Paystack billing is not configured.');
  }

  {
    const resp = await fetchPaystackRead(
      `${PAYSTACK_API_BASE}/transaction/verify/${encodeURIComponent(reference)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${secret}`,
        },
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
        fees?: number | string | null;
        paid_at?: string | null;
        customer?: { customer_code?: string };
        authorization?: { brand?: string; card_type?: string; last4?: string; bank?: string; authorization_code?: string; exp_month?: number; exp_year?: number };
      };
    };
    if (!resp.ok || !json.status || !json.data) {
      throw new Error(json.message || 'Paystack verification failed.');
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
      feeMinor: json.data.fees !== undefined && json.data.fees !== null && Number.isFinite(Number(json.data.fees)) ? Math.round(Number(json.data.fees)) : null,
      authorizationCode: json.data.authorization?.authorization_code || null,
      expMonth: typeof json.data.authorization?.exp_month === 'number' ? json.data.authorization.exp_month : null,
      expYear: typeof json.data.authorization?.exp_year === 'number' ? json.data.authorization.exp_year : null,
    };
  }
}

async function deliverConciergeOnboarding(organizationId: string, userId: string | null): Promise<void> {
  const [existing] = await db.select({ id: s.supportCases.id }).from(s.supportCases).where(and(eq(s.supportCases.organizationId, organizationId), eq(s.supportCases.category, 'onboarding'), eq(s.supportCases.status, 'open'))).limit(1);
  if (existing) return;
  const supportCaseId = `supc_${crypto.randomBytes(6).toString('hex')}`;
  await db.insert(s.supportCases).values({
    id: supportCaseId,
    organizationId,
    createdByUserId: userId,
    subject: 'Priority Concierge Onboarding',
    category: 'onboarding',
    priority: 'normal',
    status: 'open',
    description: encryptPiiField(
      'supportCase.description',
      supportCaseId,
      'Assisted CSV/CRM migration, SSO metadata pairing, and governance review delivered with your concierge_onboarding add-on.',
    ),
    isDemo: false,
  });
}

/** Calendar-aligned period end: renewsAt drifts when fixed 365/30-day offsets are used. */
export function periodEndAligned(from: Date, months: number): Date {
  const d = new Date(from.getTime());
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months);
  if (d.getUTCDate() < day) d.setUTCDate(0);
  return d;
}

export interface SubscriptionActivationResult {
  transaction: typeof s.paystackTransactions.$inferSelect;
  invoice: typeof s.invoices.$inferSelect | null;
  alreadyProcessed: boolean;
}

export async function activateSubscriptionFromTransaction(txId: string, meta: { actorUserId?: string | null; actorLabel?: string; channel?: string; gatewayResponse?: string; cardBrand?: string | null; cardLast4?: string | null; cardBank?: string | null; customerCode?: string | null; authorizationCode?: string | null; expMonth?: number | null; expYear?: number | null; correlationId?: string; chargedAmountUsd?: number; nextRenewsAt?: Date | null; providerFeeMinor?: number | null } = {}): Promise<SubscriptionActivationResult> {
  const settled = await db.transaction(async (txDb) => {
    const [tx] = await txDb.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.id, txId)).for('update');
    if (!tx) throw new Error('Transaction not found.');
    // Fail closed: only recurring subscription checkouts may activate or rewrite
    // a subscription. One-off credit / marketplace / seat transactions are
    // settled by their own services and must never be interpreted as a plan
    // purchase (previously an unknown plan key fell back to Professional).
    if (!['professional', 'team', 'network', 'enterprise'].includes(tx.planKey)) {
      throw new Error(`Transaction ${tx.reference} (plan key "${tx.planKey}") is not a subscription checkout and cannot activate a subscription.`);
    }
    if (tx.status === 'success') { const [inv] = await txDb.select().from(s.invoices).where(eq(s.invoices.paystackReference, tx.reference)).limit(1); return { transaction: tx, invoice: inv ?? null, alreadyProcessed: true, planName: '', invoiceNumber: '', totalSeats: 0 }; }
    const paidAt = new Date();
    const providerFeeMinor = typeof meta.providerFeeMinor === 'number' && Number.isFinite(meta.providerFeeMinor) && meta.providerFeeMinor >= 0 && meta.providerFeeMinor <= Number(tx.amountMinor)
      ? Math.round(meta.providerFeeMinor)
      : null;
    const [updatedTx] = await txDb.update(s.paystackTransactions).set({ status: 'success', channel: meta.channel || tx.channel, gatewayResponse: meta.gatewayResponse || (tx.mode === 'sandbox' ? 'Approved (synthetic sandbox checkout)' : 'Approved via Paystack'), paidAt, ...(providerFeeMinor !== null ? { providerFeeMinor } : {}) }).where(and(eq(s.paystackTransactions.id, tx.id), eq(s.paystackTransactions.status, 'initialized'))).returning();
    if (!updatedTx) throw new Error('Transaction settlement raced with another request.');
    const plan = BILLING_PLANS[(tx.planKey as PlanKey)] ?? BILLING_PLANS.professional;
    const [activePlanVersion] = await txDb
      .select({ id: s.planVersions.id, includedSeats: s.planVersions.includedSeats })
      .from(s.planVersions)
      .where(and(eq(s.planVersions.planKey, plan.key), eq(s.planVersions.active, true)))
      .orderBy(desc(s.planVersions.version))
      .limit(1);
    const [planRow] = await txDb
      .select({ name: s.plans.name })
      .from(s.plans)
      .where(eq(s.plans.key, plan.key))
      .limit(1);
    const planName = planRow?.name ?? plan.name;
    const includedSeats = activePlanVersion?.includedSeats ?? plan.includedSeats;
    const totalSeats = includedSeats + Math.max(0, tx.extraSeats || 0);
    const monthlyPriceUsd = tx.billingCycle === 'annual' ? Math.max(1, Math.round(tx.amountUsd / 12)) : tx.amountUsd;
    const [existingSub] = await txDb.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, tx.organizationId)).for('update');
    type QuoteMeta = {
      subtotalMinor?: number;
      discountMinor?: number;
      promoDiscountMinor?: number;
      taxMinor?: number;
      taxName?: string;
      taxRatePercent?: number;
      taxInclusive?: boolean;
      minimumChargeUsd?: number;
      lineItems?: Array<{ kind: string; refKey?: string; description: string; quantity: number; unitAmountMinor: number; amountMinor: number }>;
    };
    const txMeta = (tx.metadata && typeof tx.metadata === 'object' ? tx.metadata : {}) as { quote?: QuoteMeta };
    const quoteMeta = txMeta.quote;
    // Snapshot the tax/minimum terms that produced this subscription's Paystack
    // recurring plan so renewals are validated against the price actually
    // configured, not whatever the admin tax table says months later.
    const billingSnapshot = quoteMeta && typeof quoteMeta.taxRatePercent === 'number'
      ? {
          taxName: quoteMeta.taxName || 'Tax',
          taxRatePercent: quoteMeta.taxRatePercent,
          inclusive: Boolean(quoteMeta.taxInclusive),
          ...(typeof quoteMeta.minimumChargeUsd === 'number' ? { minimumChargeUsd: quoteMeta.minimumChargeUsd } : {}),
        }
      : null;
    const lineItems = Array.isArray(quoteMeta?.lineItems) ? quoteMeta.lineItems : [];
    const invoiceSubtotalMinor = quoteMeta?.subtotalMinor ?? (tx.amountMinor + tx.discountMinor);
    const invoiceDiscountMinor = quoteMeta?.discountMinor ?? tx.discountMinor;
    const invoiceTaxMinor = quoteMeta?.taxMinor ?? 0;
    const subscriptionId = existingSub?.id ?? `sub_${crypto.randomBytes(6).toString('hex')}`;
    const previousSubscriptionCode = existingSub?.paystackSubscriptionCode ?? null;
    const previousSubscriptionToken = existingSub ? resolveSubscriptionEmailToken(existingSub) : null;
    const subscriptionConfigurationChanged = Boolean(
      existingSub &&
      (existingSub.planKey !== plan.key ||
        existingSub.billingCycle !== tx.billingCycle ||
        (existingSub.extraSeats ?? 0) !== (tx.extraSeats || 0) ||
        JSON.stringify(existingSub.addons ?? []) !== JSON.stringify(tx.addons ?? [])),
    );
    // A previously cancelled / trial-ended subscription row is reactivatable: a paid
    // checkout settles it back to active below (R3-C-02). The old throw here locked
    // every trial-expired or cancelled tenant out after paying.
    // Period-aligned renewal: keep the subscription's own schedule when this is
    // a like-for-like renewal, otherwise settle the new period from today.
    let renewsAt: Date;
    if (meta.nextRenewsAt instanceof Date) renewsAt = meta.nextRenewsAt;
    else {
      let renewsBase = paidAt;
      if (existingSub && existingSub.renewsAt instanceof Date && existingSub.renewsAt.getTime() > Date.now() && existingSub.planKey === plan.key && existingSub.billingCycle === tx.billingCycle && (existingSub.extraSeats ?? 0) === (tx.extraSeats || 0) && JSON.stringify(existingSub.addons ?? []) === JSON.stringify(tx.addons ?? []) && (existingSub.currency ?? 'USD') === (tx.currency ?? 'USD')) renewsBase = existingSub.renewsAt;
      renewsAt = periodEndAligned(renewsBase, tx.billingCycle === 'annual' ? 12 : 1);
    }
    if (existingSub) await txDb.update(s.subscriptions).set({ planKey: plan.key, planName, planVersionId: activePlanVersion?.id ?? existingSub.planVersionId ?? null, billingCycle: tx.billingCycle, seatLimit: totalSeats, extraSeats: tx.extraSeats || 0, addons: Array.isArray(tx.addons) ? tx.addons : [], currency: tx.currency, monthlyPriceUsd, status: 'active', cancelAtPeriodEnd: false, cancelledReason: null, trialStartAt: null, trialEndsAt: null, currentPeriodStart: paidAt, ...(meta.customerCode ? { paystackCustomerCode: meta.customerCode } : {}), ...(billingSnapshot ? { metadata: { ...(existingSub.metadata && typeof existingSub.metadata === 'object' ? existingSub.metadata : {}), billingSnapshot } } : {}), renewsAt, updatedAt: paidAt }).where(eq(s.subscriptions.organizationId, tx.organizationId));
    else await txDb.insert(s.subscriptions).values({ id: subscriptionId, organizationId: tx.organizationId, planKey: plan.key, planName, planVersionId: activePlanVersion?.id ?? null, billingCycle: tx.billingCycle, seatLimit: totalSeats, seatsUsed: 1, extraSeats: tx.extraSeats || 0, addons: Array.isArray(tx.addons) ? tx.addons : [], currency: tx.currency, monthlyPriceUsd, status: 'active', paystackCustomerCode: meta.customerCode ?? null, currentPeriodStart: paidAt, renewsAt, ...(billingSnapshot ? { metadata: { billingSnapshot } } : {}), isDemo: tx.isDemo });
    await recordSubscriptionMovement(txDb, {
      previous: existingSub ?? null,
      next: { id: subscriptionId, organizationId: tx.organizationId, status: 'active', planKey: plan.key, monthlyPriceUsd, isDemo: tx.isDemo },
      sourceReference: `checkout:${tx.reference}`,
      occurredAt: paidAt,
    });
    await txDb.delete(s.subscriptionItems).where(eq(s.subscriptionItems.subscriptionId, subscriptionId));
    if (lineItems.length > 0) {
      await txDb.insert(s.subscriptionItems).values(
        lineItems.map((item) => ({
          id: `si_${crypto.randomBytes(6).toString('hex')}`,
          subscriptionId,
          kind: item.kind,
          refKey: item.refKey ?? '',
          quantity: item.quantity,
          unitAmountMinor: item.unitAmountMinor,
          currency: tx.currency,
          proration: item.kind === 'proration',
          metadata: { description: item.description },
        })),
      );
    }
    const [orgBefore] = await txDb.select({ planTier: s.organizations.planTier, retentionDays: s.organizations.retentionDays }).from(s.organizations).where(eq(s.organizations.id, tx.organizationId)).limit(1);
    await txDb.update(s.organizations).set({ planTier: plan.key, updatedAt: paidAt }).where(eq(s.organizations.id, tx.organizationId));
    // A self-serve personal workspace (`org_<userId>`) that buys Business or above
    // becomes an organization: its owner gains the Host console to invite members.
    if (plan.key === 'team' || plan.key === 'network' || plan.key === 'enterprise') {
      const personalOwnerId = tx.organizationId.startsWith('org_') ? tx.organizationId.slice(4) : null;
      if (personalOwnerId) {
        await txDb
          .update(s.organizationMembers)
          .set({ roleKey: 'org_admin' })
          .where(
            and(
              eq(s.organizationMembers.organizationId, tx.organizationId),
              eq(s.organizationMembers.userId, personalOwnerId),
              inArray(s.organizationMembers.roleKey, ['member', 'relationship_manager']),
            ),
          );
      }
    }
    // Audit-log retention is part of what the plan sells: activating a plan
    // change moves the org to the bought tier (pricing row 90/365/730 days,
    // Enterprise custom up to 10 years) instead of leaving the previous plan's
    // window in place until a manual PATCH re-clamps it. A like-for-like renewal
    // keeps the org's configured window untouched.
    if (orgBefore && orgBefore.planTier !== plan.key) {
      const currentDays = orgBefore.retentionDays ?? 365;
      const [retentionFeature] = activePlanVersion
        ? await txDb
            .select({ limitValue: s.planFeatures.limitValue })
            .from(s.planFeatures)
            .where(and(eq(s.planFeatures.planVersionId, activePlanVersion.id), eq(s.planFeatures.featureKey, 'retention_days')))
            .limit(1)
        : [];
      const tierDays =
        typeof retentionFeature?.limitValue === 'number' && retentionFeature.limitValue > 0
          ? retentionFeature.limitValue
          : plan.key === 'enterprise'
            ? planRetentionCapDays('enterprise', paidAt)
            : PLAN_RETENTION_DAY_CAPS[plan.key as PlanKey] ?? 365;
      let nextDays = clampRetentionDays(plan.key, currentDays);
      if (tierDays > currentDays) nextDays = Math.min(tierDays, planRetentionCapDays(plan.key, paidAt));
      else if (tierDays < currentDays) nextDays = Math.max(30, Math.min(nextDays, tierDays));
      if (nextDays !== currentDays) {
        await txDb.update(s.organizations).set({ retentionDays: nextDays, updatedAt: paidAt }).where(eq(s.organizations.id, tx.organizationId));
      }
    }
    if (tx.promoCode && !tx.isDemo) {
      const [promoRow] = await txDb.select().from(s.promoCodes).where(eq(s.promoCodes.code, tx.promoCode.toUpperCase())).limit(1).for('update');
      if (promoRow) {
        const maxRedeems = typeof promoRow.maxRedemptions === 'number' ? promoRow.maxRedemptions : 0;
        if (maxRedeems > 0 && (promoRow.redemptionCount ?? 0) >= maxRedeems) {
          // The customer already paid the discounted amount; never roll back
          // settlement after capture. Record the over-redemption for finance.
          console.warn(`[billing] Promo ${tx.promoCode} exceeded max redemptions during settlement of ${tx.reference}; granting paid entitlement and recording redemption.`);
        }
        await txDb.update(s.promoCodes).set({ redemptionCount: (promoRow.redemptionCount ?? 0) + 1 }).where(eq(s.promoCodes.id, promoRow.id));
      } else {
        console.warn(`[billing] Promo ${tx.promoCode} was not found during settlement of ${tx.reference}; granting paid entitlement.`);
      }
    }
    if (meta.cardLast4) {
      const [p] = await txDb.select({ id: s.billingProfiles.id, preferredCurrency: s.billingProfiles.preferredCurrency }).from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, tx.organizationId));
      if (p) await txDb.update(s.billingProfiles).set({ lastCardBrand: meta.cardBrand || 'Card', lastCardLast4: meta.cardLast4.slice(-4), lastCardBank: meta.cardBank || (tx.mode === 'sandbox' ? 'Paystack Sandbox' : 'Card Issuer'), ...(p.preferredCurrency ? {} : { preferredCurrency: tx.currency }), updatedAt: paidAt }).where(eq(s.billingProfiles.organizationId, tx.organizationId));
    }
    const ym = `${paidAt.getUTCFullYear()}${String(paidAt.getUTCMonth() + 1).padStart(2, '0')}`;
    const invoiceNumber = `INV-TSR-${ym}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [invoice] = await txDb.insert(s.invoices).values({
      id: `inv_${crypto.randomBytes(6).toString('hex')}`,
      organizationId: tx.organizationId,
      invoiceNumber,
      amountUsd: typeof meta.chargedAmountUsd === 'number' ? meta.chargedAmountUsd : tx.amountUsd,
      currency: tx.currency,
      amountMinor: tx.amountMinor,
      subtotalMinor: invoiceSubtotalMinor,
      discountMinor: invoiceDiscountMinor,
      taxMinor: invoiceTaxMinor,
      amountPaidMinor: tx.amountMinor,
      amountDueMinor: 0,
      planName,
      billingCycle: tx.billingCycle,
      paystackReference: tx.reference,
      status: 'paid',
      periodLabel: `${paidAt.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })} · ${tx.billingCycle === 'annual' ? 'Annual' : 'Monthly'}${tx.isDemo ? ' (Sandbox)' : ''}`,
      issuedAt: paidAt,
      isDemo: tx.isDemo,
    }).returning();
    const invoiceLines = lineItems.length > 0
      ? lineItems
      : [{ kind: 'plan', refKey: plan.key, description: `${planName} plan`, quantity: 1, unitAmountMinor: tx.amountMinor, amountMinor: tx.amountMinor }];
    if (invoice) {
      if (!tx.isDemo) {
        await createRevenueRecognitionScheduleInTransaction(txDb, {
          organizationId: tx.organizationId,
          invoiceId: invoice.id,
          subscriptionId,
          currency: tx.currency,
          totalDeferredMinor: Number(tx.amountMinor) + invoiceDiscountMinor - invoiceTaxMinor,
          periodStart: paidAt,
          periodEnd: renewsAt,
        });
      }
      await txDb.insert(s.invoiceItems).values(
        invoiceLines.map((item) => ({
          id: `invi_${crypto.randomBytes(6).toString('hex')}`,
          invoiceId: invoice.id,
          description: item.description,
          kind: item.kind,
          quantity: String(item.quantity),
          unitAmountMinor: item.unitAmountMinor,
          amountMinor: item.amountMinor,
          metadata: { refKey: item.refKey ?? '' },
        })),
      );
    }
    if (Array.isArray(tx.addons)) {
      for (const addonKey of tx.addons) {
        if (typeof addonKey !== 'string' || !addonKey) continue;
        await txDb.insert(s.addOnPurchases).values({
          id: `aop_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: tx.organizationId,
          addonKey,
          subscriptionId,
          quantity: 1,
          status: 'active',
          providerReference: tx.reference,
          startsAt: paidAt,
          endsAt: periodEndAligned(paidAt, tx.billingCycle === 'annual' ? 12 : 1),
        }).onConflictDoNothing();
      }
    }
    if (tx.promoCode && !tx.isDemo) {
      await txDb.insert(s.promotionRedemptions).values({
        id: `pr_${tx.reference}`,
        organizationId: tx.organizationId,
        promoCode: tx.promoCode.toUpperCase(),
        subscriptionId,
        amountMinor: quoteMeta?.promoDiscountMinor ?? tx.discountMinor,
        currency: tx.currency,
        redeemedAt: paidAt,
      }).onConflictDoNothing();
    }
    let paymentMethodId: string | null = null;
    if (meta.cardLast4) {
      // provider_method_ref is globally unique. Scope it to the owning
      // organization so two workspaces that Paystack maps to the same customer /
      // authorization code can never hijack each other's saved payment method.
      const rawMethodRef = meta.authorizationCode || (tx.mode === 'sandbox' ? `sandbox:${tx.reference}` : `paystack:${meta.customerCode || tx.reference}`);
      const methodRef = `paystack:${tx.organizationId}:${rawMethodRef}`;
      const protectedRef = protectPaymentMethodRef(methodRef, tx.organizationId);
      const cardMetadata = {
        brand: meta.cardBrand || 'Card',
        last4: meta.cardLast4.slice(-4),
        expMonth: meta.expMonth ?? null,
        expYear: meta.expYear ?? null,
        status: 'active',
      };
      // Migrate a legacy plaintext row (same org + ref) to the hashed lookup +
      // encrypted ciphertext in place so the unique lookup key is not duplicated.
      const [legacyMethod] = await txDb
        .select({ id: s.paymentMethods.id })
        .from(s.paymentMethods)
        .where(and(eq(s.paymentMethods.organizationId, tx.organizationId), or(eq(s.paymentMethods.providerMethodRef, protectedRef.lookup), eq(s.paymentMethods.providerMethodRef, methodRef))))
        .limit(1);
      let method: typeof s.paymentMethods.$inferSelect | undefined;
      if (legacyMethod) {
        [method] = await txDb
          .update(s.paymentMethods)
          .set({ providerMethodRef: protectedRef.lookup, providerMethodRefEnc: protectedRef.encrypted, ...cardMetadata })
          .where(eq(s.paymentMethods.id, legacyMethod.id))
          .returning();
      } else {
        [method] = await txDb.insert(s.paymentMethods).values({
          id: `pm_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: tx.organizationId,
          provider: 'paystack',
          providerMethodRef: protectedRef.lookup,
          providerMethodRefEnc: protectedRef.encrypted,
          ...cardMetadata,
          isDefault: true,
        }).onConflictDoUpdate({
          target: s.paymentMethods.providerMethodRef,
          set: { providerMethodRefEnc: protectedRef.encrypted, ...cardMetadata },
        }).returning();
      }
      if (method) {
        paymentMethodId = method.id;
        await txDb.update(s.paymentMethods).set({ isDefault: false }).where(and(eq(s.paymentMethods.organizationId, tx.organizationId), ne(s.paymentMethods.id, method.id)));
        await txDb.update(s.paymentMethods).set({ isDefault: true }).where(eq(s.paymentMethods.id, method.id));
        await txDb.update(s.subscriptions).set({ paymentMethodId: method.id, updatedAt: paidAt }).where(eq(s.subscriptions.organizationId, tx.organizationId));
      }
    }
    if (!tx.isDemo && invoice) {
      // Serialize with manual/other commission accrual for this invoice.
      await txDb.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`partner-commission:${invoice.id}`}))`);
      const [referral] = await txDb
        .select({ partnerId: s.referralEvents.partnerId })
        .from(s.referralEvents)
        .where(and(eq(s.referralEvents.referredOrganizationId, tx.organizationId), isNotNull(s.referralEvents.partnerId), eq(s.referralEvents.eventType, 'signup')))
        .orderBy(asc(s.referralEvents.occurredAt))
        .limit(1);
      if (referral?.partnerId) {
        const [partner] = await txDb.select().from(s.partnerAccounts).where(eq(s.partnerAccounts.id, referral.partnerId)).limit(1);
        if (partner && partner.status === 'active' && partner.commissionPercent > 0 && partner.organizationId !== tx.organizationId) {
          const [existingCommission] = await txDb
            .select({ id: s.partnerCommissions.id })
            .from(s.partnerCommissions)
            .where(and(eq(s.partnerCommissions.invoiceId, invoice.id), eq(s.partnerCommissions.partnerId, partner.id)))
            .limit(1);
          if (!existingCommission) {
            await txDb.insert(s.partnerCommissions).values({
              id: `pcm_${crypto.randomBytes(6).toString('hex')}`,
              partnerId: partner.id,
              organizationId: tx.organizationId,
              invoiceId: invoice.id,
              amountMinor: Math.round((Number(invoice.amountPaidMinor || invoice.amountMinor) * partner.commissionPercent) / 100),
              currency: invoice.currency,
              status: 'accrued',
            }).onConflictDoNothing();
          }
        }
      }
    }
    return { transaction: updatedTx, invoice: invoice ?? null, alreadyProcessed: false, planName, invoiceNumber, totalSeats, previousSubscriptionCode, previousSubscriptionToken, subscriptionConfigurationChanged, paymentMethodId };
  });
  const tx = settled.transaction;
  if (!tx.isDemo && Number(tx.providerFeeMinor || 0) > 0) {
    // Keep the gross checkout going through cash, then move the verified
    // provider fee out of cash as a separate expense journal. Unknown fees are
    // left null and surfaced by provider reconciliation, never assumed zero.
    await postLedgerEvent({
      organizationId: tx.organizationId,
      referenceType: 'payment_fee',
      referenceId: tx.reference,
      currency: tx.currency,
      idempotencyKey: `payment-fee:${tx.reference}`,
      entries: [
        { account: 'provider_fees', debitMinor: Number(tx.providerFeeMinor), description: `Paystack fee ${tx.reference}` },
        { account: 'cash', creditMinor: Number(tx.providerFeeMinor), description: `Paystack fee withheld ${tx.reference}` },
      ],
    }).catch((e) => console.error('Provider fee ledger posting failed:', e instanceof Error ? e.message : e));
  }
  if (settled.alreadyProcessed) return { transaction: settled.transaction, invoice: settled.invoice, alreadyProcessed: true };
  if (!tx.isDemo && settled.invoice) {
    const inv = settled.invoice;
    const discountMinor = Number(inv.discountMinor || 0);
    const taxMinor = Number(inv.taxMinor || 0);
    const revenueMinor = Number(tx.amountMinor) + discountMinor - taxMinor;
    await postLedgerEvent({
      organizationId: tx.organizationId,
      referenceType: 'payment',
      referenceId: tx.reference,
      currency: tx.currency,
      idempotencyKey: `checkout:${tx.reference}`,
      entries: [
        { account: 'cash', debitMinor: Number(tx.amountMinor), description: `Checkout payment ${tx.reference}` },
        ...(discountMinor > 0 ? [{ account: 'promotional_discounts', debitMinor: discountMinor, description: `Discounts on ${inv.invoiceNumber}` }] : []),
        { account: 'deferred_revenue', creditMinor: revenueMinor, description: `Deferred subscription revenue ${inv.invoiceNumber}` },
        ...(taxMinor > 0 ? [{ account: 'tax_payable', creditMinor: taxMinor, description: `Tax on ${inv.invoiceNumber}` }] : []),
      ],
    }).catch((e) => console.error('Checkout ledger posting failed:', e instanceof Error ? e.message : e));
  }
  if (settled.subscriptionConfigurationChanged && settled.previousSubscriptionCode && !tx.isDemo) {
    const oldCode = splitPaystackSubscriptionCode(settled.previousSubscriptionCode);
    if (oldCode) {
      const disabled = await disablePaystackSubscription({ code: oldCode.code, emailToken: settled.previousSubscriptionToken ?? oldCode.token }).catch(() => ({ disabled: false, message: 'Provider disable failed' }));
      if (!disabled.disabled) {
        console.error('Previous Paystack subscription disable failed after plan change:', disabled.message);
      }
    }
  }
  await appendAuditEvent({ organizationId: tx.organizationId, actorUserId: meta.actorUserId ?? tx.userId, actorLabel: meta.actorLabel || 'Paystack Billing', action: 'billing.payment_settled', resourceType: 'paystack_transaction', resourceId: tx.reference, summary: `Settled ${settled.planName} (${tx.billingCycle}, ${settled.totalSeats} seats) via ${meta.channel || tx.channel} [${tx.mode}] — ${tx.currency} ${(tx.amountMinor / 100).toFixed(2)}.`, correlationId: meta.correlationId, isDemo: tx.isDemo });
  // Maintain seatsUsed immediately after settlement.
  await syncSeatsUsed(tx.organizationId).catch((e) => console.error('Seats sync after checkout failed:', e instanceof Error ? e.message : e));
  // Re-align seat allowances and usage meters with the purchased plan immediately.
  await syncUsageLimits(tx.organizationId, undefined, currentPeriodLabel(), Array.isArray(tx.addons) ? (tx.addons as string[]) : []).catch((e) => console.error('Usage sync after checkout failed:', e instanceof Error ? e.message : e));
  if (!tx.isDemo && Array.isArray(tx.addons) && (tx.addons as string[]).includes('concierge_onboarding')) {
    await deliverConciergeOnboarding(tx.organizationId, tx.userId).catch((e) => console.error('Concierge onboarding delivery failed:', e instanceof Error ? e.message : e));
  }
  if (tx.userId) {
    await db.insert(s.notifications).values({ id: `not_${crypto.randomBytes(6).toString('hex')}`, organizationId: tx.organizationId, userId: tx.userId, kind: 'system', title: `Subscription updated to ${settled.planName}`, body: `Receipt ${settled.invoiceNumber} recorded for reference ${tx.reference}.`, actionUrl: '/org/billing', read: false, isDemo: tx.isDemo }).catch((e) => console.error('Subscription notification insert failed:', e instanceof Error ? e.message : e));
  void emitWebhookEvent(tx.organizationId, 'notification.created', { kind: 'system', title: `Subscription updated to ${settled.planName}`, body: `Receipt ${settled.invoiceNumber} recorded for reference ${tx.reference}.` }).catch(() => undefined);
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

/**
 * Settle a one-off prorated extra-seat purchase (`TSR-SEAT-…` reference).
 * Adds the purchased seats to `seatLimit` for the remainder of the current
 * billing period, records an invoice, and audits `billing.seats_purchased`.
 * Recurring extras (`extraSeats`) and the renewal schedule are intentionally
 * untouched: renewals re-derive `seatLimit` from the Paystack plan's extras.
 */
export async function settleSeatPurchaseTransaction(
  txId: string,
  meta: {
    paidMinor: number;
    currency: string;
    channel?: string;
    gatewayResponse?: string;
    actorUserId?: string | null;
    actorLabel?: string;
    correlationId?: string;
    providerFeeMinor?: number | null;
  },
): Promise<{
  transaction: typeof s.paystackTransactions.$inferSelect;
  invoice: typeof s.invoices.$inferSelect | null;
  alreadyProcessed: boolean;
  seats: number;
}> {
  const settled = await db.transaction(async (txDb) => {
    const [tx] = await txDb.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.id, txId)).for('update');
    if (!tx) throw new Error('Seat purchase transaction not found.');
    const seats = typeof tx.extraSeats === 'number' ? tx.extraSeats : 0;
    if (tx.status === 'success') {
      const [inv] = await txDb.select().from(s.invoices).where(eq(s.invoices.paystackReference, tx.reference)).limit(1);
      return { transaction: tx, invoice: inv ?? null, alreadyProcessed: true, seats };
    }
    if (seats <= 0) throw new Error('Seat purchase transaction carries no seats.');
    const providerFeeMinor = normalizeProviderFeeMinor(meta.providerFeeMinor, Number(tx.amountMinor));
    const paidAt = new Date();
    const [updatedTx] = await txDb
      .update(s.paystackTransactions)
      .set({
        status: 'success',
        channel: meta.channel || tx.channel,
        gatewayResponse: meta.gatewayResponse || 'Seat purchase settled',
        paidAt,
        ...(providerFeeMinor !== null ? { providerFeeMinor } : {}),
      })
      .where(and(eq(s.paystackTransactions.id, tx.id), eq(s.paystackTransactions.status, 'initialized')))
      .returning();
    if (!updatedTx) throw new Error('Seat purchase settlement raced with another request.');
    const [sub] = await txDb
      .select()
      .from(s.subscriptions)
      .where(eq(s.subscriptions.organizationId, tx.organizationId))
      .for('update')
      .limit(1);
    if (!sub || sub.status === 'cancelled') throw new Error('Subscription is not active for seat purchase grant.');
    // W-17: re-check the plan's extra-seat cap at settle time - plan/addon config
    // can change between initialize and settle - before granting the seats.
    const [seatPlanVersion] = sub.planVersionId
      ? await txDb
          .select({ includedSeats: s.planVersions.includedSeats, maxExtraSeats: s.planVersions.maxExtraSeats })
          .from(s.planVersions)
          .where(eq(s.planVersions.id, sub.planVersionId))
          .limit(1)
      : await txDb
          .select({ includedSeats: s.planVersions.includedSeats, maxExtraSeats: s.planVersions.maxExtraSeats })
          .from(s.planVersions)
          .where(and(eq(s.planVersions.planKey, sub.planKey), eq(s.planVersions.active, true)))
          .orderBy(desc(s.planVersions.version))
          .limit(1);
    const planDefSeat = BILLING_PLANS[(sub.planKey as PlanKey)] ?? BILLING_PLANS.professional;
    const includedSeats = seatPlanVersion?.includedSeats ?? planDefSeat.includedSeats;
    const maxExtraSeats = seatPlanVersion?.maxExtraSeats ?? planDefSeat.maxExtraSeats;
    const currentCapacity = typeof sub.seatLimit === 'number' ? sub.seatLimit : includedSeats;
    if (currentCapacity + seats > includedSeats + maxExtraSeats) throw new Error(`Extra-seat purchase exceeds the plan's seat cap at settlement (${currentCapacity} + ${seats} > ${includedSeats + maxExtraSeats}); settlement refused.`);
    await txDb
      .update(s.subscriptions)
      .set({ seatLimit: sql`${s.subscriptions.seatLimit} + ${seats}`, updatedAt: paidAt })
      .where(eq(s.subscriptions.organizationId, tx.organizationId));
    const invoiceNumber = `INV-TSR-${paidAt.getUTCFullYear()}${String(paidAt.getUTCMonth() + 1).padStart(2, '0')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [invoice] = await txDb
      .insert(s.invoices)
      .values({
        id: `inv_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: tx.organizationId,
        invoiceNumber,
        amountUsd: chargedUsdFromMinor(meta.paidMinor, meta.currency),
        currency: tx.currency,
        amountMinor: tx.amountMinor,
        planName: sub.planName || 'Extra seats',
        billingCycle: sub.billingCycle || 'monthly',
        paystackReference: tx.reference,
        status: 'paid',
        subtotalMinor: tx.amountMinor,
        amountPaidMinor: tx.amountMinor,
        amountDueMinor: 0,
        periodLabel: `${paidAt.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })} · Extra seats`,
        issuedAt: paidAt,
        isDemo: false,
      })
      .returning();
    if (invoice) {
      await txDb.insert(s.invoiceItems).values({
        id: `invi_${crypto.randomBytes(6).toString('hex')}`,
        invoiceId: invoice.id,
        description: `Extra seats (${seats})`,
        kind: 'seat',
        quantity: '1',
        unitAmountMinor: tx.amountMinor,
        amountMinor: tx.amountMinor,
        metadata: { seats },
      });
    }
    return { transaction: updatedTx, invoice: invoice ?? null, alreadyProcessed: false, seats };
  });
  if (settled.alreadyProcessed) return settled;
  if (settled.invoice) {
    await postLedgerEvent({
      organizationId: settled.transaction.organizationId,
      referenceType: 'payment',
      referenceId: settled.transaction.reference,
      currency: settled.transaction.currency,
      idempotencyKey: `seat-purchase:${settled.transaction.reference}`,
      entries: [
        { account: 'cash', debitMinor: Number(settled.transaction.amountMinor), description: `Extra seat payment ${settled.transaction.reference}` },
        { account: 'subscription_revenue', creditMinor: Number(settled.transaction.amountMinor), description: `Extra seats ${settled.invoice.invoiceNumber}` },
      ],
    }).catch((e) => console.error('Seat purchase ledger posting failed:', e instanceof Error ? e.message : e));
    if (!settled.transaction.isDemo && Number(settled.transaction.providerFeeMinor || 0) > 0) {
      await postProviderFeeJournal({
        organizationId: settled.transaction.organizationId,
        reference: settled.transaction.reference,
        currency: settled.transaction.currency,
        feeMinor: Number(settled.transaction.providerFeeMinor),
      }).catch((e) => console.error('Seat purchase fee ledger posting failed:', e instanceof Error ? e.message : e));
    }
  }
  await appendAuditEvent({
    organizationId: settled.transaction.organizationId,
    actorUserId: meta.actorUserId ?? null,
    actorLabel: meta.actorLabel || 'Paystack Billing',
    action: 'billing.seats_purchased',
    resourceType: 'subscription',
    resourceId: settled.transaction.organizationId,
    summary: `Extra seats purchased (${settled.seats}) for ${settled.transaction.currency} ${(meta.paidMinor / 100).toFixed(2)} via ${settled.transaction.reference}.`,
    correlationId: meta.correlationId,
    isDemo: false,
  });
  // W-17: keep seatsUsed and usage meters in sync right after settlement instead
  // of waiting for the next lifecycle tick; plan/addon config may have changed.
  await syncSeatsUsed(settled.transaction.organizationId).catch((e) => console.error('Seats sync after seat purchase failed:', e instanceof Error ? e.message : e));
  const [subAfter] = await db.select({ planKey: s.subscriptions.planKey, addons: s.subscriptions.addons }).from(s.subscriptions).where(eq(s.subscriptions.organizationId, settled.transaction.organizationId)).limit(1);
  await syncUsageLimits(settled.transaction.organizationId, undefined, currentPeriodLabel(), Array.isArray(subAfter?.addons) ? (subAfter.addons as string[]) : []).catch((e) => console.error('Usage sync after seat purchase failed:', e instanceof Error ? e.message : e));
  return settled;
}

/**
 * Charge an existing Paystack card authorisation for an explicitly consented
 * stored mandate (credit auto top-up). Only an explicit provider "success" is
 * authoritative; timeout/server/ambiguous responses are returned as unknown so
 * callers never issue a second charge automatically.
 */
export async function chargePaystackAuthorization(input: {
  authorizationCode: string;
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  metadata: Record<string, unknown>;
}): Promise<{ status: 'succeeded' | 'failed' | 'unknown'; message?: string; feeMinor?: number | null }> {
  const secret = getPaystackSecret();
  if (secret.length < 10) return { status: 'failed', message: 'Payment provider is not configured.' };
  if (!/^AUTH_[A-Za-z0-9]+$/.test(input.authorizationCode)) return { status: 'failed', message: 'Stored payment method is not a reusable Paystack card authorization.' };
  let resp: Response;
  try {
    resp = await fetch(`${PAYSTACK_API_BASE}/transaction/charge_authorization`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        authorization_code: input.authorizationCode,
        email: input.email,
        amount: Math.round(input.amountMinor),
        currency: input.currency.toUpperCase(),
        reference: input.reference,
        metadata: input.metadata,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { status: 'unknown', message: 'Provider request timed out or failed; verify with the provider before retrying.' };
  }
  const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: { status?: string; gateway_response?: string; fees?: number | string | null } };
  if (!resp.ok) {
    return resp.status >= 500
      ? { status: 'unknown', message: `Provider returned HTTP ${resp.status}; verify before retrying.` }
      : { status: 'failed', message: (json.message || `Provider rejected the charge (HTTP ${resp.status}).`).slice(0, 240) };
  }
  if (!json.status) return { status: 'failed', message: (json.message || 'Provider rejected the charge.').slice(0, 240) };
  const providerStatus = String(json.data?.status || '').toLowerCase();
  if (providerStatus === 'success') {
    return { status: 'succeeded', feeMinor: normalizeProviderFeeMinor(json.data?.fees, Math.round(input.amountMinor)) };
  }
  if (providerStatus === 'failed' || providerStatus === 'reversed') {
    return { status: 'failed', message: (json.data?.gateway_response || json.message || 'Provider declined the charge.').slice(0, 240) };
  }
  return { status: 'unknown', message: `Provider returned status "${providerStatus || 'missing'}"; verify before retrying.` };
}
