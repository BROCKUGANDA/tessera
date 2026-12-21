import crypto from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { BILLING_PLANS, type PlanKey } from '../../domain/billingAndTools.ts';
import { appendAuditEvent } from './audit.ts';
import { sendBillingReceiptEmail } from './email.ts';

const PAYSTACK_API_BASE = 'https://api.paystack.co';

export function getPaystackSecret(): string {
  return (process.env['PAYSTACK_SECRET_KEY'] || '').trim();
}

export function getPaystackPublicKey(): string {
  return (process.env['PAYSTACK_PUBLIC_KEY'] || '').trim();
}

export function getPaystackWebhookSecret(): string {
  return (process.env['PAYSTACK_WEBHOOK_SECRET'] || process.env['PAYSTACK_SECRET_KEY'] || '').trim();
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

export async function activateSubscriptionFromTransaction(
  txId: string,
  meta: {
    actorUserId?: string | null;
    actorLabel?: string;
    channel?: string;
    gatewayResponse?: string;
    cardBrand?: string | null;
    cardLast4?: string | null;
    cardBank?: string | null;
    customerCode?: string | null;
    correlationId?: string;
  } = {},
): Promise<{ transaction: typeof s.paystackTransactions.$inferSelect; invoice: typeof s.invoices.$inferSelect | null; alreadyProcessed: boolean }> {
  const [tx] = await db
    .select()
    .from(s.paystackTransactions)
    .where(eq(s.paystackTransactions.id, txId));

  if (!tx) {
    throw new Error('Transaction not found.');
  }

  if (tx.status === 'success') {
    const [existingInv] = await db
      .select()
      .from(s.invoices)
      .where(eq(s.invoices.paystackReference, tx.reference))
      .limit(1);
    return { transaction: tx, invoice: existingInv ?? null, alreadyProcessed: true };
  }

  const paidAt = new Date();
  const [updatedTx] = await db
    .update(s.paystackTransactions)
    .set({
      status: 'success',
      channel: meta.channel || tx.channel,
      gatewayResponse:
        meta.gatewayResponse ||
        (tx.mode === 'sandbox' ? 'Approved (synthetic sandbox checkout)' : 'Approved via Paystack'),
      paidAt,
    })
    .where(eq(s.paystackTransactions.id, tx.id))
    .returning();

  const plan = BILLING_PLANS[(tx.planKey as PlanKey)] ?? BILLING_PLANS.professional;
  const totalSeats = plan.includedSeats + Math.max(0, tx.extraSeats || 0);
  const renewsAt = new Date(
    Date.now() + (tx.billingCycle === 'annual' ? 365 : 30) * 86_400_000,
  );
  const monthlyPriceUsd =
    tx.billingCycle === 'annual' ? Math.max(1, Math.round(tx.amountUsd / 12)) : tx.amountUsd;

  const [existingSub] = await db
    .select()
    .from(s.subscriptions)
    .where(eq(s.subscriptions.organizationId, tx.organizationId));

  if (existingSub) {
    await db
      .update(s.subscriptions)
      .set({
        planKey: plan.key,
        planName: plan.name,
        billingCycle: tx.billingCycle,
        seatLimit: totalSeats,
        extraSeats: tx.extraSeats || 0,
        addons: Array.isArray(tx.addons) ? tx.addons : [],
        currency: tx.currency,
        monthlyPriceUsd,
        status: 'active',
        cancelAtPeriodEnd: false,
        cancelledReason: null,
        ...(meta.customerCode ? { paystackCustomerCode: meta.customerCode } : {}),
        renewsAt,
        updatedAt: paidAt,
      })
      .where(eq(s.subscriptions.organizationId, tx.organizationId));
  } else {
    await db.insert(s.subscriptions).values({
      id: `sub_${crypto.randomBytes(6).toString('hex')}`,
      organizationId: tx.organizationId,
      planKey: plan.key,
      planName: plan.name,
      billingCycle: tx.billingCycle,
      seatLimit: totalSeats,
      seatsUsed: 1,
      extraSeats: tx.extraSeats || 0,
      addons: Array.isArray(tx.addons) ? tx.addons : [],
      currency: tx.currency,
      monthlyPriceUsd,
      status: 'active',
      renewsAt,
      isDemo: tx.isDemo,
    });
  }

  await db
    .update(s.organizations)
    .set({ planTier: plan.key, updatedAt: paidAt })
    .where(eq(s.organizations.id, tx.organizationId));

  if (meta.cardLast4) {
    const [existingProfile] = await db
      .select({ id: s.billingProfiles.id })
      .from(s.billingProfiles)
      .where(eq(s.billingProfiles.organizationId, tx.organizationId));
    if (existingProfile) {
      await db
        .update(s.billingProfiles)
        .set({
          lastCardBrand: meta.cardBrand || 'Card',
          lastCardLast4: meta.cardLast4.slice(-4),
          lastCardBank: meta.cardBank || (tx.mode === 'sandbox' ? 'Paystack Sandbox' : 'Card Issuer'),
          preferredCurrency: tx.currency,
          updatedAt: paidAt,
        })
        .where(eq(s.billingProfiles.organizationId, tx.organizationId));
    }
  }

  const ym = `${paidAt.getUTCFullYear()}${String(paidAt.getUTCMonth() + 1).padStart(2, '0')}`;
  const invoiceNumber = `INV-TSR-${ym}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const periodLabel = `${paidAt.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })} · ${tx.billingCycle === 'annual' ? 'Annual' : 'Monthly'}${tx.isDemo ? ' (Sandbox)' : ''}`;

  const [invoice] = await db
    .insert(s.invoices)
    .values({
      id: `inv_${crypto.randomBytes(6).toString('hex')}`,
      organizationId: tx.organizationId,
      invoiceNumber,
      amountUsd: tx.amountUsd,
      currency: tx.currency,
      amountMinor: tx.amountMinor,
      planName: plan.name,
      billingCycle: tx.billingCycle,
      paystackReference: tx.reference,
      status: 'paid',
      periodLabel,
      issuedAt: paidAt,
      isDemo: tx.isDemo,
    })
    .returning();

  if (tx.promoCode && !tx.isDemo) {
    // Atomic cap guard: only increment while redemptions remain under the cap,
    // so concurrent settlements cannot over-redeem past maxRedemptions.
    const [capped] = await db
      .update(s.promoCodes)
      .set({ redemptionCount: sql`${s.promoCodes.redemptionCount} + 1` })
      .where(
        and(
          eq(s.promoCodes.code, tx.promoCode.toUpperCase()),
          sql`${s.promoCodes.maxRedemptions} <= 0 OR ${s.promoCodes.redemptionCount} < ${s.promoCodes.maxRedemptions}`,
        ),
      )
      .returning({ id: s.promoCodes.id });
    void capped;
  }

  await appendAuditEvent({
    organizationId: tx.organizationId,
    actorUserId: meta.actorUserId ?? tx.userId,
    actorLabel: meta.actorLabel || 'Paystack Billing',
    action: 'billing.payment_settled',
    resourceType: 'paystack_transaction',
    resourceId: tx.reference,
    summary: `Settled ${plan.name} (${tx.billingCycle}, ${totalSeats} seats) via ${meta.channel || tx.channel} [${tx.mode}] — ${tx.currency} ${(tx.amountMinor / 100).toFixed(2)}.`,
    correlationId: meta.correlationId,
    isDemo: tx.isDemo,
  });

  if (tx.userId) {
    await db.insert(s.notifications).values({
      id: `not_${crypto.randomBytes(6).toString('hex')}`,
      organizationId: tx.organizationId,
      userId: tx.userId,
      kind: 'system',
      title: `Subscription updated to ${plan.name}`,
      body: `Receipt ${invoiceNumber} recorded for reference ${tx.reference}.`,
      actionUrl: '/org/billing',
      read: false,
      isDemo: tx.isDemo,
    }).catch(() => {});
  }

  // Email a branded receipt for live payments (best effort, never blocks settlement).
  if (tx.userId && !tx.isDemo) {
    try {
      const [payer] = await db
        .select({ email: s.users.email })
        .from(s.users)
        .where(eq(s.users.id, tx.userId))
        .limit(1);
      if (payer?.email) {
        const formattedAmount = `${tx.currency} ${(tx.amountMinor / 100).toFixed(2)}`;
        void sendBillingReceiptEmail(payer.email, formattedAmount, plan.name).catch((e) =>
          console.error('Billing receipt email failed:', e instanceof Error ? e.message : e),
        );
      }
    } catch (err) {
      console.error('Billing receipt lookup failed:', err instanceof Error ? err.message : err);
    }
  }

  return { transaction: updatedTx, invoice: invoice ?? null, alreadyProcessed: false };
}
