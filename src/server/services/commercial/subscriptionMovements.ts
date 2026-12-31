import crypto from 'node:crypto';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';

export type SubscriptionMovementType = 'new' | 'expansion' | 'contraction' | 'churn' | 'reactivation' | 'paused';

/** Statuses whose subscription is treated as paying recurring MRR. */
export function effectiveMrrUsdMinor(subscription: { status: string; monthlyPriceUsd: number | null } | null | undefined): number {
  if (!subscription) return 0;
  if (subscription.status !== 'active' && subscription.status !== 'past_due') return 0;
  return Math.max(0, Math.round(Number(subscription.monthlyPriceUsd || 0) * 100));
}

/**
 * Classify an observed MRR change. Renewals/recoveries with no MRR change return
 * null so only real movements enter the ledger. Trial conversion with first
 * revenue counts as new MRR; a paid subscription returning from cancelled,
 * expired, unpaid or paused counts as reactivation.
 */
export function classifySubscriptionMovement(input: {
  previousStatus: string;
  previousMrrUsdMinor: number;
  newStatus: string;
  newMrrUsdMinor: number;
}): SubscriptionMovementType | null {
  const before = Math.max(0, Math.round(input.previousMrrUsdMinor));
  const after = Math.max(0, Math.round(input.newMrrUsdMinor));
  if (before === after) return null;
  if (before === 0 && after > 0) {
    return ['cancelled', 'expired', 'unpaid', 'paused'].includes(input.previousStatus) ? 'reactivation' : 'new';
  }
  if (before > 0 && after > before) return 'expansion';
  if (before > 0 && after > 0 && after < before) return 'contraction';
  if (before > 0 && after === 0) return input.newStatus === 'paused' ? 'paused' : 'churn';
  return null;
}

export interface RecordSubscriptionMovementInput {
  previous: { id?: string; organizationId?: string; status: string; planKey: string; monthlyPriceUsd: number | null; isDemo?: boolean } | null;
  next: { id: string; organizationId: string; status: string; planKey: string; monthlyPriceUsd: number | null; isDemo?: boolean };
  sourceReference?: string;
  occurredAt?: Date;
}

/**
 * Record a movement inside the caller's subscription-mutating transaction so the
 * movement exists only if the state change commits. Returns the inserted type or
 * null when the effective MRR did not change.
 */
export async function recordSubscriptionMovement(
  d: typeof db,
  input: RecordSubscriptionMovementInput,
): Promise<SubscriptionMovementType | null> {
  const previousStatus = input.previous?.status ?? 'none';
  const previousMrrUsdMinor = effectiveMrrUsdMinor(input.previous ?? null);
  const newMrrUsdMinor = effectiveMrrUsdMinor(input.next);
  const movementType = classifySubscriptionMovement({
    previousStatus,
    previousMrrUsdMinor,
    newStatus: input.next.status,
    newMrrUsdMinor,
  });
  if (!movementType) return null;
  await d.insert(s.subscriptionMovements).values({
    id: `submov_${crypto.randomBytes(8).toString('hex')}`,
    organizationId: input.next.organizationId,
    subscriptionId: input.next.id,
    previousStatus,
    newStatus: input.next.status,
    previousPlanKey: input.previous?.planKey ?? '',
    newPlanKey: input.next.planKey,
    previousMrrUsdMinor,
    newMrrUsdMinor,
    movementType,
    sourceReference: (input.sourceReference ?? '').slice(0, 400),
    isDemo: Boolean(input.next.isDemo ?? input.previous?.isDemo ?? false),
    occurredAt: input.occurredAt ?? new Date(),
  });
  return movementType;
}
