import crypto from 'node:crypto';
import { dataEncryptionConfigured, decryptDataAtRest, encryptDataAtRest } from '../fieldEncryption.ts';

/**
 * At-rest protection for reusable Paystack credentials.
 *
 * - Saved card authorization references (`payment_methods.provider_method_ref`)
 *   were plaintext. New/rotated rows store a non-reversible lookup hash in
 *   `provider_method_ref` (so unique/equality lookups keep working) and the
 *   AES-256-GCM envelope in `provider_method_ref_enc`, AAD-bound to the org id.
 * - Recurring subscriptions used to pack `<subscription_code>|<email_token>`;
 *   the email token is now encrypted in `paystack_email_token_enc` with a
 *   SHA-256 lookup hash in `paystack_email_token_hash`. The subscription code
 *   itself is a non-secret identifier and stays in `paystack_subscription_code`.
 *
 * Legacy raw values remain readable until the backfill script migrates them,
 * and are migrated lazily when a legacy payment method is next saved.
 */

export const PAYMENT_METHOD_REF_PURPOSE = 'paystack-payment-method-ref';
export const SUBSCRIPTION_TOKEN_PURPOSE = 'paystack-subscription-email-token';

export const PAYMENT_METHOD_REF_HASH_PREFIX = 'pmh_';
export const SUBSCRIPTION_TOKEN_HASH_PREFIX = 'sut_';

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Stable, non-reversible lookup key for a payment method reference (survives key rotation). */
export function paymentMethodLookupKey(methodRef: string): string {
  return `${PAYMENT_METHOD_REF_HASH_PREFIX}${sha256Hex(`tessera:payment-method-ref:${methodRef}`)}`;
}

/** Stable, non-reversible lookup key for a Paystack subscription email token. */
export function subscriptionEmailTokenHash(token: string): string {
  return `${SUBSCRIPTION_TOKEN_HASH_PREFIX}${sha256Hex(`tessera:subscription-email-token:${token}`)}`;
}

export interface StoredPaymentMethodRef {
  lookup: string;
  encrypted: string | null;
}

/** Produce the lookup hash + ciphertext for a payment method ref. Without a data key, stays legacy raw. */
export function protectPaymentMethodRef(methodRef: string, organizationId: string): StoredPaymentMethodRef {
  if (!dataEncryptionConfigured()) return { lookup: methodRef, encrypted: null };
  return {
    lookup: paymentMethodLookupKey(methodRef),
    encrypted: encryptDataAtRest(methodRef, PAYMENT_METHOD_REF_PURPOSE, organizationId),
  };
}

export interface PaymentMethodRefRow {
  organizationId: string;
  providerMethodRef: string;
  providerMethodRefEnc?: string | null;
}

/** Resolve a stored payment method ref to the value sent to Paystack. Throws on tamper/wrong context. */
export function resolvePaymentMethodRef(row: PaymentMethodRefRow): string {
  if (row.providerMethodRefEnc) {
    return decryptDataAtRest(row.providerMethodRefEnc, PAYMENT_METHOD_REF_PURPOSE, row.organizationId);
  }
  if (row.providerMethodRef.startsWith(PAYMENT_METHOD_REF_HASH_PREFIX)) {
    throw new Error('Stored payment method reference is hashed but its ciphertext is missing.');
  }
  return row.providerMethodRef;
}

/** Legacy parser for `<code>|<token>` rows (kept for dual-read before/after backfill). */
export function splitLegacySubscriptionCode(raw: string | null | undefined): { code: string; token: string | null } | null {
  if (!raw) return null;
  const [code, token] = raw.split('|');
  return code?.startsWith('SUB_') ? { code, token: token || null } : null;
}

export interface SubscriptionCredentialColumns {
  paystackSubscriptionCode: string;
  paystackEmailTokenEnc: string | null;
  paystackEmailTokenHash: string | null;
}

/**
 * Columns to persist for a Paystack subscription code + email token. With a data
 * key configured the token is encrypted and only a lookup hash remains; without
 * one (local dev/test), the legacy packed format is preserved.
 */
export function protectSubscriptionCredentials(subCode: string, token: string | null | undefined): SubscriptionCredentialColumns {
  if (!token) {
    return { paystackSubscriptionCode: subCode, paystackEmailTokenEnc: null, paystackEmailTokenHash: null };
  }
  if (!dataEncryptionConfigured()) {
    return { paystackSubscriptionCode: `${subCode}|${token}`, paystackEmailTokenEnc: null, paystackEmailTokenHash: null };
  }
  return {
    paystackSubscriptionCode: subCode,
    paystackEmailTokenEnc: encryptDataAtRest(token, SUBSCRIPTION_TOKEN_PURPOSE),
    paystackEmailTokenHash: subscriptionEmailTokenHash(token),
  };
}

export interface SubscriptionCredentialRow {
  paystackSubscriptionCode?: string | null;
  paystackEmailTokenEnc?: string | null;
}

/** Resolve the Paystack email token from the encrypted column, falling back to legacy packed codes. */
export function resolveSubscriptionEmailToken(sub: SubscriptionCredentialRow): string | null {
  if (sub.paystackEmailTokenEnc) {
    return decryptDataAtRest(sub.paystackEmailTokenEnc, SUBSCRIPTION_TOKEN_PURPOSE);
  }
  return splitLegacySubscriptionCode(sub.paystackSubscriptionCode)?.token ?? null;
}

/** Resolve the subscription code + token for cancel/resume/disable/enable provider calls. */
export function resolveSubscriptionCodeAndToken(
  sub: SubscriptionCredentialRow,
): { code: string; token: string | null } | null {
  const parsed = splitLegacySubscriptionCode(sub.paystackSubscriptionCode);
  if (!parsed) return null;
  if (sub.paystackEmailTokenEnc) {
    return { code: parsed.code, token: resolveSubscriptionEmailToken(sub) };
  }
  return parsed;
}
