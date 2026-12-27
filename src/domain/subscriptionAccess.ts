import type { PlanKey } from './billingAndTools';

export interface SubscriptionRowLike {
  id?: string;
  organizationId?: string;
  status: string;
  planKey?: string | null;
  renewsAt: Date | string | null;
  cancelAtPeriodEnd?: boolean | null;
  trialStartAt?: Date | string | null;
  trialEndsAt?: Date | string | null;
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

/** Trial window: active while now <= trialEndsAt (legacy rows fall back to renewsAt). */
export function trialActive(sub: SubscriptionRowLike | null | undefined): boolean {
  if (!sub || sub.status !== 'trial') return false;
  const end = toDate(sub.trialEndsAt) ?? toDate(sub.renewsAt);
  if (!end) return false;
  return Date.now() <= end.getTime();
}

/**
 * Does this subscription keep platform access right now?
 * True for: a paid active subscription, a past_due renewal inside its retry
 * window, a non-renewing paid period (cancelAtPeriodEnd paid through renewsAt),
 * or an active trial inside its trial window. Everything else - expired trial,
 * cancelled, past_due beyond grace - loses access with no free fallback.
 */
export function subscriptionKeepsAccess(sub: SubscriptionRowLike | null | undefined): boolean {
  if (!sub) return false;
  const now = Date.now();
  const status = String(sub.status || '');
  const renewsAt = toDate(sub.renewsAt);
  if (status === 'active') return true;
  if (status === 'past_due') {
    if (!renewsAt) return false;
    const windowEnd = renewsAt.getTime() + dunningGraceDays() * 86_400_000;
    return now <= windowEnd;
  }
  if (status === 'trial') return trialActive(sub);
  if (status === 'cancelled' || status === 'canceled') {
    if (sub.cancelAtPeriodEnd && renewsAt && now <= renewsAt.getTime()) return true;
    return false;
  }
  return false;
}

/** Trial-expired tenant: access lost because the trial window closed without a paid plan. */
export function trialExpired(sub: SubscriptionRowLike | null | undefined): boolean {
  if (!sub) return false;
  if (subscriptionKeepsAccess(sub)) return false;
  if (String(sub.status || '') === 'trial') return true;
  const end = toDate(sub.trialEndsAt);
  if (end && Date.now() > end.getTime()) return true;
  return false;
}

export function upgradeRequiredMessage(sub: SubscriptionRowLike | null | undefined): string {
  if (trialExpired(sub)) return 'Your 2-day trial has ended - upgrade to keep access';
  return 'Your subscription is no longer active - upgrade to keep access';
}

/** Virtual enterprise plan during an active trial: every feature gate and seat
 * numeric gate resolves lenient (enterprise ranks highest, seats 250 + 750 extra). */
export function trialEntitlementPlanKey(sub: SubscriptionRowLike | null | undefined): PlanKey {
  return trialActive(sub) ? 'enterprise' : ((sub?.planKey as PlanKey) || 'professional');
}
