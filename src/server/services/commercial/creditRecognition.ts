import crypto from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import * as s from '../../../db/schema.ts';
import { postLedgerEvent, type LedgerTransaction } from './ledger.ts';

export interface CreateCreditRecognitionScheduleInput {
  organizationId: string;
  creditTransactionId: string;
  totalCredits: number;
  totalDeferredMinor: number;
  currency: string;
}

function recognitionTarget(totalDeferredMinor: number, totalCredits: number, recognizedCredits: number): number {
  if (totalCredits <= 0) return totalDeferredMinor;
  if (recognizedCredits >= totalCredits) return totalDeferredMinor;
  return Math.floor((totalDeferredMinor * recognizedCredits) / totalCredits);
}

async function lockSchedule(tx: LedgerTransaction, organizationId: string, creditTransactionId: string) {
  const [schedule] = await tx
    .select()
    .from(s.creditRecognitionSchedules)
    .where(and(
      eq(s.creditRecognitionSchedules.organizationId, organizationId),
      eq(s.creditRecognitionSchedules.creditTransactionId, creditTransactionId),
    ))
    .limit(1)
    .for('update');
  return schedule ?? null;
}

/**
 * Create the deferred-revenue schedule for one purchased credit lot. Called in
 * the same transaction as the lot grant for automatic top-ups, and immediately
 * after the idempotent grant for credit-package checkout settlement.
 */
export async function createCreditRecognitionScheduleInTransaction(
  tx: LedgerTransaction,
  input: CreateCreditRecognitionScheduleInput,
): Promise<typeof s.creditRecognitionSchedules.$inferSelect | null> {
  const totalCredits = Math.round(input.totalCredits);
  const totalDeferredMinor = Math.round(input.totalDeferredMinor);
  if (!Number.isFinite(totalCredits) || totalCredits <= 0) return null;
  if (!Number.isFinite(totalDeferredMinor) || totalDeferredMinor <= 0) return null;
  const [created] = await tx
    .insert(s.creditRecognitionSchedules)
    .values({
      id: `crevsched_${crypto.randomBytes(8).toString('hex')}`,
      organizationId: input.organizationId,
      creditTransactionId: input.creditTransactionId,
      currency: input.currency.toUpperCase(),
      totalCredits,
      totalDeferredMinor,
      recognizedMinor: 0,
      recognizedCredits: 0,
      status: 'active',
    })
    .onConflictDoNothing({ target: s.creditRecognitionSchedules.creditTransactionId })
    .returning();
  if (created) return created;
  const [existing] = await tx
    .select()
    .from(s.creditRecognitionSchedules)
    .where(eq(s.creditRecognitionSchedules.creditTransactionId, input.creditTransactionId))
    .limit(1);
  return existing ?? null;
}

async function postCreditRecognitionJournal(
  tx: LedgerTransaction,
  input: {
    organizationId: string;
    scheduleId: string;
    currency: string;
    deltaMinor: number;
    idempotencyKey: string;
    reversal: boolean;
    description: string;
  },
): Promise<void> {
  if (!(input.deltaMinor > 0)) return;
  await postLedgerEvent({
    organizationId: input.organizationId,
    referenceType: 'credit_recognition',
    referenceId: input.scheduleId,
    currency: input.currency,
    idempotencyKey: input.idempotencyKey,
    entries: input.reversal
      ? [
          { account: 'credit_revenue', debitMinor: input.deltaMinor, description: input.description },
          { account: 'deferred_revenue', creditMinor: input.deltaMinor, description: `Deferred revenue restored ${input.scheduleId}` },
        ]
      : [
          { account: 'deferred_revenue', debitMinor: input.deltaMinor, description: input.description },
          { account: 'credit_revenue', creditMinor: input.deltaMinor, description: `Credit revenue recognized ${input.scheduleId}` },
        ],
  }, tx);
}

/** Recognize deferred revenue for credits consumed from one purchased lot. */
export async function recognizeCreditConsumptionInTransaction(
  tx: LedgerTransaction,
  input: { organizationId: string; creditTransactionId: string; creditsConsumed: number; debitTransactionId: string },
): Promise<number> {
  const creditsConsumed = Math.max(0, Math.round(input.creditsConsumed));
  if (creditsConsumed <= 0) return 0;
  const schedule = await lockSchedule(tx, input.organizationId, input.creditTransactionId);
  if (!schedule) return 0;
  const totalCredits = Math.max(0, Math.round(Number(schedule.totalCredits)));
  const totalDeferredMinor = Math.max(0, Math.round(Number(schedule.totalDeferredMinor)));
  if (totalCredits <= 0 || totalDeferredMinor <= 0) return 0;
  const recognizedCreditsBefore = Math.max(0, Math.min(totalCredits, Math.round(Number(schedule.recognizedCredits))));
  const recognizedCreditsAfter = Math.min(totalCredits, recognizedCreditsBefore + creditsConsumed);
  const targetMinor = recognitionTarget(totalDeferredMinor, totalCredits, recognizedCreditsAfter);
  const deltaMinor = Math.max(0, targetMinor - Number(schedule.recognizedMinor));
  if (deltaMinor > 0) {
    await postCreditRecognitionJournal(tx, {
      organizationId: input.organizationId,
      scheduleId: schedule.id,
      currency: schedule.currency,
      deltaMinor,
      idempotencyKey: `credit-recognition:${input.debitTransactionId}`,
      reversal: false,
      description: `Credit revenue recognized ${input.debitTransactionId}`,
    });
  }
  const recognizedMinorAfter = Number(schedule.recognizedMinor) + deltaMinor;
  await tx
    .update(s.creditRecognitionSchedules)
    .set({
      recognizedMinor: recognizedMinorAfter,
      recognizedCredits: recognizedCreditsAfter,
      status: recognizedCreditsAfter >= totalCredits || recognizedMinorAfter >= totalDeferredMinor ? 'completed' : 'active',
      updatedAt: new Date(),
    })
    .where(eq(s.creditRecognitionSchedules.id, schedule.id));
  return deltaMinor;
}

