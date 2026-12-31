import crypto from 'node:crypto';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import type { PaymentProvider } from './paymentProvider.ts';
import { getPaymentProvider } from './paystackProvider.ts';
import { getUsableCreditBalance } from './credits.ts';
import { postLedgerEvent } from './ledger.ts';
import { createCreditRecognitionScheduleInTransaction } from './creditRecognition.ts';
import { appendAuditEvent } from '../audit.ts';
import { normalizeProviderFeeMinor, postProviderFeeJournal } from './providerFees.ts';
import { resolvePaymentMethodRef } from './paystackCredentials.ts';

export const AUTO_TOPUP_CONSENT_VERSION = 'auto-topup-v1';

function periodLabel(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function usableMethodRef(provider: string, methodRef: string, organizationId: string): string | null {
  const prefix = `paystack:${organizationId}:`;
  if (provider !== 'paystack' || !methodRef.startsWith(prefix)) return null;
  const remainder = methodRef.slice(prefix.length);
  if (!remainder || remainder.startsWith('sandbox:')) return null;
  return remainder;
}

function usableStoredMethodRef(method: {
  provider: string;
  providerMethodRef: string;
  providerMethodRefEnc?: string | null;
  organizationId: string;
}): string | null {
  try {
    return usableMethodRef(method.provider, resolvePaymentMethodRef(method), method.organizationId);
  } catch {
    return null; // fail closed when the at-rest envelope cannot be authenticated
  }
}

export async function getAutoTopupSettings(organizationId: string) {
  const [mandate] = await db.select().from(s.creditAutoTopupMandates).where(eq(s.creditAutoTopupMandates.organizationId, organizationId)).limit(1);
  const attempts = await db
    .select()
    .from(s.creditAutoTopupAttempts)
    .where(eq(s.creditAutoTopupAttempts.organizationId, organizationId))
    .orderBy(desc(s.creditAutoTopupAttempts.createdAt))
    .limit(20);
  return { mandate: mandate ?? null, attempts, usableCredits: await getUsableCreditBalance(organizationId) };
}

export interface SaveAutoTopupInput {
  organizationId: string;
  actorUserId: string;
  enabled: boolean;
  packageId?: string;
  paymentMethodId?: string;
  thresholdCredits?: number;
  monthlyMaxCharges?: number;
  monthlyMaxSpendMinor?: number;
  contactEmail?: string;
  consent: boolean;
}

/**
 * Persist the auto top-up mandate. Enabling always requires a fresh explicit
 * consent confirmation and validates the package, reusable stored method and
 * spending limits. Disabling never requires consent and preserves the record.
 */
export async function saveAutoTopupMandate(input: SaveAutoTopupInput): Promise<typeof s.creditAutoTopupMandates.$inferSelect> {
  if (!input.enabled) {
    const [existing] = await db.select().from(s.creditAutoTopupMandates).where(eq(s.creditAutoTopupMandates.organizationId, input.organizationId)).limit(1);
    if (!existing) throw new Error('No auto top-up mandate exists to disable.');
    const [disabled] = await db
      .update(s.creditAutoTopupMandates)
      .set({ enabled: false, updatedAt: new Date() })
      .where(eq(s.creditAutoTopupMandates.organizationId, input.organizationId))
      .returning();
    await appendAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorLabel: 'Workspace admin',
      action: 'billing.auto_topup_disabled',
      resourceType: 'credit_auto_topup_mandate',
      resourceId: input.organizationId,
      summary: 'Auto top-up disabled. No further automatic charges will be initiated. Any unresolved attempt still requires reconciliation.',
    });
    return disabled;
  }
  if (!input.consent) throw new Error('Explicit consent is required to enable automatic top-up.');
  const packageId = (input.packageId || '').trim();
  const paymentMethodId = (input.paymentMethodId || '').trim();
  const contactEmail = (input.contactEmail || '').trim();
  const thresholdCredits = Math.floor(Number(input.thresholdCredits ?? 0));
  const monthlyMaxCharges = Math.floor(Number(input.monthlyMaxCharges ?? 0));
  const monthlyMaxSpendMinor = Math.round(Number(input.monthlyMaxSpendMinor ?? 0));
  if (!packageId || !paymentMethodId || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) throw new Error('A credit package, saved payment method and valid receipt email are required.');
  if (!Number.isFinite(thresholdCredits) || thresholdCredits < 0) throw new Error('Threshold credits must be zero or more.');
  if (!Number.isFinite(monthlyMaxCharges) || monthlyMaxCharges < 1 || monthlyMaxCharges > 20) throw new Error('Monthly maximum charges must be between 1 and 20.');
  const [pkg] = await db.select().from(s.creditPackages).where(eq(s.creditPackages.id, packageId)).limit(1);
  if (!pkg || !pkg.active || Number(pkg.priceMinor) <= 0 || pkg.credits <= 0) throw new Error('The selected credit package is not available for auto top-up.');
  if (!Number.isFinite(monthlyMaxSpendMinor) || monthlyMaxSpendMinor < Number(pkg.priceMinor)) {
    throw new Error(`Monthly maximum spend must cover at least one top-up (${Number(pkg.priceMinor)} minor units).`);
  }
  const [method] = await db
    .select()
    .from(s.paymentMethods)
    .where(and(eq(s.paymentMethods.id, paymentMethodId), eq(s.paymentMethods.organizationId, input.organizationId)))
    .limit(1);
  if (!method || method.status !== 'active' || !usableStoredMethodRef(method)) {
    throw new Error('Auto top-up requires an active reusable card payment method belonging to this organisation.');
  }
  const now = new Date();
  const values = {
    enabled: true,
    packageId: pkg.id,
    paymentMethodId: method.id,
    thresholdCredits,
    monthlyMaxCharges,
    monthlyMaxSpendMinor,
    currency: pkg.currency.toUpperCase(),
    contactEmail,
    consentVersion: AUTO_TOPUP_CONSENT_VERSION,
    consentAt: now,
    consentByUserId: input.actorUserId,
    updatedAt: now,
  };
  const [row] = await db
    .insert(s.creditAutoTopupMandates)
    .values({ organizationId: input.organizationId, ...values })
    .onConflictDoUpdate({ target: s.creditAutoTopupMandates.organizationId, set: values })
    .returning();
  await appendAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorLabel: 'Workspace admin',
    action: 'billing.auto_topup_enabled',
    resourceType: 'credit_auto_topup_mandate',
    resourceId: input.organizationId,
    summary: `Auto top-up enabled for ${pkg.name}: triggers at ${thresholdCredits} usable credits, up to ${monthlyMaxCharges} attempts and ${monthlyMaxSpendMinor} ${pkg.currency.toUpperCase()} minor units per UTC month. Explicit consent recorded (${AUTO_TOPUP_CONSENT_VERSION}).`,
  });
  return row;
}

