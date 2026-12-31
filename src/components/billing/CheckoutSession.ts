import type {
  BillingCycle,
  CurrencyCode,
  PaystackChannel,
  PlanKey,
} from '../../domain/billingAndTools';

/**
 * Browser-side helpers for the hosted Paystack handoff.
 *
 * Security boundary: the client never treats a return URL as proof of payment.
 * It only validates where a redirect may go, remembers the pending session so a
 * returning buyer keeps a visible fallback link, and rewrites internal payment
 * infrastructure errors into customer-safe copy.
 */

export const PAYSTACK_COMPLIANCE_URL = 'https://paystack.com/compliance';

/** Short, visible handoff before the same-tab navigation to Paystack. */
export const PAYSTACK_HANDOFF_DELAY_MS = 900;

const LIVE_SESSION_KEY = 'tessera.checkout.liveSession.v1';
const ONBOARDING_REFERENCE_KEY = 'tessera.checkout.onboardingRef.v1';

const PLAN_KEYS: readonly PlanKey[] = ['free', 'professional', 'team', 'network', 'enterprise'];
const BILLING_CYCLES: readonly BillingCycle[] = ['monthly', 'annual'];
const CURRENCY_CODES: readonly CurrencyCode[] = ['USD', 'NGN', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR'];
const PAYSTACK_CHANNELS: readonly PaystackChannel[] = ['card', 'bank_transfer', 'ussd', 'mobile_money', 'bank'];

export interface CheckoutConfigSnapshot {
  planKey: PlanKey;
  billingCycle: BillingCycle;
  currency: CurrencyCode;
  extraSeats: number;
  addonKeys: string[];
  appliedPromo: string | null;
  channel: PaystackChannel;
}

export interface SavedLiveSession {
  reference: string;
  authorizationUrl: string;
  configKey: string;
  config: CheckoutConfigSnapshot;
  onboarding: boolean;
}

/**
 * Only allow same-tab navigation to an HTTPS URL whose hostname belongs to
 * Paystack. Rejects credentials in the URL, non-default ports, lookalike
 * suffix hosts (`paystack.com.evil.example`) and lookalike prefixes
 * (`evilpaystack.com`). `checkout.paystack.com` and `paystack.com` are valid.
 */
export function safePaystackCheckoutUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const candidate = raw.trim();
  if (!candidate) return null;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (hostname !== 'paystack.com' && !hostname.endsWith('.paystack.com')) return null;

  return url.toString();
}

export function buildConfigKey(
  config: Pick<
    CheckoutConfigSnapshot,
    'planKey' | 'billingCycle' | 'currency' | 'extraSeats' | 'addonKeys' | 'appliedPromo' | 'channel'
  >,
): string {
  return [
    config.planKey,
    config.billingCycle,
    config.currency,
    config.extraSeats,
    [...config.addonKeys].sort().join('+'),
    config.appliedPromo ?? '',
    config.channel,
  ].join('|');
}

export function isPlanKey(value: unknown): value is PlanKey {
  return typeof value === 'string' && (PLAN_KEYS as readonly string[]).includes(value);
}

export function isBillingCycle(value: unknown): value is BillingCycle {
  return typeof value === 'string' && (BILLING_CYCLES as readonly string[]).includes(value);
}

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && (CURRENCY_CODES as readonly string[]).includes(value);
}

export function isPaystackChannel(value: unknown): value is PaystackChannel {
  return typeof value === 'string' && (PAYSTACK_CHANNELS as readonly string[]).includes(value);
}

function normalizeSavedConfig(raw: unknown): CheckoutConfigSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!isPlanKey(record.planKey) || !isBillingCycle(record.billingCycle) || !isCurrencyCode(record.currency)) {
    return null;
  }
  if (!isPaystackChannel(record.channel)) return null;

  const extraSeats =
    typeof record.extraSeats === 'number' && Number.isFinite(record.extraSeats)
      ? Math.max(0, Math.min(750, Math.floor(record.extraSeats)))
      : 0;
  const addonKeys = Array.isArray(record.addonKeys)
    ? record.addonKeys.filter((key): key is string => typeof key === 'string')
    : [];
  const appliedPromo =
    typeof record.appliedPromo === 'string' && record.appliedPromo.trim()
      ? record.appliedPromo.trim().toUpperCase()
      : null;

  return {
    planKey: record.planKey,
    billingCycle: record.billingCycle,
    currency: record.currency,
    extraSeats,
    addonKeys,
    appliedPromo,
    channel: record.channel,
  };
}

