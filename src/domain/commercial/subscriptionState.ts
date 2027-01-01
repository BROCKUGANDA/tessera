import type { PlanKey } from '../billingAndTools.ts';

export type SubscriptionStatus =
  | 'pending'
  | 'incomplete'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'unpaid'
  | 'paused'
  | 'cancelled'
  | 'expired'
  | 'payment_action_required';

export const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  'pending',
  'incomplete',
  'trialing',
  'active',
  'past_due',
  'unpaid',
  'paused',
  'cancelled',
  'expired',
  'payment_action_required',
];

const TRANSITIONS: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  pending: ['incomplete', 'active', 'cancelled'],
  incomplete: ['pending', 'active', 'cancelled', 'expired'],
  trialing: ['active', 'cancelled', 'expired'],
  active: ['past_due', 'paused', 'cancelled', 'expired'],
  past_due: ['active', 'unpaid', 'cancelled', 'paused'],
  unpaid: ['active', 'cancelled', 'expired'],
  paused: ['active', 'cancelled', 'expired'],
  cancelled: ['active', 'expired'],
  expired: ['active'],
  payment_action_required: ['active', 'past_due', 'cancelled'],
};

export function canTransition(from: string, to: string): boolean {
  if (!(from in TRANSITIONS) || !(to in TRANSITIONS)) return false;
  return TRANSITIONS[from as SubscriptionStatus].includes(to as SubscriptionStatus);
}

export function assertTransition(from: string, to: string): void {
  if (!canTransition(from, to)) {
    throw new Error(`Invalid subscription transition: ${from} -> ${to}`);
  }
}

export interface SubscriptionRowLike {
  id?: string;
  organizationId?: string;
  status: string;
  planKey?: string | null;
  renewsAt: Date | string | null;
  cancelAtPeriodEnd?: boolean | null;
  trialStartAt?: Date | string | null;
  trialEndsAt?: Date | string | null;
  updatedAt?: Date | string | null;
  monthlyPriceUsd?: number | null;
}

function toDate(v: Date | string | null | undefined): Date | null {
  if (!v) return null;
  if (v instanceof Date) return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function dunningGraceDays(): number {
  const raw = process.env['BILLING_DUNNING_GRACE_DAYS'];
  const n = raw === undefined || raw === '' ? 7 : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 7;
}

const TRIAL_DAYS = 2;
const TRIAL_MS = TRIAL_DAYS * 86_400_000;

/** Clamp a trial window to exactly two days: trial_ends_at = min(renewsAt, trialStart + 2 days). */
export function clampTrialEndsAt(trialStart: Date | string | null | undefined, renewsAt: Date | string | null | undefined): Date | null {
  const start = toDate(trialStart);
  const renews = toDate(renewsAt);
  if (!start) return null;
  const cap = new Date(start.getTime() + TRIAL_MS);
  if (!renews) return cap;
  return cap.getTime() <= renews.getTime() ? cap : new Date(renews.getTime());
}

/**
 * Effective trial window end, clamped to exactly two days: no trial anywhere on
 * the platform may run longer than min(renewsAt, trialStart + 2 days). A stored
 * trialEndsAt longer than that clamp is cut back; a shorter stored end (early
 * close) is honored; a missing stored end falls back to the clamp itself, never
 * to renewsAt, so no trial can run longer than two days.
 */
export function trialWindowEndsAt(sub: SubscriptionRowLike | null | undefined): Date | null {
  if (!sub) return null;
  const start = toDate(sub.trialStartAt) ?? toDate(sub.updatedAt);
  const renews = toDate(sub.renewsAt);
  const stored = toDate(sub.trialEndsAt);
  const cap = start ? new Date(start.getTime() + TRIAL_MS) : null;
  let end = stored ?? cap;
  if (!end) return null;
  if (cap && end.getTime() > cap.getTime()) end = new Date(cap.getTime());
  if (renews && end.getTime() > renews.getTime()) end = new Date(renews.getTime());
  return end;
}

export function trialActive(sub: SubscriptionRowLike | null | undefined): boolean {
  if (!sub || sub.status !== 'trialing') return false;
  const end = trialWindowEndsAt(sub);
  if (!end) return false;
  return Date.now() <= end.getTime();
}

/**
 * Access for reads and non-mutating work. Writes are separately gated so paused
 * workspaces keep export/read access without accepting new billable operations.
 */
export function subscriptionKeepsAccess(sub: SubscriptionRowLike | null | undefined): boolean {
  if (!sub) return false;
  const now = Date.now();
  const status = String(sub.status || '');
  const renewsAt = toDate(sub.renewsAt);
  if (status === 'active') {
    if (!renewsAt) return true; // Free plan or contract with no expiry.
    return now <= renewsAt.getTime() + dunningGraceDays() * 86_400_000;
  }
  if (status === 'paused') return true;
  if (status === 'past_due') {
    if (!renewsAt) return false;
    return now <= renewsAt.getTime() + dunningGraceDays() * 86_400_000;
  }
  // An expired trial is a Free workspace even before the lifecycle worker
  // persists the downgrade, so the customer never hits a hard lockout.
  if (status === 'trialing') return true;
  if (status === 'cancelled' || status === 'canceled') {
    return Boolean(sub.cancelAtPeriodEnd && renewsAt && now <= renewsAt.getTime());
  }
  return false;
}

export function subscriptionAllowsWrites(sub: SubscriptionRowLike | null | undefined): boolean {
  if (!sub || !subscriptionKeepsAccess(sub)) return false;
  return sub.status !== 'paused';
}

export function trialExpired(sub: SubscriptionRowLike | null | undefined): boolean {
  if (!sub || String(sub.status || '') !== 'trialing') return false;
  return !trialActive(sub);
}

export function upgradeRequiredMessage(sub: SubscriptionRowLike | null | undefined): string {
  if (trialExpired(sub)) return 'Your trial has ended. Your workspace is now on Free limits; choose a paid plan to restore Pro-level features.';
  if (String(sub?.status || '') === 'paused') return 'Your subscription is paused. Resume it to continue making changes.';
  return 'Your subscription needs attention. Update your billing details to restore access.';
}

/** Virtual professional plan during an active trial: entitlement gates resolve
 * at Professional-plan-equivalent limits instead of the full platform. */
export function trialEntitlementPlanKey(sub: SubscriptionRowLike | null | undefined): PlanKey {
  if (trialActive(sub)) return 'professional';
  if (String(sub?.status || '') === 'trialing') return 'free';
  return (sub?.planKey as PlanKey) || 'free';
}
