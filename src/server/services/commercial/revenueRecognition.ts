import crypto from 'node:crypto';
import { and, eq, lte } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { postLedgerEvent } from './ledger.ts';

type ScheduleTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface CreateRevenueScheduleInput {
  organizationId: string;
  invoiceId: string;
  subscriptionId: string | null;
  currency: string;
  totalDeferredMinor: number;
  periodStart: Date;
  periodEnd: Date;
}

export interface ManualInvoicePeriodSource {
  servicePeriodStart?: Date | string | null;
  servicePeriodEnd?: Date | string | null;
  periodLabel?: string | null;
  billingCycle?: string | null;
}

function addUtcMonths(date: Date, months: number): Date {
  return new Date(Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth() + months,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  ));
}

/**
 * Resolve the service period for a manual (non-subscription) invoice.
 * Preference order: explicit service-period columns (set by createInvoice),
 * then the "YYYY-MM-DD to YYYY-MM-DD" period label createInvoice writes for
 * legacy drafts, then the billing cycle from the issue date (monthly = one
 * calendar month, otherwise twelve). The result is always a positive span.
 */
export function resolveManualInvoiceServicePeriod(
  source: ManualInvoicePeriodSource,
  issuedAt: Date,
): { periodStart: Date; periodEnd: Date } {
  const explicitStart = source.servicePeriodStart ? new Date(source.servicePeriodStart) : null;
  const explicitEnd = source.servicePeriodEnd ? new Date(source.servicePeriodEnd) : null;
  if (explicitStart && explicitEnd && Number.isFinite(explicitStart.getTime()) && Number.isFinite(explicitEnd.getTime()) && explicitEnd.getTime() > explicitStart.getTime()) {
    return { periodStart: explicitStart, periodEnd: explicitEnd };
  }
  const labelMatch = source.periodLabel?.match(/(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})/);
  if (labelMatch) {
    const labelStart = new Date(`${labelMatch[1]}T00:00:00.000Z`);
    const labelEnd = new Date(`${labelMatch[2]}T00:00:00.000Z`);
    if (Number.isFinite(labelStart.getTime()) && Number.isFinite(labelEnd.getTime()) && labelEnd.getTime() > labelStart.getTime()) {
      return { periodStart: labelStart, periodEnd: labelEnd };
    }
  }
  const months = (source.billingCycle || '').trim().toLowerCase() === 'monthly' ? 1 : 12;
  return { periodStart: issuedAt, periodEnd: addUtcMonths(issuedAt, months) };
}

/**
 * Create the straight-line recognition schedule inside the same transaction as
 * the paid subscription invoice and deferred-revenue journal. One schedule per
 * invoice; a zero/negative deferral or non-positive service period is skipped.
 */
export async function createRevenueRecognitionScheduleInTransaction(
  tx: ScheduleTx,
  input: CreateRevenueScheduleInput,
): Promise<typeof s.revenueRecognitionSchedules.$inferSelect | null> {
  const total = Math.round(input.totalDeferredMinor);
  if (!Number.isFinite(total) || total <= 0) return null;
  if (!(input.periodEnd.getTime() > input.periodStart.getTime())) return null;
  const [schedule] = await tx
    .insert(s.revenueRecognitionSchedules)
    .values({
      id: `revsched_${crypto.randomBytes(8).toString('hex')}`,
      organizationId: input.organizationId,
      invoiceId: input.invoiceId,
      subscriptionId: input.subscriptionId,
      currency: input.currency.toUpperCase(),
      totalDeferredMinor: total,
      recognizedMinor: 0,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      status: 'active',
    })
    .onConflictDoNothing({ target: s.revenueRecognitionSchedules.invoiceId })
    .returning();
  return schedule ?? null;
}

export interface CreditNoteRecognitionSettlement {
  taxReversedMinor: number;
  /** Refund amount allocated against unearned service revenue. */
  deferredReversedMinor: number;
  /** Refund amount allocated against already-recognized service revenue. */
  earnedRevenueReversedMinor: number;
  /** Service amount beyond the schedule pool, posted to the refunds contra account. */
  residualRevenueReversedMinor: number;
  /** Total allocated against earned/residual revenue for credit-note reporting. */
  revenueReversedMinor: number;
  scheduleId: string | null;
}

