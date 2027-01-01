/**
 * Tessera's no-refund policy.
 *
 * This is a product policy, not a feature flag: refund initiation is disabled in
 * the API and the UI. Provider-originated refunds (for example a refund issued
 * from the Paystack dashboard) are still recorded and reconciled through the
 * payment webhook and finance-resolution paths so the ledger stays accurate.
 */
export const REFUND_POLICY_PATH = '/refund-policy';
export const REFUND_POLICY_CODE = 'NO_REFUND_POLICY';
export const REFUND_POLICY_TITLE = 'No-refund policy';

/**
 * Version of the no-refund policy the buyer acknowledges at checkout. Bump it
 * whenever the policy text materially changes so every transaction records
 * exactly which version was acknowledged before payment.
 */
export const REFUND_POLICY_VERSION = '2027-01-01';

/** Exact label of the required checkout acknowledgement checkbox. */
export const REFUND_POLICY_ACK_LABEL = 'I understand all payments are non-refundable';

/** Shown when Pay is disabled until the buyer acknowledges the no-refund policy. */
export const REFUND_POLICY_ACK_REQUIRED_MESSAGE =
  'Confirm your understanding that all payments are non-refundable before paying.';

export const REFUND_POLICY_ACK_REQUIRED_CODE = 'REFUND_POLICY_ACK_REQUIRED';

/**
 * Audit fields recorded on a checkout transaction (and mirrored to the
 * provider metadata) once the buyer has acknowledged the no-refund policy.
 */
export function refundPolicyAcknowledgementMetadata(acknowledgedAt: Date = new Date()): {
  refundPolicyAcknowledged: true;
  refundPolicyAcknowledgedAt: string;
  refundPolicyVersion: string;
} {
  return {
    refundPolicyAcknowledged: true,
    refundPolicyAcknowledgedAt: acknowledgedAt.toISOString(),
    refundPolicyVersion: REFUND_POLICY_VERSION,
  };
}

export const REFUND_POLICY_SUMMARY =
  'All payments to Tessera are final and non-refundable. Tessera does not offer refunds, partial-period refunds, or credits for unused time.';

export const REFUND_POLICY_DETAIL =
  'You may cancel automatic renewal at any time. Cancellation stops future charges and paid access continues through the end of the current billing period. Subscription payments, credit packages, add-ons and marketplace purchases are non-refundable once paid.';

export const REFUND_POLICY_ERROR = `${REFUND_POLICY_SUMMARY} ${REFUND_POLICY_DETAIL}`;

/** Hard switch read by the refund service. Refunds are disabled by policy. */
export const REFUNDS_ALLOWED: boolean = false;

export function refundPolicyErrorBody(): { error: string; code: string; policyUrl: string } {
  return {
    error: REFUND_POLICY_ERROR,
    code: REFUND_POLICY_CODE,
    policyUrl: REFUND_POLICY_PATH,
  };
}
