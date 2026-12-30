import crypto from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { usageMetricLabel, type UsageMetricKey } from '../../../domain/entitlements.ts';
import { resolveEntitlements, resolvedUsageLimit } from './entitlements.ts';

function periodLabelFor(date: Date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export class UsageLimitError extends Error {
  status = 402;
  code: string;
  metricKey: string;

  constructor(code: string, message: string, metricKey: string) {
    super(message);
    this.name = 'UsageLimitError';
    this.code = code;
    this.metricKey = metricKey;
  }
}

export interface ReserveUsageInput {
  organizationId: string;
  featureKey: UsageMetricKey | string;
  quantity: number;
  unit?: string;
  idempotencyKey: string;
  executionId?: string | null;
  billable?: boolean;
}

export interface UsageReservation {
  id: string;
  organizationId: string;
  featureKey: string;
  quantity: number;
  status: string;
  limitValue: number;
  periodLabel: string;
  alreadyRecorded: boolean;
}

export async function reserveUsage(input: ReserveUsageInput): Promise<UsageReservation> {
  const quantity = Math.max(0, Number(input.quantity) || 0);
  const periodLabel = periodLabelFor();
  const ent = await resolveEntitlements(input.organizationId);
  const limitValue = resolvedUsageLimit(ent, input.featureKey);
  const meta = usageMetricLabel(input.featureKey);

  const existing = await db
    .select()
    .from(s.usageEvents)
    .where(eq(s.usageEvents.idempotencyKey, input.idempotencyKey))
    .limit(1);
  if (existing[0]) {
    if (existing[0].organizationId !== input.organizationId || existing[0].featureKey !== input.featureKey) {
      throw new Error('Idempotency key belongs to a different usage event.');
    }
    return {
      id: existing[0].id,
      organizationId: existing[0].organizationId,
      featureKey: existing[0].featureKey,
      quantity: Number(existing[0].quantity),
      status: existing[0].status,
      limitValue,
      periodLabel,
      alreadyRecorded: true,
    };
  }

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`${input.organizationId}:${input.featureKey}:${periodLabel}`}))`);
    const [duplicate] = await tx.select().from(s.usageEvents).where(eq(s.usageEvents.idempotencyKey, input.idempotencyKey)).limit(1);
    if (duplicate) {
      return { event: duplicate, alreadyRecorded: true };
    }
    const [aggregate] = await tx
      .select()
      .from(s.usageRecords)
      .where(
        and(
          eq(s.usageRecords.organizationId, input.organizationId),
          eq(s.usageRecords.metricKey, input.featureKey),
          eq(s.usageRecords.periodLabel, periodLabel),
        ),
      )
      .limit(1);
    const used = aggregate?.quantity ?? 0;
    const finiteLimit = Number.isFinite(limitValue);
    if (finiteLimit && limitValue <= 0) {
      throw new UsageLimitError('PLAN_USAGE_NOT_INCLUDED', `${meta.label} are not included in your current plan. Upgrade to unlock them.`, input.featureKey);
    }
    if (finiteLimit && used + quantity > limitValue) {
      const [meter] = await tx.select().from(s.usageMeters).where(eq(s.usageMeters.featureKey, input.featureKey)).limit(1);
      if (!meter?.allowOverage) {
        throw new UsageLimitError(
          'USAGE_LIMIT_REACHED',
          `Usage limit reached for ${meta.label.toLowerCase()} (${used}/${limitValue} this period). Upgrade your plan or purchase additional capacity.`,
          input.featureKey,
        );
      }
    }
    const allowanceConsumed = finiteLimit ? Math.min(quantity, Math.max(0, limitValue - used)) : quantity;
    const id = `usev_${crypto.randomBytes(8).toString('hex')}`;
    const [event] = await tx
      .insert(s.usageEvents)
      .values({
        id,
        organizationId: input.organizationId,
        subscriptionId: null,
        featureKey: input.featureKey,
        quantity: String(quantity),
        unit: input.unit ?? meta.unit,
        status: 'reserved',
        idempotencyKey: input.idempotencyKey,
        executionId: input.executionId ?? null,
        billable: Boolean(input.billable),
        allowanceConsumed: String(allowanceConsumed),
        creditConsumed: Math.max(0, Math.ceil(quantity - allowanceConsumed)),
        metadata: { periodLabel },
      })
      .returning();
    if (aggregate) {
      await tx
        .update(s.usageRecords)
        .set({ quantity: used + quantity, limitValue: finiteLimit ? limitValue : aggregate.limitValue, recordedAt: new Date() })
        .where(eq(s.usageRecords.id, aggregate.id));
    } else {
      await tx.insert(s.usageRecords).values({
        id: `use_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: input.organizationId,
        metricKey: input.featureKey,
        quantity,
        limitValue: finiteLimit ? limitValue : 0,
        periodLabel,
        isDemo: false,
      });
    }
    return { event, alreadyRecorded: false };
  });

  return {
    id: result.event.id,
    organizationId: result.event.organizationId,
    featureKey: result.event.featureKey,
    quantity: Number(result.event.quantity),
    status: result.event.status,
    limitValue,
    periodLabel,
    alreadyRecorded: result.alreadyRecorded,
  };
}

export async function commitUsage(reservationId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [event] = await tx.select().from(s.usageEvents).where(eq(s.usageEvents.id, reservationId)).limit(1).for('update');
    if (!event) throw new Error('Usage reservation not found.');
    if (event.status === 'committed') return;
    if (event.status !== 'reserved') throw new Error(`Cannot commit a ${event.status} usage event.`);
    await tx.update(s.usageEvents).set({ status: 'committed', committedAt: new Date() }).where(eq(s.usageEvents.id, event.id));
  });
}

export async function releaseUsage(reservationId: string, _reason = 'released'): Promise<void> {
  await db.transaction(async (tx) => {
    const [event] = await tx.select().from(s.usageEvents).where(eq(s.usageEvents.id, reservationId)).limit(1).for('update');
    if (!event) throw new Error('Usage reservation not found.');
    if (event.status === 'released') return;
    if (event.status !== 'reserved') throw new Error(`Cannot release a ${event.status} usage event.`);
    await tx.update(s.usageEvents).set({ status: 'released' }).where(eq(s.usageEvents.id, event.id));
    const periodLabel = typeof event.metadata?.['periodLabel'] === 'string' ? event.metadata['periodLabel'] : periodLabelFor();
    const [aggregate] = await tx
      .select()
      .from(s.usageRecords)
      .where(
        and(
          eq(s.usageRecords.organizationId, event.organizationId),
          eq(s.usageRecords.metricKey, event.featureKey),
          eq(s.usageRecords.periodLabel, periodLabel),
        ),
      )
      .limit(1);
    if (aggregate) {
      const next = Math.max(0, aggregate.quantity - Number(event.quantity));
      await tx.update(s.usageRecords).set({ quantity: next, recordedAt: new Date() }).where(eq(s.usageRecords.id, aggregate.id));
    }
  });
}

export async function recordUsage(input: ReserveUsageInput): Promise<UsageReservation> {
  const reservation = await reserveUsage(input);
  if (!reservation.alreadyRecorded) await commitUsage(reservation.id);
  return { ...reservation, status: 'committed' };
}
