export interface CheckoutInput {
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  callbackUrl: string;
  channels: string[];
  metadata: Record<string, unknown>;
  planCode?: string;
}

export interface CheckoutResult {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

export interface VerifiedPayment {
  status: string;
  amountMinor: number;
  currency: string;
  channel: string;
  gatewayResponse: string;
  paidAt: string | null;
  customerCode: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  cardBank: string | null;
  feeMinor?: number | null;
  authorizationCode: string | null;
  expMonth: number | null;
  expYear: number | null;
}

export interface ProviderActionResult {
  ok: boolean;
  message?: string;
}

export interface RefundResult {
  ok: boolean;
  reference?: string;
  message?: string;
}

export interface RetryResult {
  supported: boolean;
  status: 'retrying' | 'awaiting_customer' | 'failed';
  message?: string;
}

export interface StoredMethodChargeInput {
  organizationId: string;
  methodRef: string;
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  metadata: Record<string, unknown>;
}

export interface StoredMethodChargeResult {
  /** Only "succeeded" is authoritative confirmation of payment. */
  status: 'succeeded' | 'failed' | 'unknown';
  message?: string;
  /** Provider fee in minor units when confirmed with the successful charge. */
  feeMinor?: number | null;
}

export interface WebhookVerification {
  ok: boolean;
  reason?: string;
}

export interface ProviderEvent {
  type: 'payment_succeeded' | 'payment_failed' | 'subscription_created' | 'subscription_cancelled' | 'refund' | 'dispute' | 'unknown';
  providerEventId: string;
  reference?: string;
  organizationId?: string;
  amountMinor?: number;
  currency?: string;
  raw: Record<string, unknown>;
}

export interface PaymentProvider {
  key: string;
  isConfigured(): boolean;
  createCheckout(input: CheckoutInput): Promise<CheckoutResult>;
  verifyPayment(reference: string): Promise<VerifiedPayment>;
  disableSubscription(input: { code: string; token?: string | null }): Promise<ProviderActionResult>;
  enableSubscription(input: { code: string; token?: string | null }): Promise<ProviderActionResult>;
  initiateRefund(input: { reference: string; amountMinor: number; reason?: string }): Promise<RefundResult>;
  retryPayment?(input: { invoiceId: string; reference: string }): Promise<RetryResult>;
  /** Charge a previously tokenised method with explicit stored-mandate consent. */
  chargeStoredMethod?(input: StoredMethodChargeInput): Promise<StoredMethodChargeResult>;
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): WebhookVerification;
  parseWebhook(rawBody: Buffer): ProviderEvent;
}
