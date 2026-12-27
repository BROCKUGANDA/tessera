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
 * to renewsAt (the sign-up renewal, not the trial window), so no trial anywhere
 * on the platform can run longer than two days.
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

/** Trial window: active while now <= the clamped two-day trial end. */
export function trialActive(sub: SubscriptionRowLike | null | undefined): boolean {
  if (!sub || sub.status !== 'trial') return false;
  const end = trialWindowEndsAt(sub);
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
  const endRaw = toDate(sub.trialEndsAt);
  if (!endRaw) return false;
  const end = trialWindowEndsAt(sub);
  if (end && Date.now() > end.getTime()) return true;
  return false;
}

export function upgradeRequiredMessage(sub: SubscriptionRowLike | null | undefined): string {
  if (trialExpired(sub)) return 'Your 2-day trial has ended - upgrade to keep access';
  return 'Your subscription is no longer active - upgrade to keep access';
}

/** Virtual professional plan during an active trial: entitlement gates resolve
 * at Professional-plan-equivalent limits (1 seat, professional usage/retention
 * caps, no enterprise features) instead of the full platform. */
export function trialEntitlementPlanKey(sub: SubscriptionRowLike | null | undefined): PlanKey {
  return trialActive(sub) ? 'professional' : ((sub?.planKey as PlanKey) || 'professional');
}
