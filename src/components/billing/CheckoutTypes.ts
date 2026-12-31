import type {
  BillingAddonDef,
  BillingCycle,
  BillingPlanDef,
  BillingQuote,
  CurrencyCode,
  CurrencyDef,
  PaystackChannel,
  PlanKey,
} from '../../domain/billingAndTools';

export interface BillingOverview {
  paystackConfigured: boolean;
  paystackMode: 'live' | 'test' | 'sandbox' | 'unconfigured';
  isSandbox: boolean;
  subscription: {
    planKey: string;
    planName: string;
    billingCycle: string;
    seatLimit: number;
    monthlyPriceUsd: number;
    status: string;
    extraSeats?: number;
    addons?: string[];
    currency?: string;
  } | null;
  billingProfile: {
    legalName: string;
    billingEmail: string;
    addressLine: string;
    city: string;
    country: string;
    taxId: string;
    preferredCurrency: string;
    lastCardBrand?: string | null;
    lastCardLast4?: string | null;
  } | null;
  availablePromos: Array<{ code: string; description: string; discountPercent: number }>;
  plans: Array<BillingPlanDef & { annualDiscountPercent: number }>;
  addons: BillingAddonDef[];
  currencies: CurrencyDef[];
}

export type CheckoutStep = 1 | 2 | 3;

export interface CheckoutStepMeta {
  id: CheckoutStep;
  /** Short label used in the progress indicator. */
  label: string;
  heading: string;
  description: string;
}

export const CHECKOUT_STEPS: readonly CheckoutStepMeta[] = [
  {
    id: 1,
    label: 'Plan',
    heading: 'Choose your plan',
    description:
      'Select the tier, billing cycle, seats, and add-ons that fit your workspace. Every total is calculated by our server.',
  },
  {
    id: 2,
    label: 'Details',
    heading: 'Billing details',
    description:
      'Tell us who should appear on the invoice and how you would like to pay. We prefill what we already know - everything is editable.',
  },
  {
    id: 3,
    label: 'Review & pay',
    heading: 'Review & pay',
    description:
      "Confirm the exact total and the renewal and refund terms, then continue to Paystack's secure hosted page to pay.",
  },
] as const;

export const CHANNEL_LABELS: Record<PaystackChannel, string> = {
  card: 'Card',
  bank_transfer: 'Bank transfer',
  ussd: 'USSD',
  mobile_money: 'Mobile Money',
  bank: 'Direct bank',
};

export function channelLabel(channel: PaystackChannel): string {
  return CHANNEL_LABELS[channel] ?? channel;
}

export interface SettlementInfo {
  currency: string;
  amountMinor: number;
  converted: boolean;
}

export interface DetailsValues {
  legalName: string;
  billingEmail: string;
  addressLine: string;
  city: string;
  country: string;
  taxId: string;
}

export interface DetailsErrors {
  legalName?: string;
  billingEmail?: string;
}

export interface ReceiptState {
  invoiceNumber: string;
  reference: string;
  planName: string;
  billingCycle: string;
  currency: string;
  amountMinor: number;
  amountUsd: number;
  periodLabel: string;
  issuedAt: string;
  mode: string;
}

export interface LiveSessionState {
  reference: string;
  authorizationUrl: string;
  configKey: string;
  onboarding: boolean;
}

export type QuoteState = {
  quote: BillingQuote | null;
  quoting: boolean;
  quoteError: string | null;
};

export type CheckoutConfig = {
  planKey: PlanKey;
  billingCycle: BillingCycle;
  currency: CurrencyCode;
  extraSeats: number;
  addonKeys: string[];
  appliedPromo: string | null;
  channel: PaystackChannel;
};