export type CreditNoteAllocationPolicy = 'standard' | 'goodwill';

/**
 * Allocate a credit-note refund against tax payable and, when a recognition
 * schedule exists, unearned deferred revenue before already-earned revenue.
 *
 * Tax is allocated cumulatively and proportionally to the invoice's paid
 * amount, so partial notes sum to the invoice tax total at full credit and no
 * note can clear more tax than remains. The schedule's total deferred and
 * recognized amounts are reduced by the service refund so the lifecycle worker
 * can never recognize refunded unearned service later.
 */
export async function settleCreditNoteRecognitionInTransaction(
  tx: ScheduleTx,
  input: {
    invoice: {
      id: string;
      organizationId: string;
      amountMinor: number;
      amountPaidMinor: number;
      taxMinor: number;
      currency: string;
    };
    amountMinor: number;
    cumulativeCreditedBeforeMinor: number;
    occurredAt?: Date;
    /**
     * 'standard' (default): cash refunds/disputes — service settles unearned
     * deferred first, then earned revenue, and the schedule is reduced.
     * 'goodwill': ex-gratia credits where service continues unchanged — the
     * service portion posts to the refunds contra account and the schedule
     * is left untouched, so future straight-line recognition is unaffected.
     * Tax allocation is identical under both policies.
     */
    allocationPolicy?: CreditNoteAllocationPolicy;
  },
): Promise<CreditNoteRecognitionSettlement> {
  const amount = Math.max(0, Math.round(input.amountMinor));
  const grossBasis = Math.max(0, Math.round(Number(input.invoice.amountPaidMinor || input.invoice.amountMinor || 0)));
  const taxTotal = Math.max(0, Math.round(Number(input.invoice.taxMinor || 0)));
  const before = Math.max(0, Math.round(Number(input.cumulativeCreditedBeforeMinor || 0)));
  const after = before + amount;
  const taxTarget = (value: number) => {
    if (value <= 0 || taxTotal <= 0) return 0;
    if (grossBasis <= 0 || value >= grossBasis) return taxTotal;
    return Math.floor((taxTotal * value) / grossBasis);
  };
  const taxReversedMinor = Math.max(0, Math.min(amount, taxTotal, taxTarget(after) - taxTarget(before)));
  const serviceAmount = Math.max(0, amount - taxReversedMinor);

  const [schedule] = await tx
    .select()
    .from(s.revenueRecognitionSchedules)
    .where(and(eq(s.revenueRecognitionSchedules.invoiceId, input.invoice.id), eq(s.revenueRecognitionSchedules.organizationId, input.invoice.organizationId)))
    .limit(1)
    .for('update');

  if (!schedule || schedule.currency.toUpperCase() !== input.invoice.currency.toUpperCase()) {
    return {
      taxReversedMinor,
      deferredReversedMinor: 0,
      earnedRevenueReversedMinor: 0,
      residualRevenueReversedMinor: serviceAmount,
      revenueReversedMinor: serviceAmount,
      scheduleId: null,
    };
  }

  if (input.allocationPolicy === 'goodwill') {
    return {
      taxReversedMinor,
      deferredReversedMinor: 0,
      earnedRevenueReversedMinor: 0,
      residualRevenueReversedMinor: serviceAmount,
      revenueReversedMinor: serviceAmount,
      scheduleId: schedule.id,
    };
  }

  const totalBefore = Math.max(0, Math.round(Number(schedule.totalDeferredMinor)));
  const recognizedBefore = Math.max(0, Math.min(totalBefore, Math.round(Number(schedule.recognizedMinor))));
  const unearnedBefore = Math.max(0, totalBefore - recognizedBefore);
  const deferredReversedMinor = Math.min(serviceAmount, unearnedBefore);
  const earnedCandidate = serviceAmount - deferredReversedMinor;
  const earnedRevenueReversedMinor = Math.min(earnedCandidate, recognizedBefore);
  const residualRevenueReversedMinor = Math.max(0, earnedCandidate - earnedRevenueReversedMinor);
  const totalAfter = Math.max(0, totalBefore - deferredReversedMinor - earnedRevenueReversedMinor);
  const recognizedAfter = Math.max(0, recognizedBefore - earnedRevenueReversedMinor);
  const nextStatus = totalAfter <= recognizedAfter
    ? 'completed'
    : schedule.status === 'cancelled' ? 'cancelled' : 'active';
  await tx
    .update(s.revenueRecognitionSchedules)
    .set({
      totalDeferredMinor: totalAfter,
      recognizedMinor: recognizedAfter,
      status: nextStatus,
      updatedAt: input.occurredAt ?? new Date(),
    })
    .where(eq(s.revenueRecognitionSchedules.id, schedule.id));

  return {
    taxReversedMinor,
    deferredReversedMinor,
    earnedRevenueReversedMinor,
    residualRevenueReversedMinor,
    revenueReversedMinor: earnedRevenueReversedMinor + residualRevenueReversedMinor,
    scheduleId: schedule.id,
  };
}