export interface AutoTopupOutcome {
  status: 'succeeded' | 'failed' | 'unknown' | 'skipped';
  reason?: string;
  attemptId?: string;
  reference?: string;
}

export class AutoTopupResolutionError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AutoTopupResolutionError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Settle a provider-confirmed automatic charge atomically: one purchased credit
 * lot, wallet increment, balanced cash/deferred-revenue journal, and attempt
 * success. Shared by the worker and finance confirmation of an unknown attempt.
 */
async function settleConfirmedTopup(attempt: typeof s.creditAutoTopupAttempts.$inferSelect, packageName: string, allowUnknownResolution = false, providerFeeMinor: number | null = null): Promise<void> {
  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(s.creditAutoTopupAttempts).where(eq(s.creditAutoTopupAttempts.id, attempt.id)).limit(1).for('update');
    if (!locked || !(locked.status === 'pending' || (allowUnknownResolution && locked.status === 'unknown'))) throw new Error('Auto top-up attempt is no longer awaiting settlement.');
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`credits:${attempt.organizationId}`}))`);
    await tx.insert(s.creditWallets).values({ organizationId: attempt.organizationId }).onConflictDoNothing();
    const [wallet] = await tx.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, attempt.organizationId)).limit(1).for('update');
    if (!wallet) throw new Error('Credit wallet not found.');
    const balanceAfter = wallet.purchasedBalance + attempt.credits;
    const expiresAt = attempt.expiresInDays ? new Date(Date.now() + attempt.expiresInDays * 86_400_000) : null;
    const grantId = `ct_${crypto.randomBytes(8).toString('hex')}`;
    await tx.insert(s.creditTransactions).values({
      id: grantId,
      organizationId: attempt.organizationId,
      walletId: attempt.organizationId,
      kind: 'purchase',
      category: 'purchased',
      amount: attempt.credits,
      balanceAfter,
      idempotencyKey: `auto-topup:${attempt.reference}`,
      referenceType: 'auto_topup',
      referenceId: attempt.reference,
      expiresAt,
      reason: `Automatic top-up: ${packageName}`,
    });
    await tx.update(s.creditWallets).set({ purchasedBalance: balanceAfter, updatedAt: new Date() }).where(eq(s.creditWallets.organizationId, attempt.organizationId));
    await createCreditRecognitionScheduleInTransaction(tx, {
      organizationId: attempt.organizationId,
      creditTransactionId: grantId,
      totalCredits: attempt.credits,
      totalDeferredMinor: attempt.amountMinor,
      currency: attempt.currency,
    });
    await postLedgerEvent({
      organizationId: attempt.organizationId,
      referenceType: 'payment',
      referenceId: attempt.reference,
      currency: attempt.currency,
      idempotencyKey: `auto-topup:${attempt.reference}`,
      entries: [
        { account: 'cash', debitMinor: attempt.amountMinor, description: `Automatic credit top-up ${attempt.reference}` },
        { account: 'deferred_revenue', creditMinor: attempt.amountMinor, description: `Auto top-up ${packageName}` },
      ],
    }, tx);
    if (providerFeeMinor !== null && providerFeeMinor > 0) {
      await postProviderFeeJournal({
        organizationId: attempt.organizationId,
        reference: attempt.reference,
        currency: attempt.currency,
        feeMinor: providerFeeMinor,
      }, tx);
    }
    await tx
      .update(s.creditAutoTopupAttempts)
      .set({
        status: 'succeeded',
        providerResponse: 'Provider charge succeeded',
        completedAt: new Date(),
        ...(providerFeeMinor !== null ? { providerFeeMinor } : {}),
      })
      .where(eq(s.creditAutoTopupAttempts.id, attempt.id));
  });
}

/**
 * Finance resolution for an attempt whose provider outcome was unknown. This is
 * the only other path that can grant the credits: it must explicitly confirm a
 * verified provider charge. Confirming failure closes the attempt with no grant.
 */
export async function resolveAutoTopupAttempt(input: {
  attemptId: string;
  action: 'confirm_succeeded' | 'confirm_failed';
  evidenceRef: string;
  note: string;
  actorUserId: string | null;
  actorLabel: string;
  providerFeeMinor?: number | null;
}): Promise<typeof s.creditAutoTopupAttempts.$inferSelect> {
  const evidenceRef = input.evidenceRef.trim();
  const note = input.note.trim();
  if (evidenceRef.length < 3 || note.length < 3) throw new AutoTopupResolutionError(400, 'EVIDENCE_REQUIRED', 'Provider evidence reference and a resolution note are required.');
  const [attempt] = await db.select().from(s.creditAutoTopupAttempts).where(eq(s.creditAutoTopupAttempts.id, input.attemptId)).limit(1);
  if (!attempt) throw new AutoTopupResolutionError(404, 'ATTEMPT_NOT_FOUND', 'Auto top-up attempt not found.');
  if (attempt.status !== 'unknown') throw new AutoTopupResolutionError(409, 'ATTEMPT_NOT_UNKNOWN', 'Only an auto top-up attempt with an unknown provider outcome can be resolved.');
  const resolution = { resolvedByUserId: input.actorUserId, resolvedByLabel: input.actorLabel, resolvedAt: new Date(), evidenceRef, resolutionNote: note };
  if (input.action === 'confirm_failed') {
    const [row] = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(s.creditAutoTopupAttempts).where(eq(s.creditAutoTopupAttempts.id, attempt.id)).limit(1).for('update');
      if (!locked || locked.status !== 'unknown') throw new AutoTopupResolutionError(409, 'ATTEMPT_CHANGED', 'Auto top-up attempt changed concurrently; refresh and reassess.');
      return tx
        .update(s.creditAutoTopupAttempts)
        .set({ ...resolution, status: 'failed', completedAt: new Date(), providerResponse: `${locked.providerResponse} · Finance confirmed the charge failed (${evidenceRef}).` })
        .where(eq(s.creditAutoTopupAttempts.id, attempt.id))
        .returning();
    });
    return row;
  }
  const [pkg] = await db.select({ name: s.creditPackages.name }).from(s.creditPackages).where(eq(s.creditPackages.id, attempt.packageId)).limit(1);
  const providerFeeMinor = normalizeProviderFeeMinor(input.providerFeeMinor, Number(attempt.amountMinor));
  try {
    await settleConfirmedTopup(attempt, pkg?.name || 'Credit package', true, providerFeeMinor);
  } catch (err) {
    throw new AutoTopupResolutionError(409, 'SETTLEMENT_FAILED', err instanceof Error ? err.message : 'Unable to settle the confirmed auto top-up.');
  }
  const [row] = await db
    .update(s.creditAutoTopupAttempts)
    .set({ ...resolution, resolutionNote: `${note} · Provider evidence: ${evidenceRef}` })
    .where(eq(s.creditAutoTopupAttempts.id, attempt.id))
    .returning();
  return row;
}

/**
 * Run one auto top-up decision for an organisation. A charge happens only when
 * the mandate is enabled, usable credits are at/below the threshold, the month's
 * attempt and spend limits allow it, no unresolved attempt exists, the package
 * is still active and a reusable card authorization belongs to the org.
 */
export async function executeAutoTopupForOrganization(
  organizationId: string,
  options: { provider?: PaymentProvider; now?: Date } = {},
): Promise<AutoTopupOutcome> {
  const now = options.now ?? new Date();
  const provider = options.provider ?? getPaymentProvider('paystack');
  if (!provider.chargeStoredMethod) return { status: 'skipped', reason: 'provider_unsupported' };
  const [org] = await db.select({ isDemo: s.organizations.isDemo }).from(s.organizations).where(eq(s.organizations.id, organizationId)).limit(1);
  if (!org || org.isDemo) return { status: 'skipped', reason: 'demo_organization' };
  const [mandate] = await db.select().from(s.creditAutoTopupMandates).where(eq(s.creditAutoTopupMandates.organizationId, organizationId)).limit(1);
  if (!mandate?.enabled) return { status: 'skipped', reason: 'disabled' };
  const usableCredits = await getUsableCreditBalance(organizationId);
  if (usableCredits > mandate.thresholdCredits) return { status: 'skipped', reason: 'threshold_not_reached' };
  const period = periodLabel(now);
  const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  let prepared: { attempt: typeof s.creditAutoTopupAttempts.$inferSelect; package: typeof s.creditPackages.$inferSelect } | { skipped: string };
  try {
    prepared = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`auto-topup:${organizationId}`}))`);
      const [open] = await tx
        .select({ id: s.creditAutoTopupAttempts.id })
        .from(s.creditAutoTopupAttempts)
        .where(and(eq(s.creditAutoTopupAttempts.organizationId, organizationId), sql`${s.creditAutoTopupAttempts.status} IN ('pending', 'unknown')`))
        .limit(1);
      if (open) return { skipped: 'unresolved_attempt_exists' } as const;
      const attemptsThisMonth = await tx
        .select({ id: s.creditAutoTopupAttempts.id, status: s.creditAutoTopupAttempts.status, amountMinor: s.creditAutoTopupAttempts.amountMinor })
        .from(s.creditAutoTopupAttempts)
        .where(and(eq(s.creditAutoTopupAttempts.organizationId, organizationId), gte(s.creditAutoTopupAttempts.createdAt, periodStart)));
      if (attemptsThisMonth.length >= mandate.monthlyMaxCharges) return { skipped: 'monthly_attempt_limit' } as const;
      const spentMinor = attemptsThisMonth.filter((row) => row.status === 'succeeded').reduce((sum, row) => sum + Number(row.amountMinor), 0);
      const [pkg] = await tx.select().from(s.creditPackages).where(eq(s.creditPackages.id, mandate.packageId)).limit(1);
      if (!pkg || !pkg.active || Number(pkg.priceMinor) <= 0 || pkg.credits <= 0) return { skipped: 'package_unavailable' } as const;
      if (spentMinor + Number(pkg.priceMinor) > mandate.monthlyMaxSpendMinor) return { skipped: 'monthly_spend_limit' } as const;
      const [method] = await tx.select().from(s.paymentMethods).where(and(eq(s.paymentMethods.id, mandate.paymentMethodId), eq(s.paymentMethods.organizationId, organizationId))).limit(1);
      if (!method || method.status !== 'active' || !usableStoredMethodRef(method)) return { skipped: 'payment_method_unavailable' } as const;
      const [attempt] = await tx
        .insert(s.creditAutoTopupAttempts)
        .values({
          id: `ctop_${crypto.randomBytes(8).toString('hex')}`,
          organizationId,
          reference: `TSR-TOPUP-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          packageId: pkg.id,
          paymentMethodId: method.id,
          credits: pkg.credits,
          expiresInDays: pkg.expiresInDays ?? null,
          amountMinor: Number(pkg.priceMinor),
          currency: pkg.currency.toUpperCase(),
          status: 'pending',
          periodLabel: period,
        })
        .returning();
      return { attempt, package: pkg } as const;
    });
  } catch (err) {
    return { status: 'skipped', reason: `attempt_not_created:${err instanceof Error ? err.message : 'database error'}` };
  }
  if ('skipped' in prepared) return { status: 'skipped', reason: prepared.skipped };
  const { attempt, package: pkg } = prepared;

  let storedMethodRef = '';
  try {
    const [methodRow] = await db
      .select({
        organizationId: s.paymentMethods.organizationId,
        provider: s.paymentMethods.provider,
        providerMethodRef: s.paymentMethods.providerMethodRef,
        providerMethodRefEnc: s.paymentMethods.providerMethodRefEnc,
      })
      .from(s.paymentMethods)
      .where(eq(s.paymentMethods.id, attempt.paymentMethodId!))
      .limit(1);
    if (!methodRow) throw new Error('Payment method not found.');
    const encryptedRef = resolvePaymentMethodRef(methodRow);
    const usable = usableMethodRef(methodRow.provider, encryptedRef, methodRow.organizationId);
    if (!usable) throw new Error('Payment method is not a reusable Paystack authorization.');
    storedMethodRef = encryptedRef;
  } catch {
    const message = 'Stored payment method reference could not be decrypted; no charge was attempted.';
    await db.update(s.creditAutoTopupAttempts).set({ status: 'failed', providerResponse: message.slice(0, 300), completedAt: new Date() }).where(eq(s.creditAutoTopupAttempts.id, attempt.id));
    await appendAuditEvent({ organizationId, actorUserId: null, actorLabel: 'Auto top-up worker', action: 'billing.auto_topup_failed', resourceType: 'credit_auto_topup_attempt', resourceId: attempt.id, summary: `${message} This attempt counts toward the monthly limit and is not retried automatically.` }).catch(() => undefined);
    return { status: 'failed', reason: message, attemptId: attempt.id, reference: attempt.reference };
  }

  let result: Awaited<ReturnType<NonNullable<PaymentProvider['chargeStoredMethod']>>>;
  try {
    result = await provider.chargeStoredMethod!({
      organizationId,
      methodRef: storedMethodRef,
      email: mandate.contactEmail,
      amountMinor: attempt.amountMinor,
      currency: attempt.currency,
      reference: attempt.reference,
      metadata: { purpose: 'credit_auto_topup', organization_id: organizationId, attempt_id: attempt.id, credits: attempt.credits },
    });
  } catch (err) {
    result = { status: 'unknown', message: `Provider request error: ${err instanceof Error ? err.message.slice(0, 180) : 'unknown'}` };
  }

  if (result.status === 'failed') {
    await db.update(s.creditAutoTopupAttempts).set({ status: 'failed', providerResponse: (result.message || 'Provider declined the charge').slice(0, 300), completedAt: new Date() }).where(eq(s.creditAutoTopupAttempts.id, attempt.id));
    await appendAuditEvent({ organizationId, actorUserId: null, actorLabel: 'Auto top-up worker', action: 'billing.auto_topup_failed', resourceType: 'credit_auto_topup_attempt', resourceId: attempt.id, summary: `Auto top-up failed before credit grant: ${(result.message || 'provider declined').slice(0, 180)}. This attempt counts toward the monthly limit and is not retried automatically.` });
    return { status: 'failed', reason: result.message, attemptId: attempt.id, reference: attempt.reference };
  }
  if (result.status !== 'succeeded') {
    await db.update(s.creditAutoTopupAttempts).set({ status: 'unknown', providerResponse: (result.message || 'Provider outcome unknown').slice(0, 300), completedAt: new Date() }).where(eq(s.creditAutoTopupAttempts.id, attempt.id));
    await appendAuditEvent({ organizationId, actorUserId: null, actorLabel: 'Auto top-up worker', action: 'billing.auto_topup_unknown', resourceType: 'credit_auto_topup_attempt', resourceId: attempt.id, summary: `Auto top-up outcome unknown; no credits granted automatically and no further automatic charge will be attempted until resolved: ${(result.message || 'provider outcome unknown').slice(0, 180)}.` });
    return { status: 'unknown', reason: result.message, attemptId: attempt.id, reference: attempt.reference };
  }

  // The provider has confirmed the charge. Grant the purchased credit lot, post
  // the cash/deferred-revenue journal and mark the attempt succeeded in one DB
  // transaction. If this fails the attempt remains unresolved; no second charge
  // can run automatically.
  try {
    await settleConfirmedTopup(attempt, pkg.name, false, normalizeProviderFeeMinor(result.feeMinor, attempt.amountMinor));
  } catch (err) {
    const message = `Provider charge succeeded but credit settlement failed: ${err instanceof Error ? err.message.slice(0, 180) : 'unknown'}. No further automatic charge will be attempted until resolved.`;
    await db.update(s.creditAutoTopupAttempts).set({ status: 'unknown', providerResponse: message.slice(0, 300), completedAt: new Date() }).where(eq(s.creditAutoTopupAttempts.id, attempt.id)).catch(() => undefined);
    await appendAuditEvent({ organizationId, actorUserId: null, actorLabel: 'Auto top-up worker', action: 'billing.auto_topup_settlement_failed', resourceType: 'credit_auto_topup_attempt', resourceId: attempt.id, summary: message }).catch(() => undefined);
    return { status: 'unknown', reason: message, attemptId: attempt.id, reference: attempt.reference };
  }
  await appendAuditEvent({
    organizationId,
    actorUserId: null,
    actorLabel: 'Auto top-up worker',
    action: 'billing.auto_topup_succeeded',
    resourceType: 'credit_auto_topup_attempt',
    resourceId: attempt.id,
    summary: `Auto top-up charged ${attempt.amountMinor} ${attempt.currency} minor units and added ${attempt.credits} purchased credits (reference ${attempt.reference}).`,
  });
  return { status: 'succeeded', attemptId: attempt.id, reference: attempt.reference };
}

/**
 * Worker sweep. Disabled unless the operator explicitly sets
 * BILLING_AUTO_TOPUP_ENABLED=true; mandates also require explicit customer
 * consent. A failed or unknown attempt blocks further automatic charges while
 * it is unresolved or counts toward the monthly attempt limit.
 */
export async function sweepAutoTopups(options: { provider?: PaymentProvider; now?: Date } = {}): Promise<{ attempted: number }> {
  if (process.env['BILLING_AUTO_TOPUP_ENABLED'] !== 'true') return { attempted: 0 };
  const now = options.now ?? new Date();
  const mandates = await db.select({ organizationId: s.creditAutoTopupMandates.organizationId }).from(s.creditAutoTopupMandates).where(eq(s.creditAutoTopupMandates.enabled, true));
  let attempted = 0;
  for (const mandate of mandates) {
    try {
      const outcome = await executeAutoTopupForOrganization(mandate.organizationId, { provider: options.provider, now });
      if (outcome.status !== 'skipped') attempted += 1;
    } catch (err) {
      console.error(`Auto top-up sweep failed for ${mandate.organizationId}:`, err instanceof Error ? err.message : err);
    }
  }
  return { attempted };
}