/** Recognize all remaining deferred revenue for a credit lot when it expires. */
export async function recognizeCreditExpiryInTransaction(
  tx: LedgerTransaction,
  input: { organizationId: string; creditTransactionId: string; debitTransactionId: string },
): Promise<number> {
  const schedule = await lockSchedule(tx, input.organizationId, input.creditTransactionId);
  if (!schedule) return 0;
  const totalDeferredMinor = Math.max(0, Math.round(Number(schedule.totalDeferredMinor)));
  const deltaMinor = Math.max(0, totalDeferredMinor - Number(schedule.recognizedMinor));
  if (deltaMinor > 0) {
    await postCreditRecognitionJournal(tx, {
      organizationId: input.organizationId,
      scheduleId: schedule.id,
      currency: schedule.currency,
      deltaMinor,
      idempotencyKey: `credit-recognition-expiry:${input.debitTransactionId}`,
      reversal: false,
      description: `Expired credit revenue recognized ${input.debitTransactionId}`,
    });
  }
  await tx
    .update(s.creditRecognitionSchedules)
    .set({
      recognizedMinor: totalDeferredMinor,
      recognizedCredits: Math.max(0, Math.round(Number(schedule.totalCredits))),
      status: 'completed',
      updatedAt: new Date(),
    })
    .where(eq(s.creditRecognitionSchedules.id, schedule.id));
  return deltaMinor;
}

/**
 * Reverse the exact revenue recognized for one consumption debit when that
 * usage is released. The reversed deferred amount is transferred to a new
 * schedule for the refund credit lot, so consuming or expiring those returned
 * credits recognizes it again exactly once.
 */
export async function reverseCreditRecognitionForRefundInTransaction(
  tx: LedgerTransaction,
  input: {
    organizationId: string;
    originalCreditTransactionId: string;
    refundCreditTransactionId: string;
    creditsRefunded: number;
    debitTransactionId: string;
  },
): Promise<number> {
  const creditsRefunded = Math.max(0, Math.round(input.creditsRefunded));
  if (creditsRefunded <= 0) return 0;
  const schedule = await lockSchedule(tx, input.organizationId, input.originalCreditTransactionId);
  if (!schedule) return 0;
  const allocationPrefix = `credit-recognition:${input.debitTransactionId}:`;
  const allocations = await tx
    .select({ creditMinor: s.financialLedgerEntries.creditMinor })
    .from(s.financialLedgerEntries)
    .where(and(
      eq(s.financialLedgerEntries.organizationId, input.organizationId),
      eq(s.financialLedgerEntries.referenceType, 'credit_recognition'),
      sql`left(${s.financialLedgerEntries.idempotencyKey}, ${allocationPrefix.length}) = ${allocationPrefix}`,
      eq(s.financialLedgerEntries.account, 'credit_revenue'),
    ));
  const allocatedMinor = allocations.reduce((sum, row) => sum + Math.max(0, Number(row.creditMinor || 0)), 0);
  const deltaMinor = Math.min(allocatedMinor, Math.max(0, Number(schedule.recognizedMinor)));
  if (deltaMinor <= 0) return 0;

  await postCreditRecognitionJournal(tx, {
    organizationId: input.organizationId,
    scheduleId: schedule.id,
    currency: schedule.currency,
    deltaMinor,
    idempotencyKey: `credit-recognition-reversal:${input.debitTransactionId}`,
    reversal: true,
    description: `Credit revenue reversed ${input.debitTransactionId}`,
  });

  const transferCredits = Math.min(creditsRefunded, Math.max(0, Math.round(Number(schedule.totalCredits))));
  const totalCreditsAfter = Math.max(0, Math.round(Number(schedule.totalCredits)) - transferCredits);
  const totalDeferredAfter = Math.max(0, Math.round(Number(schedule.totalDeferredMinor)) - deltaMinor);
  const recognizedCreditsAfter = Math.max(0, Math.round(Number(schedule.recognizedCredits)) - transferCredits);
  const recognizedMinorAfter = Math.max(0, Number(schedule.recognizedMinor) - deltaMinor);
  await tx
    .update(s.creditRecognitionSchedules)
    .set({
      totalCredits: totalCreditsAfter,
      totalDeferredMinor: totalDeferredAfter,
      recognizedCredits: recognizedCreditsAfter,
      recognizedMinor: recognizedMinorAfter,
      status: totalCreditsAfter === 0 || recognizedCreditsAfter >= totalCreditsAfter || recognizedMinorAfter >= totalDeferredAfter ? 'completed' : 'active',
      updatedAt: new Date(),
    })
    .where(eq(s.creditRecognitionSchedules.id, schedule.id));

  if (transferCredits > 0) {
    await createCreditRecognitionScheduleInTransaction(tx, {
      organizationId: input.organizationId,
      creditTransactionId: input.refundCreditTransactionId,
      totalCredits: transferCredits,
      totalDeferredMinor: deltaMinor,
      currency: schedule.currency,
    });
  }
  return deltaMinor;
}