/**
 * Release earned subscription revenue straight-line up to `now`. Each schedule
 * is locked, the cumulative earned target is calculated from elapsed service
 * time, and only the positive delta is posted with a cumulative idempotency key.
 * Calling repeatedly (or concurrently) cannot recognize more than the schedule
 * total or post the same cumulative target twice.
 */
export async function processDueRevenueRecognition(now: Date = new Date()): Promise<number> {
  const candidates = await db
    .select({ id: s.revenueRecognitionSchedules.id })
    .from(s.revenueRecognitionSchedules)
    .where(and(eq(s.revenueRecognitionSchedules.status, 'active'), lte(s.revenueRecognitionSchedules.periodStart, now)))
    .limit(1000);
  let recognizedNow = 0;
  for (const candidate of candidates) {
    const due = await db.transaction(async (tx) => {
      const [schedule] = await tx
        .select()
        .from(s.revenueRecognitionSchedules)
        .where(eq(s.revenueRecognitionSchedules.id, candidate.id))
        .limit(1)
        .for('update');
      if (!schedule || schedule.status !== 'active') return 0;
      const start = schedule.periodStart.getTime();
      const end = schedule.periodEnd.getTime();
      const total = Number(schedule.totalDeferredMinor);
      const already = Number(schedule.recognizedMinor);
      const duration = Math.max(1, end - start);
      const elapsed = Math.min(duration, Math.max(0, now.getTime() - start));
      const target = elapsed >= duration ? total : Math.min(total, Math.floor((total * elapsed) / duration));
      if (target <= already) return 0;
      const delta = target - already;
      await postLedgerEvent({
        organizationId: schedule.organizationId,
        referenceType: 'revenue_recognition',
        referenceId: schedule.id,
        currency: schedule.currency,
        idempotencyKey: `revenue-recognition:${schedule.id}:${target}`,
        entries: [
          { account: 'deferred_revenue', debitMinor: delta, description: `Revenue recognized through ${now.toISOString()}` },
          { account: 'subscription_revenue', creditMinor: delta, description: `Straight-line service revenue ${schedule.invoiceId}` },
        ],
      }, tx);
      await tx
        .update(s.revenueRecognitionSchedules)
        .set({ recognizedMinor: target, status: target >= total ? 'completed' : 'active', updatedAt: now })
        .where(and(eq(s.revenueRecognitionSchedules.id, schedule.id), lte(s.revenueRecognitionSchedules.recognizedMinor, already)));
      return delta;
    });
    recognizedNow += due;
  }
  return recognizedNow;
}

/**
 * Stop recognizing a schedule after a full-recovery revocation. The remaining
 * deferred balance is not automatically cleared by this helper; finance
 * adjustments/credit notes must resolve it.
 */
export async function cancelRevenueSchedulesForOrganization(tx: ScheduleTx, organizationId: string, now: Date = new Date()): Promise<number> {
  const rows = await tx
    .select({ id: s.revenueRecognitionSchedules.id })
    .from(s.revenueRecognitionSchedules)
    .where(and(eq(s.revenueRecognitionSchedules.organizationId, organizationId), eq(s.revenueRecognitionSchedules.status, 'active')))
    .for('update');
  if (rows.length === 0) return 0;
  await tx
    .update(s.revenueRecognitionSchedules)
    .set({ status: 'cancelled', updatedAt: now })
    .where(and(eq(s.revenueRecognitionSchedules.organizationId, organizationId), eq(s.revenueRecognitionSchedules.status, 'active')));
  return rows.length;
}
