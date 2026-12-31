import crypto from 'node:crypto';
import { and, eq, lte } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { postLedgerEvent } from './ledger.ts';

type ScheduleTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface CreateRevenueScheduleInput {
  organizationId: string;
  invoiceId: string;
  subscriptionId: string;
  currency: string;
  totalDeferredMinor: number;
  periodStart: Date;
  periodEnd: Date;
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
