import { verifyPaystackWebhookRequest } from '../../../domain/securityGuards.ts';
import {
  chargePaystackAuthorization,
  disablePaystackSubscription,
  enablePaystackSubscription,
  getPaystackSecret,
  getPaystackWebhookSecret,
  initiatePaystackRefund,
  initializePaystackTransaction,
  isPaystackConfigured,
  verifyPaystackTransaction,
} from '../paystack.ts';
import type {
  CheckoutInput,
  CheckoutResult,
  PaymentProvider,
  ProviderActionResult,
  ProviderEvent,
  RefundResult,
  RetryResult,
  VerifiedPayment,
  WebhookVerification,
} from './paymentProvider.ts';

function parsePayload(rawBody: Buffer): Record<string, unknown> {
  try {
    const parsed = JSON.parse(rawBody.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export const paystackProvider: PaymentProvider = {
  key: 'paystack',
  isConfigured: isPaystackConfigured,

  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    const result = await initializePaystackTransaction({
      email: input.email,
      amountMinor: input.amountMinor,
      currency: input.currency,
      reference: input.reference,
      callbackUrl: input.callbackUrl,
      channels: input.channels,
      metadata: input.metadata,
      planCode: input.planCode,
    });
    return { authorizationUrl: result.authorizationUrl, accessCode: result.accessCode, reference: result.reference };
  },

  async verifyPayment(reference: string): Promise<VerifiedPayment> {
    const result = await verifyPaystackTransaction(reference);
    return {
      status: result.status,
      amountMinor: result.amount,
      currency: result.currency,
      channel: result.channel,
      gatewayResponse: result.gatewayResponse,
      paidAt: result.paidAt,
      customerCode: result.customerCode,
      cardBrand: result.cardBrand,
      cardLast4: result.cardLast4,
      cardBank: result.cardBank,
      feeMinor: result.feeMinor,
      authorizationCode: result.authorizationCode,
      expMonth: result.expMonth,
      expYear: result.expYear,
    };
  },

  async disableSubscription(input: { code: string; token?: string | null }): Promise<ProviderActionResult> {
    const result = await disablePaystackSubscription({ code: input.code, emailToken: input.token });
    return { ok: result.disabled, message: result.message };
  },

  async enableSubscription(input: { code: string; token?: string | null }): Promise<ProviderActionResult> {
    const result = await enablePaystackSubscription({ code: input.code, emailToken: input.token });
    return { ok: result.enabled, message: result.message };
  },

  async initiateRefund(input: { reference: string; amountMinor: number; reason?: string }): Promise<RefundResult> {
    return initiatePaystackRefund(input);
  },

  async retryPayment(): Promise<RetryResult> {
    return {
      supported: false,
      status: 'awaiting_customer',
      message: 'Paystack controls recurring retries; the customer must update their payment method.',
    };
  },

  async chargeStoredMethod(input) {
    const prefix = `paystack:${input.organizationId}:`;
    if (!input.methodRef.startsWith(prefix)) {
      return { status: 'failed', message: 'Stored payment method does not belong to this organisation.' };
    }
    const methodRef = input.methodRef.slice(prefix.length);
    if (methodRef.startsWith('sandbox:')) {
      return { status: 'failed', message: 'Sandbox payment methods cannot be charged.' };
    }
    return chargePaystackAuthorization({
      authorizationCode: methodRef,
      email: input.email,
      amountMinor: input.amountMinor,
      currency: input.currency,
      reference: input.reference,
      metadata: input.metadata,
    });
  },

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): WebhookVerification {
    const result = verifyPaystackWebhookRequest(
      rawBody,
      {
        paystackSignature: headers['paystack-signature'],
        xPaystackSignature: headers['x-paystack-signature'],
      },
      {
        webhookSigningSecret: getPaystackWebhookSecret(),
        secretKey: getPaystackSecret(),
      },
    );
    return { ok: result.ok, reason: result.reason };
  },

  parseWebhook(rawBody: Buffer): ProviderEvent {
    const payload = parsePayload(rawBody);
    const event = stringValue(payload['event']);
    const data = payload['data'] && typeof payload['data'] === 'object' ? payload['data'] as Record<string, unknown> : {};
    const nestedTx = data['transaction'] && typeof data['transaction'] === 'object' ? data['transaction'] as Record<string, unknown> : {};
    const reference = stringValue(data['reference']) || stringValue(nestedTx['reference']);
    const providerEventId = stringValue(data['id']) || stringValue(data['invoice_code']) || reference || stringValue(data['subscription_code']);
    const metadata = data['metadata'] && typeof data['metadata'] === 'object' ? data['metadata'] as Record<string, unknown> : {};
    const type = event === 'charge.success'
      ? 'payment_succeeded'
      : event === 'invoice.payment_failed' || event === 'charge.failed'
        ? 'payment_failed'
        : event === 'subscription.create'
          ? 'subscription_created'
          : event === 'subscription.disable' || event === 'subscription.not_renew'
            ? 'subscription_cancelled'
            : event.startsWith('refund.')
              ? 'refund'
              : event.startsWith('charge.dispute.')
                ? 'dispute'
                : 'unknown';
    return {
      type,
      providerEventId,
      reference: reference || undefined,
      organizationId: stringValue(metadata['organization_id']) || undefined,
      amountMinor: typeof data['amount'] === 'number' ? data['amount'] : undefined,
      currency: stringValue(data['currency']) || undefined,
      raw: { event, data },
    };
  },
};

export function getConfiguredProviders(): PaymentProvider[] {
  return isPaystackConfigured() ? [paystackProvider] : [];
}

export function getPaymentProvider(key = 'paystack'): PaymentProvider {
  if (key !== 'paystack') throw new Error(`Payment provider "${key}" is not configured.`);
  return paystackProvider;
}