function sessionStore(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Restore a pending live session only when it matches the reference in the URL. */
export function readSavedLiveSession(reference: string): SavedLiveSession | null {
  const ref = reference.trim();
  if (!ref) return null;
  const store = sessionStore();
  if (!store) return null;
  try {
    const raw = store.getItem(LIVE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || parsed.reference !== ref) return null;
    const authorizationUrl = safePaystackCheckoutUrl(parsed.authorizationUrl);
    const config = normalizeSavedConfig(parsed.config);
    if (!authorizationUrl || !config) return null;
    return {
      reference: ref,
      authorizationUrl,
      configKey: buildConfigKey(config),
      config,
      onboarding: parsed.onboarding === true,
    };
  } catch {
    return null;
  }
}

/**
 * Persist the pending live session for the same tab so the fallback Paystack
 * link survives the hosted-page round trip. Never persist it for a different
 * reference; a stale session must not be shown for a fresh checkout.
 */
export function saveLiveSession(session: SavedLiveSession): void {
  const store = sessionStore();
  if (!store) return;
  const authorizationUrl = safePaystackCheckoutUrl(session.authorizationUrl);
  if (!authorizationUrl) return;
  try {
    const configKey = buildConfigKey(session.config);
    store.setItem(
      LIVE_SESSION_KEY,
      JSON.stringify({
        reference: session.reference,
        authorizationUrl,
        configKey,
        config: session.config,
        onboarding: session.onboarding === true,
      }),
    );
    if (session.onboarding) store.setItem(ONBOARDING_REFERENCE_KEY, session.reference);
    else store.removeItem(ONBOARDING_REFERENCE_KEY);
  } catch {
    // Storage can be unavailable (private mode / quota); the fallback link
    // still works for the current page, and verification works from the URL.
  }
}

export function clearSavedLiveSession(): void {
  const store = sessionStore();
  if (!store) return;
  try {
    store.removeItem(LIVE_SESSION_KEY);
  } catch {
    // ignore
  }
}

/** Kept after success so a receipt reload can still continue onboarding. */
export function readOnboardingReference(): string | null {
  const store = sessionStore();
  if (!store) return null;
  try {
    return store.getItem(ONBOARDING_REFERENCE_KEY);
  } catch {
    return null;
  }
}

export function rememberOnboardingReference(reference: string, onboarding: boolean): void {
  const store = sessionStore();
  if (!store) return;
  try {
    if (onboarding && reference) store.setItem(ONBOARDING_REFERENCE_KEY, reference);
    else store.removeItem(ONBOARDING_REFERENCE_KEY);
  } catch {
    // ignore
  }
}

/** Generic customer-facing copy for an unavailable live payment path. */
export function paymentUnavailableMessage(supportEmail: string): string {
  return `Secure payments are temporarily unavailable. No charge was made. Contact support at ${supportEmail} and we'll help you complete your subscription.`;
}

const INTERNAL_PAYMENT_DETAIL =
  /secret|webhook|environment|not configured|configuration|requiredenvvars|paystack_live_refused|production/i;

/**
 * Replace internal payment-infrastructure errors (missing secret keys, env
 * config, tax admin config, live-mode guards) with calm customer copy. Normal
 * business errors (promo, already-active subscription, plan limits) pass
 * through unchanged.
 */
export function customerFacingPaymentError(
  error: unknown,
  supportEmail: string,
  context: 'initialize' | 'verify',
): string {
  const raw = error instanceof Error ? error.message.trim() : '';
  if (INTERNAL_PAYMENT_DETAIL.test(raw)) {
    if (context === 'verify') {
      return `We couldn't verify your payment right now. If you were charged, do not pay again - contact support at ${supportEmail} with your payment reference.`;
    }
    return paymentUnavailableMessage(supportEmail);
  }
  if (raw) return raw;
  if (context === 'verify') {
    return `Unable to verify payment. If you were charged, do not pay again - contact support at ${supportEmail} with your payment reference.`;
  }
  return paymentUnavailableMessage(supportEmail);
}
