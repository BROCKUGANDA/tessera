import { CURRENCIES, type BillingCycle, type CurrencyCode } from './billingAndTools.ts';

/**
 * Sign-up plan intent is UX-only. Prices and amounts are never accepted from the
 * client: the sign-up flow forwards only a catalog plan key, billing cycle and
 * display currency, and checkout re-quotes everything server-side. This module
 * is shared by the browser and the server so both apply the same allowlist and
 * build the same internal continuation path.
 */

/** Self-serve plans a person can choose at sign-up (Enterprise is contact-sales only). */
export const SIGNUP_SELF_SERVE_PLAN_KEYS = ['free', 'professional', 'team', 'network'] as const;
export type SignupSelfServePlanKey = (typeof SIGNUP_SELF_SERVE_PLAN_KEYS)[number];

/** Self-serve plans that continue to payment after email verification. */
export const SIGNUP_PAID_PLAN_KEYS = ['professional', 'team', 'network'] as const;
export type SignupPaidPlanKey = (typeof SIGNUP_PAID_PLAN_KEYS)[number];

export const SIGNUP_DEFAULT_PLAN: SignupSelfServePlanKey = 'free';
export const SIGNUP_DEFAULT_CYCLE: BillingCycle = 'monthly';
export const SIGNUP_DEFAULT_CURRENCY: CurrencyCode = 'USD';

export interface SignupIntentInput {
  plan?: string | null;
  cycle?: string | null;
  currency?: string | null;
}

export interface SignupIntent {
  plan: SignupSelfServePlanKey;
  cycle: BillingCycle;
  currency: CurrencyCode;
}

export function isSelfServeSignupPlan(plan: unknown): plan is SignupSelfServePlanKey {
  return typeof plan === 'string' && (SIGNUP_SELF_SERVE_PLAN_KEYS as readonly string[]).includes(plan);
}

/** A catalog entry is selectable only when both its key and its price are valid. */
export function isSelectableSignupPlan(
  plan: { key: unknown; monthlyUsd: unknown } | null | undefined,
): boolean {
  return Boolean(
    plan &&
      isSelfServeSignupPlan(plan.key) &&
      typeof plan.monthlyUsd === 'number' &&
      Number.isFinite(plan.monthlyUsd) &&
      plan.monthlyUsd >= 0,
  );
}

/** A catalog currency is selectable only with a supported code and valid conversion factors. */
export function isSelectableSignupCurrency(
  currency: { code: unknown; rateFromUsd: unknown; minorFactor: unknown } | null | undefined,
): boolean {
  return Boolean(
    currency &&
      typeof currency.code === 'string' &&
      Object.prototype.hasOwnProperty.call(CURRENCIES, currency.code) &&
      typeof currency.rateFromUsd === 'number' &&
      Number.isFinite(currency.rateFromUsd) &&
      currency.rateFromUsd > 0 &&
      typeof currency.minorFactor === 'number' &&
      Number.isSafeInteger(currency.minorFactor) &&
      currency.minorFactor > 0,
  );
}

export function isPaidSignupPlan(plan: unknown): plan is SignupPaidPlanKey {
  return typeof plan === 'string' && (SIGNUP_PAID_PLAN_KEYS as readonly string[]).includes(plan);
}

/**
 * Normalises untrusted URL/request pricing hints. Unknown plans fall back to
 * Free, unknown cycles to monthly and unknown currencies to USD; nothing is
 * rejected so a stale marketing link can never block account creation.
 */
export function normalizeSignupIntent(input: SignupIntentInput = {}): SignupIntent {
  const rawPlan = String(input.plan ?? '').trim().toLowerCase();
  const plan: SignupSelfServePlanKey = isSelfServeSignupPlan(rawPlan) ? rawPlan : SIGNUP_DEFAULT_PLAN;

  const rawCycle = String(input.cycle ?? '').trim().toLowerCase();
  const cycle: BillingCycle = rawCycle === 'annual' ? 'annual' : 'monthly';

  const rawCurrency = String(input.currency ?? '').trim().toUpperCase();
  const currency: CurrencyCode = Object.prototype.hasOwnProperty.call(CURRENCIES, rawCurrency)
    ? (rawCurrency as CurrencyCode)
    : SIGNUP_DEFAULT_CURRENCY;

  return { plan, cycle, currency };
}

/**
 * Builds the paid continuation path from validated sign-up intent. Returns null
 * for Free (which must never enter checkout) and for anything outside the
 * self-serve paid allowlist. The path is always same-origin and only carries
 * catalog identifiers; checkout re-quotes from the database.
 */
export function buildSignupCheckoutNext(input: SignupIntentInput = {}): string | null {
  const intent = normalizeSignupIntent(input);
  if (!isPaidSignupPlan(intent.plan)) return null;
  const params = new URLSearchParams({
    plan: intent.plan,
    cycle: intent.cycle,
    currency: intent.currency,
    onboarding: '1',
  });
  return `/org/checkout?${params.toString()}`;
}

/**
 * Accepts only same-origin absolute paths (e.g. "/org/checkout?..." or
 * "/auth/invitation?token=..."). Rejects protocol-relative URLs, backslashes,
 * control characters and anything the URL parser resolves to another origin.
 * Used for the signed verification-link continuation and for the client
 * `next` parameter so neither can become an open redirect.
 */
export function isSafeInternalNext(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  if (raw.length === 0 || raw.length > 1024) return false;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return false;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return false;
  try {
    const resolved = new URL(raw, 'https://tessera.invalid');
    return resolved.origin === 'https://tessera.invalid';
  } catch {
    return false;
  }
}

/** True when a validated `next` path carries the sign-up checkout continuation. */
export function isCheckoutNext(raw: unknown): raw is string {
  return isSafeInternalNext(raw) && (raw === '/org/checkout' || raw.startsWith('/org/checkout?'));
}
