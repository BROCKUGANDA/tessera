import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, KeyRound, RefreshCw } from 'lucide-react';
import clsx from 'clsx';
import { apiJson } from '../../lib/firebase';
import { BILLING_PLANS, CURRENCIES, PUBLIC_PLAN_KEYS, formatCurrencyMinor, type CurrencyCode, type PlanKey } from '../../domain/billingAndTools';
import { PLAN_FEATURE_MIN_PLAN } from '../../domain/entitlements';
import { buildReconciliationMismatchCsv } from '../../domain/financeReconciliation';
import { Alert, Button, Dialog, Field, Input, PageHeader, Select, Skeleton, StatusLine, Surface, Textarea, useToast } from '../../components/ui';

/** Analytics intentionally reports every monetary total in USD cents. */
function toUsdMinor(amountMinor: number, currency: string | null | undefined): number {
  const value = Number(amountMinor) || 0;
  if (value === 0) return 0;
  const code = String(currency || 'USD').toUpperCase() as CurrencyCode;
  const cur = CURRENCIES[code] ?? CURRENCIES.USD;
  if (cur.code === 'USD') return Math.round(value);
  return Math.round((value / cur.minorFactor / cur.rateFromUsd) * 100);
}

interface Overview {
  plans: Array<{ key: string; name: string; active: boolean; isPublic: boolean }>;
  versions: Array<{ id: string; planKey: string; version: number; monthlyPriceUsd: number | null; active: boolean }>;
  publicPlans?: Array<{ key: string; name: string; monthlyUsd: number | null; includedSeats: number }>;
  subscriptions: Array<{ id: string; organizationId: string; planKey: string; planName: string; status: string; billingCycle?: string; monthlyPriceUsd: number; renewsAt: string | null }>;
  invoices: Array<{ id: string; invoiceNumber: string; organizationId: string; amountMinor: number; currency: string; status: string; issuedAt: string }>;
  wallets: Array<{ organizationId: string; purchasedBalance: number; promotionalBalance: number; grantedBalance: number }>;
  dunning: Array<{ id: string; organizationId: string; attemptNo: number; status: string; scheduledAt: string }>;
  ledger: Array<{ id: string; organizationId: string; account: string; debitMinor: number; creditMinor: number; currency: string; createdAt: string }>;
  webhooks: Array<{ id: string; providerKey: string; eventType: string; status: string; createdAt: string }>;
  creditPackages: Array<{ id: string; name: string; credits: number; priceMinor: number; currency: string; active: boolean }>;
  taxConfigurations: Array<{ id: string; countryCode: string; region: string; taxName: string; ratePercent: string; active: boolean; inclusive?: boolean }>;
  coupons: Array<{ id: string; code: string; discountPercent: number; active: boolean; redemptionCount: number }>;
  adjustments: Array<{
    id: string;
    organizationId: string;
    reference: string;
    kind: string;
    status: string;
    amountMinor: number;
    currency: string;
    reason: string;
    gatewayResponse: string;
    providerEventId?: string | null;
    providerObjectId?: string | null;
    createdAt: string;
    updatedAt?: string;
  }>;
  enterpriseContracts: Array<{ id: string; organizationId: string; contractNumber: string; status: string; startAt: string; endAt: string; billingCycle: string; currency: string; customPriceMinor: number }>;
  partners: Array<{ id: string; name: string; type: string; status: string; commissionPercent: number; payoutTerms: string; referralCode?: string }>;
  marketplaceListings: Array<{ id: string; providerKey: string; name: string; pricingModel: string; priceMinor: number; currency: string; status: string; fulfilmentMode?: string; fulfilmentFeatureKey?: string | null; fulfilmentAdapterKey?: string | null }>;
  partnerCommissions: Array<{ id: string; partnerId: string; organizationId: string | null; amountMinor: number; currency: string; status: string }>;
  partnerPayouts: Array<{ id: string; partnerId: string; amountMinor: number; currency: string; status: string; reference: string }>;
  marketplacePurchases: Array<{ id: string; organizationId: string; listingId: string; status: string; createdAt: string; fulfilmentStatus?: string; fulfilledAt?: string | null; entitlementId?: string | null; fulfilmentReference?: string | null }>;
  addons?: Array<{ key: string; name: string; description: string; monthlyPriceUsd: number; active: boolean; sortOrder: number }>;
  paymentMethods?: Array<{ id: string; organizationId: string; brand: string; last4: string; isDefault: boolean; status: string }>;
  subscriptionItems?: Array<{ id: string; subscriptionId: string; kind: string; refKey: string; quantity: number; unitAmountMinor: number; currency: string }>;
  promotionRedemptions?: Array<{ id: string; organizationId: string; promoCode: string; amountMinor: number; currency: string }>;
  creditAllocations?: Array<{ id: string; organizationId: string; userId: string | null; teamId: string | null; amount: number }>;
  purchaseOrders?: Array<{ id: string; organizationId: string; poNumber: string; amountMinor: number; currency: string; status: string }>;
  costCenters?: Array<{ id: string; organizationId: string; name: string; budgetMinor: number; currency: string; active: boolean }>;
  spendingApprovals?: Array<{ id: string; organizationId: string; amountMinor: number; currency: string; status: string; reason: string; requestedByUserId?: string | null; approvedByUserId?: string | null; costCenterId?: string | null }>;
  workspaceLicenses?: Array<{ id: string; organizationId: string; seats: number; status: string; priceMinor: number; currency: string }>;
  whiteLabelLicenses?: Array<{ id: string; organizationId: string; brandName: string; status: string; annualFeeMinor: number; currency: string }>;
  acquisitionCosts?: Array<{ id: string; channel: string; campaign: string; amountMinor: number; currency: string; periodStart: string; periodEnd: string }>;
  pricingRules?: Array<{ id: string; scope: string; ruleKey: string; value: Record<string, unknown>; active: boolean }>;
  currencies?: Array<{ currency: string; rateFromUsd: string; minorFactor: number; providerSupported: boolean; active: boolean }>;
  cancellationEvents?: Array<{ id: string; organizationId: string; reasonCode: string; reasonText: string; offeredAlternative: string; createdAt: string }>;
  lifecycleCampaigns?: Array<{ id: string; name: string; trigger: string; active: boolean; config: Record<string, unknown> }>;
  referralEvents?: Array<{ id: string; partnerId: string | null; referredOrganizationId: string | null; eventType: string; occurredAt: string }>;
  addOnPurchases?: Array<{ id: string; organizationId: string; addonKey: string; status: string }>;
  financeResolutions?: Array<{
    id: string;
    organizationId: string;
    billingAdjustmentId: string;
    action: 'confirm_refund' | 'release_reservation';
    status: 'pending' | 'approved' | 'rejected';
    amountMinor: number;
    currency: string;
    providerObjectId: string | null;
    evidenceRef: string;
    requestReason: string;
    decisionNote: string | null;
    requestedByUserId: string | null;
    requestedByLabel: string;
    requestedAt: string;
    decidedByLabel: string | null;
    decidedAt: string | null;
  }>;
  autoTopupAttempts?: Array<{
    id: string;
    organizationId: string;
    reference: string;
    credits: number;
    amountMinor: number;
    currency: string;
    status: string;
    providerResponse: string;
    createdAt: string;
    resolvedByLabel?: string | null;
    resolvedAt?: string | null;
    evidenceRef?: string;
    resolutionNote?: string;
  }>;
  reconciliationRuns?: Array<{
    id: string;
    provider: string;
    windowFrom: string;
    windowTo: string;
    reconciledAt: string;
    reconciled: boolean;
    localSettled: number;
    remoteSettled: number;
    matched: number;
    feeComparable: number;
    feeUnknown: number;
    summary: Record<string, unknown>;
    createdBy: string;
  }>;
  provider: { paystackConfigured: boolean; paystackMode: string };
  actor?: { id: string; displayName: string };
}

interface CancellationAnalytics {
  byReasonCode: Array<{ reasonCode: string; count: number }>;
  byAlternative: Array<{ offeredAlternative: string; count: number }>;
  recent: Array<{ id: string; organizationId: string; reasonCode: string; offeredAlternative: string; createdAt: string }>;
}

interface CurrencyDraft {
  rateFromUsd: string;
  minorFactor: string;
  providerSupported: boolean;
  active: boolean;
}

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'plans', label: 'Plans & Pricing' },
  { key: 'addons', label: 'Add-ons' },
  { key: 'pricing', label: 'Currencies & Rules' },
  { key: 'subscriptions', label: 'Subscriptions' },
  { key: 'invoices', label: 'Invoices & Refunds' },
  { key: 'credits', label: 'Credits' },
  { key: 'tax', label: 'Tax & Coupons' },
  { key: 'enterprise', label: 'Enterprise Contracts' },
  { key: 'partners', label: 'Partners' },
  { key: 'marketplace', label: 'Marketplace' },
  { key: 'procurement', label: 'Procurement' },
  { key: 'lifecycle', label: 'Lifecycle & Costs' },
  { key: 'analytics', label: 'Revenue Analytics' },
  { key: 'reconciliation', label: 'Reconciliation' },
  { key: 'operations', label: 'Dunning & Webhooks' },
  { key: 'ledger', label: 'Ledger' },
];

const CURRENCY_OPTIONS = ['USD', 'NGN', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR'];

const PO_TRANSITIONS: Record<string, readonly string[]> = {
  received: ['approved', 'paid', 'cancelled'],
  approved: ['paid', 'cancelled'],
  paid: [],
  cancelled: [],
};
const WORKSPACE_LICENSE_TRANSITIONS: Record<string, readonly string[]> = {
  active: ['suspended', 'expired'],
  suspended: ['active', 'expired'],
  expired: [],
};
const WHITE_LABEL_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ['active', 'rejected'],
  active: ['suspended', 'rejected'],
  suspended: ['active', 'rejected'],
  rejected: [],
};
const CONTRACT_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ['active', 'cancelled'],
  active: ['expired', 'cancelled'],
  expired: ['active', 'cancelled'],
  cancelled: [],
};
const PURCHASE_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ['active'],
  active: ['fulfilled', 'refunded'],
  fulfilled: ['refunded'],
  refunded: [],
};

const CANCEL_REASON_LABELS: Record<string, string> = {
  too_expensive: 'Too expensive',
  missing_features: 'Missing features',
  low_usage: 'Low usage',
  switching: 'Switching provider',
  business_closed: 'Business closed',
  temporary_pause: 'Temporary pause',
  support_issue: 'Support issue',
  other: 'Other',
};
const CANCEL_ALTERNATIVE_LABELS: Record<string, string> = {
  none: 'None',
  downgrade: 'Downgrade',
  pause: 'Pause',
  reduce_seats: 'Reduce seats',
  annual_switch: 'Switch to annual',
  support: 'Contact support',
};

const LINK_BUTTON_SECONDARY =
  'inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[4px] border border-line-strong bg-surface px-3 text-xs font-medium text-ink transition-colors hover:bg-surface-hover';
const NAV_BUTTON_BASE = 'inline-flex h-9 cursor-pointer items-center justify-center rounded-[4px] px-3 text-xs font-medium transition-colors';

function readErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function getErrorCode(err: unknown): string | null {
  if (!err || typeof err !== 'object' || !('details' in err)) return null;
  const details = (err as { details?: { code?: unknown } }).details;
  return details && typeof details.code === 'string' ? details.code : null;
}

/** Turn server errors, especially MFA step-up failures, into actionable guidance. */
function describeCommercialError(err: unknown, fallback: string): string {
  const code = getErrorCode(err);
  if (code === 'MFA_REQUIRED') {
    return 'Authenticator MFA must be enabled on your platform-admin account before commercial changes. Enroll an authenticator in account security, then enter the current 6–8 digit code in the MFA step-up field and retry.';
  }
  if (code === 'MFA_STEP_UP_REQUIRED') {
    return 'MFA step-up was rejected. Enter a current 6–8 digit authenticator code in the MFA step-up field and retry. Codes rotate about every 30 seconds and each code is single-use.';
  }
  if (code === 'SANDBOX_READ_ONLY') {
    return 'This is the demonstration sandbox: global platform configuration is read-only here. Use a real platform-admin account to make this change.';
  }
  if (code === 'INVALID_STATE_TRANSITION') {
    return 'That status change is no longer allowed because the record moved on. Reload and use one of the available actions.';
  }
  return readErrorMessage(err, fallback);
}

function isNonNegativeInteger(value: string): boolean {
  return /^\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value));
}
function isPositiveInteger(value: string): boolean {
  return isNonNegativeInteger(value) && Number(value) > 0;
}
function toIso(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function isSafeActionUrl(value: string): boolean {
  if (!value) return true;
  if (value.startsWith('/')) return !value.startsWith('//') && !/[\s\x00-\x1f\x7f]/.test(value);
  try {
    const url = new URL(value);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}
function canTransition(current: string, next: string, transitions: Record<string, readonly string[]>): boolean {
  return current === next || (transitions[current]?.includes(next) ?? false);
}
function statusTone(status: string): 'ok' | 'warn' | 'danger' | 'neutral' {
  if (['active', 'paid', 'approved', 'fulfilled', 'processed', 'success'].includes(status)) return 'ok';
  if (['cancelled', 'rejected', 'failed', 'refunded', 'expired', 'suspended', 'void'].includes(status)) return 'danger';
  if (['pending', 'received', 'draft', 'initialized', 'scheduled', 'accrued'].includes(status)) return 'warn';
  return 'neutral';
}
function dateLabel(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
}

export function CommercialAdminPage() {
  const params = useParams<{ section?: string }>();
  const section = TABS.some((t) => t.key === params.section) ? params.section! : 'overview';
  const { pushToast } = useToast();

  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Persistent MFA step-up control. Every commercial mutation sends this header.
  const [mfaCode, setMfaCode] = useState('');
  const [mfaNotice, setMfaNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [confirmAction, setConfirmAction] = useState<{ title: string; description: string; confirmLabel: string; tone?: 'danger' | 'primary'; run: () => Promise<void> } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [grant, setGrant] = useState({ organizationId: '', category: 'granted', amount: '100', reason: '', expiresAt: '' });
  const [tax, setTax] = useState({ id: '', countryCode: 'NG', region: '', taxName: 'VAT', ratePercent: '7.5', inclusive: 'false' });
  const [coupon, setCoupon] = useState({ code: '', description: '', discountPercent: '10', maxRedemptions: '100' });
  const [contract, setContract] = useState({ organizationId: '', startAt: '', endAt: '', billingCycle: 'annual', currency: 'USD', customPriceMinor: '0', paymentTermsDays: '30', purchaseOrderRef: '', activate: false, featuresJson: '[]' });
  const [partner, setPartner] = useState({ name: '', type: 'referral', commissionPercent: '10', payoutTerms: '' });
  const [listing, setListing] = useState({ providerKey: '', name: '', description: '', pricingModel: 'one_time', priceMinor: '0', currency: 'USD', fulfilmentMode: 'manual', fulfilmentFeatureKey: '', fulfilmentAdapterKey: '' });
  const [versionForm, setVersionForm] = useState({
    planKey: 'network' as PlanKey,
    monthlyPriceUsd: '1400',
    annualDiscountPercent: '20',
    includedSeats: '50',
    extraSeatMonthlyUsd: '28',
    maxExtraSeats: '150',
    trialDays: '0',
    reason: '',
    featuresJson: '[]',
  });
  const [savingVersion, setSavingVersion] = useState(false);
  const [addonForm, setAddonForm] = useState({ key: '', name: '', description: '', monthlyPriceUsd: '0', sortOrder: '0', active: true });
  const [creditPkgForm, setCreditPkgForm] = useState({ name: '', credits: '1000', priceMinor: '1000', currency: 'USD', expiresInDays: '' });
  const [minChargeRule, setMinChargeRule] = useState('1');
  const [acqForm, setAcqForm] = useState({ channel: '', campaign: '', amountMinor: '0', currency: 'USD', organizationId: '', periodStart: '', periodEnd: '' });
  const [campaignForm, setCampaignForm] = useState({ name: '', trigger: 'past_due', active: false, title: '', body: '', actionUrl: '/org/billing' });
  const [procForm, setProcForm] = useState({
    organizationId: '',
    costCenterName: '',
    budgetMinor: '0',
    approvalCostCenterId: '',
    approvalAmount: '100',
    approvalReason: '',
    poNumber: '',
    poAmount: '0',
    parentOrganizationId: '',
    seats: '1',
    licensePrice: '0',
    brandName: '',
    annualFee: '0',
  });
  const [analytics, setAnalytics] = useState<Record<string, unknown> | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const analyticsRequested = useRef(false);
  const [cancellations, setCancellations] = useState<CancellationAnalytics | null>(null);
  const [loadingCancellations, setLoadingCancellations] = useState(false);
  const [cancellationsError, setCancellationsError] = useState<string | null>(null);
  const cancellationsRequested = useRef(false);
  const [currencyDrafts, setCurrencyDrafts] = useState<Record<string, CurrencyDraft>>({});

  const [refundTarget, setRefundTarget] = useState<{ invoiceId: string; invoiceNumber: string; organizationId: string; currency: string; amountMinor: number } | null>(null);
  const [refundForm, setRefundForm] = useState({ amountMinor: '', reason: '', mfaCode: '' });
  const [refundIdempotencyKey, setRefundIdempotencyKey] = useState('');
  const [refundError, setRefundError] = useState<string | null>(null);
  const [refundBusy, setRefundBusy] = useState(false);
  const [creditNoteTarget, setCreditNoteTarget] = useState<{ invoiceId: string; invoiceNumber: string; organizationId: string; currency: string; amountMinor: number } | null>(null);
  const [creditNoteForm, setCreditNoteForm] = useState({ amountMinor: '', reason: '', allocationPolicy: 'standard' as 'standard' | 'goodwill', mfaCode: '' });
  const [creditNoteIdempotencyKey, setCreditNoteIdempotencyKey] = useState('');
  const [creditNoteError, setCreditNoteError] = useState<string | null>(null);
  const [creditNoteBusy, setCreditNoteBusy] = useState(false);
  const [financeTarget, setFinanceTarget] = useState<{ adjustmentId: string; organizationId: string; amountMinor: number; currency: string } | null>(null);
  const [financeForm, setFinanceForm] = useState<{
    action: 'release_reservation' | 'confirm_refund';
    providerObjectId: string;
    evidenceRef: string;
    reason: string;
    idempotencyKey: string;
  }>({ action: 'release_reservation', providerObjectId: '', evidenceRef: '', reason: '', idempotencyKey: '' });
  const [financeError, setFinanceError] = useState<string | null>(null);
  const [financeBusy, setFinanceBusy] = useState(false);
  const [resolutionTarget, setResolutionTarget] = useState<{
    id: string;
    decision: 'approve' | 'reject';
    action: 'confirm_refund' | 'release_reservation';
    organizationId: string;
    amountMinor: number;
    currency: string;
  } | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [resolutionError, setResolutionError] = useState<string | null>(null);
  const [resolutionBusy, setResolutionBusy] = useState(false);
  const [topupTarget, setTopupTarget] = useState<{ id: string; action: 'confirm_succeeded' | 'confirm_failed'; organizationId: string; reference: string; credits: number; amountMinor: number; currency: string } | null>(null);
  const [topupEvidence, setTopupEvidence] = useState('');
  const [topupNote, setTopupNote] = useState('');
  const [topupFee, setTopupFee] = useState('');
  const [topupError, setTopupError] = useState<string | null>(null);
  const [topupBusy, setTopupBusy] = useState(false);

  /**
   * Single entry point for every commercial-admin mutation. It always attaches
   * `x-mfa-step-up`, records MFA guidance for display, and rethrows for the
   * caller's toast/inline handling. Reads continue to use plain `apiJson`.
   */
  const mutate = useCallback(async <T,>(path: string, init: RequestInit = {}, stepUpCode?: string): Promise<T> => {
    const headers = new Headers(init.headers);
    headers.set('x-mfa-step-up', (stepUpCode ?? mfaCode).trim());
    try {
      return await apiJson<T>(path, { ...init, headers });
    } catch (err) {
      const code = getErrorCode(err);
      if (code === 'MFA_REQUIRED' || code === 'MFA_STEP_UP_REQUIRED') {
        setMfaNotice(describeCommercialError(err, 'MFA step-up required.'));
      }
      throw err;
    }
  }, [mfaCode]);

  const fail = (message: string): void => {
    setFormError(message);
    pushToast(message, 'danger');
  };
  const reportError = (err: unknown, fallback: string): void => {
    const message = describeCommercialError(err, fallback);
    setFormError(message);
    pushToast(message, 'danger');
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiJson<Overview>('/api/v1/platform/commercial/overview'));
    } catch (err) {
      setError(describeCommercialError(err, 'Unable to load commercial operations.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => { setFormError(null); }, [section]);

  // Seed editable currency/rule controls from the latest server snapshot.
  useEffect(() => {
    if (!data) return;
    const drafts: Record<string, CurrencyDraft> = {};
    for (const c of data.currencies ?? []) {
      drafts[c.currency] = {
        rateFromUsd: String(c.rateFromUsd),
        minorFactor: String(c.minorFactor),
        providerSupported: c.providerSupported,
        active: c.active,
      };
    }
    setCurrencyDrafts(drafts);
    const rule = (data.pricingRules ?? []).find((r) => r.scope === 'pricing' && r.ruleKey === 'minimum_charge_usd');
    if (rule && typeof rule.value?.usd === 'number') setMinChargeRule(String(rule.value.usd));
  }, [data]);

  const loadAnalytics = useCallback(async () => {
    analyticsRequested.current = true;
    setLoadingAnalytics(true);
    setAnalyticsError(null);
    try {
      const res = await apiJson<{ analytics: Record<string, unknown> }>('/api/v1/platform/commercial/analytics');
      setAnalytics(res.analytics);
    } catch (err) {
      analyticsRequested.current = false;
      setAnalyticsError(describeCommercialError(err, 'Unable to load analytics.'));
    } finally {
      setLoadingAnalytics(false);
    }
  }, []);

  const loadCancellations = useCallback(async () => {
    cancellationsRequested.current = true;
    setLoadingCancellations(true);
    setCancellationsError(null);
    try {
      setCancellations(await apiJson<CancellationAnalytics>('/api/v1/platform/commercial/cancellations'));
    } catch (err) {
      cancellationsRequested.current = false;
      setCancellationsError(describeCommercialError(err, 'Unable to load cancellation analytics.'));
    } finally {
      setLoadingCancellations(false);
    }
  }, []);

  useEffect(() => {
    if (section === 'analytics' && !analytics && !analyticsRequested.current) void loadAnalytics();
  }, [section, analytics, loadAnalytics]);

  useEffect(() => {
    if (section === 'lifecycle' && !cancellations && !cancellationsRequested.current) void loadCancellations();
  }, [section, cancellations, loadCancellations]);

  const runAction = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } finally {
      setBusy((current) => (current === key ? null : current));
    }
  };

  const runConfirmed = async () => {
    if (!confirmAction || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirmAction.run();
    } finally {
      setConfirmBusy(false);
      setConfirmAction(null);
    }
  };

  // ---------------------------------------------------------------------------
  // Plans
  // ---------------------------------------------------------------------------
  const updatePlan = async (key: string, patch: { isPublic?: boolean; active?: boolean }, busyKey: string) => {
    await runAction(busyKey, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/plans/${encodeURIComponent(key)}`, { method: 'PATCH', body: JSON.stringify(patch) });
        pushToast('Plan updated.', 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Plan update failed.');
      }
    });
  };

  const selectVersionPlan = (key: PlanKey) => {
    const plan = BILLING_PLANS[key];
    setVersionForm({
      planKey: key,
      monthlyPriceUsd: plan.monthlyUsd == null ? '' : String(plan.monthlyUsd),
      annualDiscountPercent: key === 'free' || key === 'enterprise' ? '0' : '20',
      includedSeats: String(plan.includedSeats),
      extraSeatMonthlyUsd: String(plan.extraSeatMonthlyUsd),
      maxExtraSeats: String(plan.maxExtraSeats),
      trialDays: key === 'professional' ? '2' : '0',
      reason: '',
      featuresJson: '[]',
    });
  };

  const commitPlanVersion = async (monthlyPriceUsd: number | null, nums: { annualDiscountPercent: number; includedSeats: number; extraSeatMonthlyUsd: number; maxExtraSeats: number; trialDays: number }, reason: string, features: unknown[]) => {
    setSavingVersion(true);
    try {
      await mutate(`/api/v1/platform/commercial/plans/${encodeURIComponent(versionForm.planKey)}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          planKey: versionForm.planKey,
          monthlyPriceUsd,
          ...nums,
          reason,
          features,
        }),
      });
      pushToast('Plan version created. New checkouts use the active version.', 'ok');
      setVersionForm((prev) => ({ ...prev, reason: '' }));
      await load();
    } catch (err) {
      reportError(err, 'Plan version creation failed.');
    } finally {
      setSavingVersion(false);
    }
  };

  const submitPlanVersion = () => {
    if (versionForm.reason.trim().length < 3) {
      fail('Provide a reason of at least 3 characters for the new plan version.');
      return;
    }
    let features: unknown;
    try {
      features = JSON.parse(versionForm.featuresJson || '[]');
    } catch {
      fail('Features must be valid JSON.');
      return;
    }
    if (!Array.isArray(features)) {
      fail('Features must be a JSON array like [{"featureKey":"ai_tasks","enabled":true}].');
      return;
    }
    const monthlyRaw = versionForm.monthlyPriceUsd.trim();
    const monthlyPriceUsd = monthlyRaw === '' ? null : Number(monthlyRaw);
    const nums = {
      annualDiscountPercent: Number(versionForm.annualDiscountPercent),
      includedSeats: Number(versionForm.includedSeats),
      extraSeatMonthlyUsd: Number(versionForm.extraSeatMonthlyUsd),
      maxExtraSeats: Number(versionForm.maxExtraSeats),
      trialDays: Number(versionForm.trialDays),
    };
    if ((monthlyPriceUsd != null && (!Number.isInteger(monthlyPriceUsd) || monthlyPriceUsd < 0)) || Object.values(nums).some((n) => !Number.isFinite(n) || n < 0)) {
      fail('Plan version numbers must be valid non-negative whole numbers.');
      return;
    }
    if (!Number.isInteger(nums.annualDiscountPercent) || nums.annualDiscountPercent > 90) {
      fail('Annual discount must be a whole number between 0 and 90.');
      return;
    }
    if (!Number.isInteger(nums.includedSeats) || nums.includedSeats < 1) {
      fail('Included seats must be a whole number of at least 1.');
      return;
    }
    const planName = BILLING_PLANS[versionForm.planKey]?.name ?? versionForm.planKey;
    setConfirmAction({
      title: `Create ${planName} plan version?`,
      description: `This immediately supersedes the active ${planName} version for new quotes and checkouts. ${monthlyPriceUsd == null ? 'The new version is custom-priced.' : `Monthly price becomes $${monthlyPriceUsd}.`} Existing subscriptions keep the version they were sold on.`,
      confirmLabel: 'Create plan version',
      run: () => commitPlanVersion(monthlyPriceUsd, nums, versionForm.reason.trim(), features),
    });
  };

  // ---------------------------------------------------------------------------
  // Add-ons & credit packages
  // ---------------------------------------------------------------------------
  const submitAddon = async () => {
    setFormError(null);
    if (!/^[a-z0-9_]{2,60}$/.test(addonForm.key)) return fail('Add-on key must be 2–60 lowercase letters, digits, or underscores.');
    if (addonForm.name.trim().length < 2) return fail('Enter an add-on name (at least 2 characters).');
    if (!isNonNegativeInteger(addonForm.monthlyPriceUsd)) return fail('Monthly price must be a whole USD amount (0 or more).');
    if (!isNonNegativeInteger(addonForm.sortOrder)) return fail('Sort order must be a whole number (0 or more).');
    await runAction('addon', async () => {
      try {
        await mutate('/api/v1/platform/commercial/addons', {
          method: 'POST',
          body: JSON.stringify({
            key: addonForm.key,
            name: addonForm.name.trim(),
            description: addonForm.description.trim(),
            monthlyPriceUsd: Number(addonForm.monthlyPriceUsd),
            sortOrder: Number(addonForm.sortOrder),
            active: addonForm.active,
          }),
        });
        pushToast('Add-on saved.', 'ok');
        setAddonForm({ key: '', name: '', description: '', monthlyPriceUsd: '0', sortOrder: '0', active: true });
        await load();
      } catch (err) {
        reportError(err, 'Add-on save failed.');
      }
    });
  };

  const setAddonActive = async (key: string, active: boolean) => {
    await runAction(`addon:${key}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/addons/${encodeURIComponent(key)}`, { method: 'PATCH', body: JSON.stringify({ active }) });
        pushToast(active ? 'Add-on activated.' : 'Add-on deactivated.', 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Unable to update add-on.');
      }
    });
  };

  const submitCreditPackage = async () => {
    setFormError(null);
    if (creditPkgForm.name.trim().length < 2) return fail('Enter a credit package name (at least 2 characters).');
    if (!isPositiveInteger(creditPkgForm.credits)) return fail('Credits must be a whole number greater than 0.');
    if (!isNonNegativeInteger(creditPkgForm.priceMinor)) return fail('Price must be a whole number of minor units (0 or more).');
    if (!/^[A-Z]{3}$/.test(creditPkgForm.currency)) return fail('Choose a supported currency.');
    if (creditPkgForm.expiresInDays.trim() && !isPositiveInteger(creditPkgForm.expiresInDays)) return fail('Expiry days must be a whole number greater than 0, or blank for no expiry.');
    await runAction('credit-package', async () => {
      try {
        await mutate('/api/v1/platform/commercial/credit-packages', {
          method: 'POST',
          body: JSON.stringify({
            name: creditPkgForm.name.trim(),
            credits: Number(creditPkgForm.credits),
            priceMinor: Number(creditPkgForm.priceMinor),
            currency: creditPkgForm.currency,
            expiresInDays: creditPkgForm.expiresInDays ? Number(creditPkgForm.expiresInDays) : null,
          }),
        });
        pushToast('Credit package saved.', 'ok');
        setCreditPkgForm({ name: '', credits: '1000', priceMinor: '1000', currency: 'USD', expiresInDays: '' });
        await load();
      } catch (err) {
        reportError(err, 'Credit package save failed.');
      }
    });
  };

  const setCreditPackageActive = async (id: string, name: string, active: boolean) => {
    const run = async () => {
      await runAction(`credit-package:${id}`, async () => {
        try {
          await mutate(`/api/v1/platform/commercial/credit-packages/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ active }) });
          pushToast(active ? 'Credit package activated.' : 'Credit package deactivated.', 'ok');
          await load();
        } catch (err) {
          reportError(err, 'Unable to update credit package.');
        }
      });
    };
    if (active) {
      await run();
      return;
    }
    setConfirmAction({
      title: `Deactivate ${name}?`,
      description: 'This credit package will stop being offered to workspace admins. Existing credit balances are not changed.',
      confirmLabel: 'Deactivate package',
      tone: 'danger',
      run,
    });
  };

  // ---------------------------------------------------------------------------
  // Currencies & pricing rules
  // ---------------------------------------------------------------------------
  const saveCurrency = async (code: string) => {
    setFormError(null);
    const draft = currencyDrafts[code];
    if (!draft) return;
    const rate = Number(draft.rateFromUsd);
    const minor = Number(draft.minorFactor);
    if (!Number.isFinite(rate) || rate <= 0) return fail(`Enter a positive USD rate for ${code}.`);
    if (!Number.isInteger(minor) || minor < 1) return fail(`Minor factor for ${code} must be a whole number of at least 1.`);
    await runAction(`currency:${code}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/currencies/${encodeURIComponent(code)}`, {
          method: 'PUT',
          body: JSON.stringify({ rateFromUsd: rate, minorFactor: minor, providerSupported: draft.providerSupported, active: draft.active }),
        });
        pushToast(`${code} rate saved.`, 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Currency save failed.');
      }
    });
  };

  const saveMinChargeRule = async () => {
    setFormError(null);
    const usd = Number(minChargeRule);
    if (!Number.isFinite(usd) || usd < 0) return fail('Minimum charge must be a non-negative USD amount.');
    const existing = (data?.pricingRules ?? []).find((r) => r.scope === 'pricing' && r.ruleKey === 'minimum_charge_usd');
    const ruleId = existing?.id ?? 'min_charge';
    await runAction('pricing-rule', async () => {
      try {
        await mutate(`/api/v1/platform/commercial/pricing-rules/${encodeURIComponent(ruleId)}`, {
          method: 'PUT',
          body: JSON.stringify({ scope: 'pricing', ruleKey: 'minimum_charge_usd', value: { usd }, active: true }),
        });
        pushToast('Pricing rule saved.', 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Pricing rule save failed.');
      }
    });
  };

  // ---------------------------------------------------------------------------
  // Credits
  // ---------------------------------------------------------------------------
  const submitGrant = async () => {
    setFormError(null);
    if (!grant.organizationId.trim()) return fail('Enter the organization ID that should receive the grant.');
    if (!isPositiveInteger(grant.amount)) return fail('Grant amount must be a whole number of credits greater than 0.');
    if (grant.reason.trim().length < 3) return fail('Enter a reason of at least 3 characters for the credit grant.');
    const expiresAt = grant.expiresAt ? toIso(grant.expiresAt) : null;
    if (grant.expiresAt && !expiresAt) return fail('Enter a valid expiry date or leave it blank.');
    await runAction('grant', async () => {
      try {
        await mutate('/api/v1/platform/commercial/credit-grants', {
          method: 'POST',
          body: JSON.stringify({
            organizationId: grant.organizationId.trim(),
            category: grant.category,
            amount: Number(grant.amount),
            reason: grant.reason.trim(),
            expiresAt,
            idempotencyKey: `admin-grant:${grant.organizationId.trim()}:${crypto.randomUUID()}`,
          }),
        });
        pushToast('Credits granted.', 'ok');
        setGrant({ organizationId: '', category: 'granted', amount: '100', reason: '', expiresAt: '' });
        await load();
      } catch (err) {
        reportError(err, 'Credit grant failed.');
      }
    });
  };

  // ---------------------------------------------------------------------------
  // Tax & coupons
  // ---------------------------------------------------------------------------
  const submitTax = async () => {
    setFormError(null);
    const countryCode = tax.countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) return fail('Country code must be a two-letter code such as NG or US.');
    if (tax.taxName.trim().length < 2) return fail('Enter a tax name (at least 2 characters).');
    const ratePercent = Number(tax.ratePercent);
    if (!Number.isFinite(ratePercent) || ratePercent < 0 || ratePercent > 100) return fail('Tax rate must be a number between 0 and 100.');
    const id = tax.id || `tax_${countryCode.toLowerCase()}_${tax.region.trim().toLowerCase() || 'default'}`;
    await runAction('tax', async () => {
      try {
        await mutate(`/api/v1/platform/commercial/tax/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify({
            countryCode,
            region: tax.region.trim(),
            taxName: tax.taxName.trim(),
            ratePercent,
            inclusive: tax.inclusive === 'true',
            active: true,
          }),
        });
        pushToast('Tax configuration saved.', 'ok');
        setTax({ id: '', countryCode: 'NG', region: '', taxName: 'VAT', ratePercent: '7.5', inclusive: 'false' });
        await load();
      } catch (err) {
        reportError(err, 'Tax save failed.');
      }
    });
  };

  const submitCoupon = async () => {
    setFormError(null);
    const code = coupon.code.trim().toUpperCase();
    if (code.length < 3) return fail('Coupon code must be at least 3 characters.');
    if (coupon.description.trim().length < 3) return fail('Coupon description must be at least 3 characters.');
    const discount = Number(coupon.discountPercent);
    if (!Number.isInteger(discount) || discount < 1 || discount > 90) return fail('Discount must be a whole number between 1 and 90.');
    const maxRedemptions = Number(coupon.maxRedemptions);
    if (!Number.isInteger(maxRedemptions) || maxRedemptions < 1) return fail('Max redemptions must be a whole number of at least 1.');
    await runAction('coupon', async () => {
      try {
        await mutate('/api/v1/platform/commercial/coupons', {
          method: 'POST',
          body: JSON.stringify({ code, description: coupon.description.trim(), discountPercent: discount, maxRedemptions }),
        });
        pushToast('Coupon created.', 'ok');
        setCoupon({ code: '', description: '', discountPercent: '10', maxRedemptions: '100' });
        await load();
      } catch (err) {
        reportError(err, 'Coupon creation failed.');
      }
    });
  };

  // ---------------------------------------------------------------------------
  // Enterprise contracts
  // ---------------------------------------------------------------------------
  const submitContract = async () => {
    setFormError(null);
    if (!contract.organizationId.trim()) return fail('Enter the organization ID for this enterprise contract.');
    const startAt = toIso(contract.startAt);
    const endAt = toIso(contract.endAt);
    if (!startAt || !endAt) return fail('Enter both a contract start and end date.');
    if (new Date(endAt).getTime() <= new Date(startAt).getTime()) return fail('Contract end must be after its start.');
    if (!isNonNegativeInteger(contract.customPriceMinor)) return fail('Custom price must be a whole number of minor units (0 or more).');
    const terms = Number(contract.paymentTermsDays);
    if (!Number.isInteger(terms) || terms < 0 || terms > 180) return fail('Payment terms must be a whole number of days between 0 and 180.');
    if (!/^[A-Za-z]{3}$/.test(contract.currency.trim())) return fail('Currency must be a three-letter code.');
    let features: unknown;
    try {
      features = JSON.parse(contract.featuresJson || '[]');
    } catch {
      fail('Entitlement overrides must be valid JSON, for example [{"featureKey":"ai_tasks","limitValue":5000}].');
      return;
    }
    if (!Array.isArray(features)) {
      fail('Entitlement overrides must be a JSON array.');
      return;
    }
    await runAction('contract', async () => {
      try {
        await mutate('/api/v1/platform/commercial/contracts', {
          method: 'POST',
          body: JSON.stringify({
            organizationId: contract.organizationId.trim(),
            startAt,
            endAt,
            billingCycle: contract.billingCycle,
            currency: contract.currency.trim().toUpperCase(),
            customPriceMinor: Number(contract.customPriceMinor),
            paymentTermsDays: terms,
            purchaseOrderRef: contract.purchaseOrderRef.trim(),
            activate: contract.activate,
            features,
          }),
        });
        pushToast(contract.activate ? 'Enterprise contract activated.' : 'Enterprise contract draft created.', 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Enterprise contract failed.');
      }
    });
  };

  const updateContractStatus = async (id: string, status: string) => {
    await runAction(`contract:${id}:${status}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/contracts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) });
        pushToast(`Contract marked ${status}.`, 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Contract update failed.');
      }
    });
  };

  // ---------------------------------------------------------------------------
  // Partners
  // ---------------------------------------------------------------------------
  const submitPartner = async () => {
    setFormError(null);
    if (partner.name.trim().length < 2) return fail('Partner name must be at least 2 characters.');
    const commission = Number(partner.commissionPercent);
    if (!Number.isInteger(commission) || commission < 0 || commission > 80) return fail('Commission must be a whole number between 0 and 80.');
    if (partner.payoutTerms.trim().length > 240) return fail('Payout terms must be 240 characters or fewer.');
    await runAction('partner', async () => {
      try {
        await mutate('/api/v1/platform/commercial/partners', {
          method: 'POST',
          body: JSON.stringify({ name: partner.name.trim(), type: partner.type, commissionPercent: commission, payoutTerms: partner.payoutTerms.trim() }),
        });
        pushToast('Partner created.', 'ok');
        setPartner({ ...partner, name: '', payoutTerms: '' });
        await load();
      } catch (err) {
        reportError(err, 'Partner creation failed.');
      }
    });
  };

  // ---------------------------------------------------------------------------
  // Marketplace
  // ---------------------------------------------------------------------------
  const submitListing = async () => {
    setFormError(null);
    if (listing.providerKey.trim().length < 2) return fail('Provider key must be at least 2 characters.');
    if (listing.name.trim().length < 2) return fail('Listing name must be at least 2 characters.');
    if (listing.description.length > 1000) return fail('Description must be 1000 characters or fewer.');
    if (!isPositiveInteger(listing.priceMinor)) return fail('Marketplace listings require a positive price in minor units.');
    if (!CURRENCY_OPTIONS.includes(listing.currency)) return fail('Choose a supported currency.');
    if (listing.fulfilmentMode === 'entitlement' && !(listing.fulfilmentFeatureKey in PLAN_FEATURE_MIN_PLAN)) {
      return fail('Choose a known plan feature for automatic fulfilment.');
    }
    if (listing.fulfilmentMode === 'connector' && !/^[a-z0-9][a-z0-9_-]{1,63}$/.test(listing.fulfilmentAdapterKey.trim())) {
      return fail('Enter a valid connector adapter key (2–64 chars: lowercase letters, digits, _ or -). It must match an adapter registered by the deployment.');
    }
    await runAction('listing', async () => {
      try {
        // Listings created here are always pending; approval is a separate step.
        await mutate('/api/v1/platform/commercial/marketplace/listings', {
          method: 'POST',
          body: JSON.stringify({
            providerKey: listing.providerKey.trim(),
            name: listing.name.trim(),
            description: listing.description.trim(),
            pricingModel: listing.pricingModel,
            priceMinor: Number(listing.priceMinor),
            currency: listing.currency,
            fulfilmentMode: listing.fulfilmentMode,
            ...(listing.fulfilmentMode === 'entitlement' ? { fulfilmentFeatureKey: listing.fulfilmentFeatureKey } : {}),
            ...(listing.fulfilmentMode === 'connector' ? { fulfilmentAdapterKey: listing.fulfilmentAdapterKey.trim() } : {}),
          }),
        });
        pushToast('Marketplace listing created as pending. Approve it to make it purchasable.', 'ok');
        setListing({ ...listing, providerKey: '', name: '', description: '', priceMinor: '0', fulfilmentAdapterKey: '' });
        await load();
      } catch (err) {
        reportError(err, 'Listing creation failed.');
      }
    });
  };

  const approveListing = async (id: string) => {
    await runAction(`listing:${id}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/marketplace/listings/${encodeURIComponent(id)}/approve`, { method: 'POST' });
        pushToast('Marketplace listing approved.', 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Listing approval failed.');
      }
    });
  };

  const updateMarketplacePurchase = async (id: string, status: string) => {
    await runAction(`purchase:${id}:${status}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/marketplace/purchases/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) });
        pushToast(`Marketplace purchase marked ${status}.`, 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Marketplace update failed.');
      }
    });
  };

  // ---------------------------------------------------------------------------
  // Lifecycle & acquisition costs
  // ---------------------------------------------------------------------------
  const submitAcquisition = async () => {
    setFormError(null);
    if (acqForm.channel.trim().length < 2) return fail('Channel must be at least 2 characters.');
    if (!isPositiveInteger(acqForm.amountMinor)) return fail('Acquisition cost must be a whole number of minor units greater than 0.');
    if (!/^[A-Za-z]{3}$/.test(acqForm.currency.trim())) return fail('Currency must be a three-letter code.');
    const periodStart = toIso(acqForm.periodStart);
    const periodEnd = toIso(acqForm.periodEnd);
    if (!periodStart || !periodEnd) return fail('Enter both a period start and period end.');
    if (new Date(periodEnd).getTime() < new Date(periodStart).getTime()) return fail('Acquisition cost period end must not be before its start.');
    await runAction('acquisition', async () => {
      try {
        await mutate('/api/v1/platform/commercial/acquisition-costs', {
          method: 'POST',
          body: JSON.stringify({
            organizationId: acqForm.organizationId.trim() || null,
            channel: acqForm.channel.trim(),
            campaign: acqForm.campaign.trim(),
            amountMinor: Number(acqForm.amountMinor),
            currency: acqForm.currency.trim().toUpperCase(),
            periodStart,
            periodEnd,
          }),
        });
        pushToast('Acquisition cost recorded.', 'ok');
        setAcqForm({ channel: '', campaign: '', amountMinor: '0', currency: 'USD', organizationId: '', periodStart: '', periodEnd: '' });
        await load();
      } catch (err) {
        reportError(err, 'Acquisition cost failed.');
      }
    });
  };

  const submitCampaign = async () => {
    setFormError(null);
    if (campaignForm.name.trim().length < 2) return fail('Campaign name must be at least 2 characters.');
    if (campaignForm.title.trim().length < 2) return fail('Notification title must be at least 2 characters.');
    if (campaignForm.body.trim().length < 2) return fail('Notification body must be at least 2 characters.');
    if (campaignForm.body.length > 2000) return fail('Notification body must be 2000 characters or fewer.');
    if (!isSafeActionUrl(campaignForm.actionUrl.trim())) return fail('Action URL must be a site-relative path such as /org/billing or an https URL.');
    await runAction('campaign', async () => {
      try {
        await mutate('/api/v1/platform/commercial/lifecycle-campaigns', {
          method: 'POST',
          body: JSON.stringify({
            name: campaignForm.name.trim(),
            trigger: campaignForm.trigger,
            active: campaignForm.active,
            config: { title: campaignForm.title.trim(), body: campaignForm.body.trim(), actionUrl: campaignForm.actionUrl.trim() || undefined },
          }),
        });
        pushToast(campaignForm.active ? 'Lifecycle campaign created and active.' : 'Lifecycle campaign created as inactive.', 'ok');
        setCampaignForm({ name: '', trigger: 'past_due', active: false, title: '', body: '', actionUrl: '/org/billing' });
        await load();
      } catch (err) {
        reportError(err, 'Campaign creation failed.');
      }
    });
  };

  const setCampaignActive = async (id: string, active: boolean) => {
    await runAction(`campaign:${id}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/lifecycle-campaigns/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ active }) });
        pushToast(active ? 'Campaign activated.' : 'Campaign paused.', 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Unable to update campaign.');
      }
    });
  };

  // ---------------------------------------------------------------------------
  // Procurement
  // ---------------------------------------------------------------------------
  const procOrg = () => procForm.organizationId.trim();

  const submitCostCenter = async () => {
    setFormError(null);
    if (!procOrg()) return fail('Enter the organization ID for this procurement record.');
    if (procForm.costCenterName.trim().length < 2) return fail('Cost center name must be at least 2 characters.');
    if (!isNonNegativeInteger(procForm.budgetMinor)) return fail('Budget must be a whole number of minor units (0 or more).');
    await runAction('cost-center', async () => {
      try {
        await mutate('/api/v1/platform/commercial/cost-centers', {
          method: 'POST',
          body: JSON.stringify({ organizationId: procOrg(), name: procForm.costCenterName.trim(), budgetMinor: Number(procForm.budgetMinor), currency: 'USD' }),
        });
        pushToast('Cost center created.', 'ok');
        setProcForm({ ...procForm, costCenterName: '', budgetMinor: '0' });
        await load();
      } catch (err) {
        reportError(err, 'Cost center failed.');
      }
    });
  };

  const submitProcurementApproval = async () => {
    setFormError(null);
    if (!procOrg()) return fail('Enter the organization ID for this procurement record.');
    if (!isPositiveInteger(procForm.approvalAmount)) return fail('Approval amount must be a whole number of minor units greater than 0.');
    if (procForm.approvalReason.trim().length < 2) return fail('Enter a reason of at least 2 characters for the spending approval.');
    await runAction('proc-approval', async () => {
      try {
        await mutate('/api/v1/platform/commercial/spending-approvals', {
          method: 'POST',
          body: JSON.stringify({
            organizationId: procOrg(),
            costCenterId: procForm.approvalCostCenterId || null,
            amountMinor: Number(procForm.approvalAmount),
            currency: 'USD',
            reason: procForm.approvalReason.trim(),
          }),
        });
        pushToast('Spending approval created as pending.', 'ok');
        setProcForm({ ...procForm, approvalAmount: '100', approvalReason: '', approvalCostCenterId: '' });
        await load();
      } catch (err) {
        reportError(err, 'Spending approval failed.');
      }
    });
  };

  const updateSpendingApproval = async (id: string, status: 'approved' | 'rejected') => {
    await runAction(`approval:${id}:${status}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/spending-approvals/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) });
        pushToast(`Spending approval ${status}.`, 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Unable to update spending approval.');
      }
    });
  };

  const submitPurchaseOrder = async () => {
    setFormError(null);
    if (!procOrg()) return fail('Enter the organization ID for this procurement record.');
    if (!procForm.poNumber.trim()) return fail('Enter a purchase order number.');
    if (!isPositiveInteger(procForm.poAmount)) return fail('Purchase order amount must be a whole number of minor units greater than 0.');
    await runAction('po', async () => {
      try {
        await mutate('/api/v1/platform/commercial/purchase-orders', {
          method: 'POST',
          body: JSON.stringify({ organizationId: procOrg(), poNumber: procForm.poNumber.trim(), amountMinor: Number(procForm.poAmount), currency: 'USD' }),
        });
        pushToast('Purchase order created as received.', 'ok');
        setProcForm({ ...procForm, poNumber: '', poAmount: '0' });
        await load();
      } catch (err) {
        reportError(err, 'Purchase order failed.');
      }
    });
  };

  const updatePurchaseOrderStatus = async (id: string, status: string) => {
    await runAction(`po:${id}:${status}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/purchase-orders/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) });
        pushToast(`Purchase order marked ${status}.`, 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Unable to update purchase order.');
      }
    });
  };

  const submitWorkspaceLicense = async () => {
    setFormError(null);
    if (!procOrg()) return fail('Enter the organization ID for this procurement record.');
    if (!isPositiveInteger(procForm.seats)) return fail('Workspace seats must be a whole number greater than 0.');
    if (!isNonNegativeInteger(procForm.licensePrice)) return fail('License price must be a whole number of minor units (0 or more).');
    await runAction('workspace-license', async () => {
      try {
        await mutate('/api/v1/platform/commercial/workspace-licenses', {
          method: 'POST',
          body: JSON.stringify({
            organizationId: procOrg(),
            parentOrganizationId: procForm.parentOrganizationId.trim() || procOrg(),
            seats: Number(procForm.seats),
            priceMinor: Number(procForm.licensePrice),
            currency: 'USD',
          }),
        });
        pushToast('Workspace license created as active.', 'ok');
        setProcForm({ ...procForm, seats: '1', licensePrice: '0' });
        await load();
      } catch (err) {
        reportError(err, 'Workspace license failed.');
      }
    });
  };

  const updateWorkspaceLicenseStatus = async (id: string, status: string) => {
    await runAction(`workspace-license:${id}:${status}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/workspace-licenses/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) });
        pushToast(`Workspace license marked ${status}.`, 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Unable to update workspace license.');
      }
    });
  };

  const submitWhiteLabel = async () => {
    setFormError(null);
    if (!procOrg()) return fail('Enter the organization ID for this procurement record.');
    if (procForm.brandName.trim().length < 2) return fail('White-label brand name must be at least 2 characters.');
    if (!isNonNegativeInteger(procForm.annualFee)) return fail('Annual fee must be a whole number of minor units (0 or more).');
    await runAction('white-label', async () => {
      try {
        await mutate('/api/v1/platform/commercial/white-label-licenses', {
          method: 'POST',
          body: JSON.stringify({ organizationId: procOrg(), brandName: procForm.brandName.trim(), annualFeeMinor: Number(procForm.annualFee), currency: 'USD' }),
        });
        pushToast('White-label license created as pending. Activate it to grant the license.', 'ok');
        setProcForm({ ...procForm, brandName: '', annualFee: '0' });
        await load();
      } catch (err) {
        reportError(err, 'White-label license failed.');
      }
    });
  };

  const updateWhiteLabelStatus = async (id: string, status: string) => {
    await runAction(`white-label:${id}:${status}`, async () => {
      try {
        await mutate(`/api/v1/platform/commercial/white-label-licenses/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) });
        pushToast(`White-label license marked ${status}.`, 'ok');
        await load();
      } catch (err) {
        reportError(err, 'Unable to update white-label license.');
      }
    });
  };

  // ---------------------------------------------------------------------------
  // Refunds
  // ---------------------------------------------------------------------------
  const openRefund = (invoice: Overview['invoices'][number]) => {
    setRefundTarget({ invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, organizationId: invoice.organizationId, currency: invoice.currency, amountMinor: invoice.amountMinor });
    setRefundForm({ amountMinor: '', reason: '', mfaCode: '' });
    setRefundIdempotencyKey(`admin-refund:${invoice.id}:${crypto.randomUUID()}`);
    setRefundError(null);
  };

  const submitRefund = async () => {
    if (!refundTarget || refundBusy) return;
    setRefundError(null);
    if (refundForm.reason.trim().length < 3) {
      setRefundError('Enter a refund reason of at least 3 characters.');
      return;
    }
    if (refundForm.amountMinor.trim() && !isPositiveInteger(refundForm.amountMinor)) {
      setRefundError('Refund amount must be a whole number of minor units greater than 0, or blank for the full invoice.');
      return;
    }
    if (refundForm.amountMinor.trim() && Number(refundForm.amountMinor) > refundTarget.amountMinor) {
      setRefundError(`Refund amount cannot exceed the invoice total (${formatCurrencyMinor(refundTarget.amountMinor, refundTarget.currency)}).`);
      return;
    }
    if (!/^\d{6,8}$/.test(refundForm.mfaCode.trim())) {
      setRefundError('Enter the current 6–8 digit authenticator code to authorize this refund.');
      return;
    }
    setRefundBusy(true);
    try {
      const res = await mutate<{ ok?: boolean; message?: string }>(
        `/api/v1/platform/commercial/invoices/${encodeURIComponent(refundTarget.invoiceId)}/refund`,
        {
          method: 'POST',
          body: JSON.stringify({
            reason: refundForm.reason.trim(),
            ...(refundForm.amountMinor.trim() ? { amountMinor: Number(refundForm.amountMinor) } : {}),
            // Keep the same key across MFA/network retries of this intent. A new
            // key is created when the dialog opens or the amount/reason changes.
            idempotencyKey: refundIdempotencyKey,
          }),
        },
        refundForm.mfaCode.trim(),
      );
      pushToast(res.message || 'Refund requested.', 'ok');
      setRefundTarget(null);
      await load();
    } catch (err) {
      setRefundError(describeCommercialError(err, 'Unable to request refund.'));
    } finally {
      setRefundBusy(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Credit notes (operator-issued; standard or goodwill allocation policy)
  // ---------------------------------------------------------------------------
  const openCreditNote = (invoice: Overview['invoices'][number]) => {
    setCreditNoteTarget({ invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, organizationId: invoice.organizationId, currency: invoice.currency, amountMinor: invoice.amountMinor });
    setCreditNoteForm({ amountMinor: '', reason: '', allocationPolicy: 'standard', mfaCode: '' });
    setCreditNoteIdempotencyKey(`admin-credit-note:${invoice.id}:${crypto.randomUUID()}`);
    setCreditNoteError(null);
  };

  const submitCreditNote = async () => {
    if (!creditNoteTarget || creditNoteBusy) return;
    setCreditNoteError(null);
    if (!isPositiveInteger(creditNoteForm.amountMinor)) {
      setCreditNoteError('Enter the credit-note amount as a whole number of minor units greater than 0.');
      return;
    }
    if (Number(creditNoteForm.amountMinor) > creditNoteTarget.amountMinor) {
      setCreditNoteError(`Credit-note amount cannot exceed the invoice total (${formatCurrencyMinor(creditNoteTarget.amountMinor, creditNoteTarget.currency)}).`);
      return;
    }
    if (creditNoteForm.reason.trim().length < 3) {
      setCreditNoteError('Enter a credit-note reason of at least 3 characters.');
      return;
    }
    if (!/^\d{6,8}$/.test(creditNoteForm.mfaCode.trim())) {
      setCreditNoteError('Enter the current 6–8 digit authenticator code to authorize this credit note.');
      return;
    }
    setCreditNoteBusy(true);
    try {
      const res = await mutate<{ creditNote?: { id: string; number: string } }>(
        `/api/v1/platform/commercial/invoices/${encodeURIComponent(creditNoteTarget.invoiceId)}/credit-notes`,
        {
          method: 'POST',
          body: JSON.stringify({
            amountMinor: Number(creditNoteForm.amountMinor),
            reason: creditNoteForm.reason.trim(),
            allocationPolicy: creditNoteForm.allocationPolicy,
            // Keep the same key across MFA/network retries of this intent. A new
            // key is created when the dialog opens or amount/reason/policy changes.
            sourceRef: creditNoteIdempotencyKey,
          }),
        },
        creditNoteForm.mfaCode.trim(),
      );
      pushToast(res.creditNote ? `Credit note ${res.creditNote.number} issued.` : 'Credit note issued.', 'ok');
      setCreditNoteTarget(null);
      await load();
    } catch (err) {
      setCreditNoteError(describeCommercialError(err, 'Unable to issue credit note.'));
    } finally {
      setCreditNoteBusy(false);
    }
  };

  const openFinanceRequest = (adjustment: Overview['adjustments'][number]) => {
    setFinanceTarget({
      adjustmentId: adjustment.id,
      organizationId: adjustment.organizationId,
      amountMinor: adjustment.amountMinor,
      currency: adjustment.currency,
    });
    setFinanceForm({
      action: 'release_reservation',
      providerObjectId: '',
      evidenceRef: '',
      reason: '',
      idempotencyKey: `finance-resolution:${adjustment.id}:${crypto.randomUUID()}`,
    });
    setFinanceError(null);
  };

  const updateFinanceIntent = (patch: Partial<Pick<typeof financeForm, 'action' | 'providerObjectId' | 'evidenceRef' | 'reason'>>) => {
    if (!financeTarget) return;
    setFinanceForm((previous) => ({
      ...previous,
      ...patch,
      // A changed request is a new intent. MFA/network retries of the same
      // fields reuse the key and therefore cannot create a second request.
      idempotencyKey: `finance-resolution:${financeTarget.adjustmentId}:${crypto.randomUUID()}`,
    }));
  };

  const submitFinanceRequest = async () => {
    if (!financeTarget || financeBusy) return;
    setFinanceError(null);
    if (financeForm.evidenceRef.trim().length < 3 || financeForm.reason.trim().length < 3) {
      setFinanceError('Provide the provider evidence reference and the reason for this resolution.');
      return;
    }
    if (financeForm.action === 'confirm_refund' && !financeForm.providerObjectId.trim()) {
      setFinanceError('Enter the provider refund object id shown in the provider dashboard or settlement statement.');
      return;
    }
    if (!mfaReady) {
      setFinanceError('Enter the current 6–8 digit authenticator code at the top of the page first.');
      return;
    }
    setFinanceBusy(true);
    try {
      await mutate('/api/v1/platform/commercial/finance-resolutions', {
        method: 'POST',
        body: JSON.stringify({
          billingAdjustmentId: financeTarget.adjustmentId,
          action: financeForm.action,
          ...(financeForm.action === 'confirm_refund' ? { providerObjectId: financeForm.providerObjectId.trim() } : {}),
          evidenceRef: financeForm.evidenceRef.trim(),
          reason: financeForm.reason.trim(),
          idempotencyKey: financeForm.idempotencyKey,
        }),
      }, mfaCode.trim());
      pushToast('Finance resolution requested. A different platform administrator must decide it.', 'ok');
      setFinanceTarget(null);
      await load();
    } catch (err) {
      setFinanceError(describeCommercialError(err, 'Unable to request finance resolution.'));
    } finally {
      setFinanceBusy(false);
    }
  };

  const submitResolutionDecision = async () => {
    if (!resolutionTarget || resolutionBusy) return;
    setResolutionError(null);
    if (resolutionNote.trim().length < 3) {
      setResolutionError('Record the verification note for this decision.');
      return;
    }
    if (!mfaReady) {
      setResolutionError('Enter the current 6–8 digit authenticator code at the top of the page first.');
      return;
    }
    setResolutionBusy(true);
    try {
      const result = await mutate<{ revokedAfterFullRecovery?: boolean }>(
        `/api/v1/platform/commercial/finance-resolutions/${encodeURIComponent(resolutionTarget.id)}/decision`,
        { method: 'POST', body: JSON.stringify({ decision: resolutionTarget.decision, note: resolutionNote.trim() }) },
        mfaCode.trim(),
      );
      pushToast(
        result.revokedAfterFullRecovery
          ? 'Resolution approved and the full-recovery access change was applied.'
          : `Resolution ${resolutionTarget.decision === 'approve' ? 'approved' : 'rejected'}.`,
        'ok',
      );
      setResolutionTarget(null);
      await load();
    } catch (err) {
      setResolutionError(describeCommercialError(err, 'Unable to decide finance resolution.'));
    } finally {
      setResolutionBusy(false);
    }
  };

  const submitTopupResolution = async () => {
    if (!topupTarget || topupBusy) return;
    setTopupError(null);
    if (topupEvidence.trim().length < 3 || topupNote.trim().length < 3) {
      setTopupError('Enter the provider evidence reference and a resolution note.');
      return;
    }
    if (topupTarget.action === 'confirm_succeeded' && topupFee.trim() && (!/^\d+$/.test(topupFee.trim()) || Number(topupFee.trim()) > topupTarget.amountMinor)) {
      setTopupError('Provider fee must be a whole number of minor units between 0 and the charged amount, or left blank if unknown.');
      return;
    }
    if (!mfaReady) {
      setTopupError('Enter the current 6–8 digit authenticator code at the top of the page first.');
      return;
    }
    setTopupBusy(true);
    try {
      await mutate(`/api/v1/platform/commercial/auto-topup/attempts/${encodeURIComponent(topupTarget.id)}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          action: topupTarget.action,
          evidenceRef: topupEvidence.trim(),
          note: topupNote.trim(),
          ...(topupTarget.action === 'confirm_succeeded' && topupFee.trim() ? { providerFeeMinor: Number(topupFee.trim()) } : {}),
        }),
      }, mfaCode.trim());
      pushToast(topupTarget.action === 'confirm_succeeded' ? 'Confirmed auto top-up charge settled and credits granted.' : 'Attempt recorded as failed; no credits granted.', 'ok');
      setTopupTarget(null);
      await load();
    } catch (err) {
      setTopupError(describeCommercialError(err, 'Unable to resolve auto top-up attempt.'));
    } finally {
      setTopupBusy(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <Alert tone="danger" title="Commercial operations unavailable">
        <p>{error || 'Unable to load.'}</p>
        <Button size="sm" variant="secondary" className="mt-2" onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" /> Try again
        </Button>
      </Alert>
    );
  }

  const activeSubs = data.subscriptions.filter((s) => s.status === 'active');
  const mrr = activeSubs.reduce((sum, s) => sum + Number(s.monthlyPriceUsd || 0), 0);
  const outstanding = data.invoices
    .filter((i) => i.status !== 'paid' && i.status !== 'void')
    .reduce((sum, i) => sum + toUsdMinor(Number(i.amountMinor), i.currency), 0);
  const creditLiability = data.wallets.reduce((sum, w) => sum + w.purchasedBalance + w.promotionalBalance + w.grantedBalance, 0);
  const pendingApprovals = (data.spendingApprovals ?? []).filter((a) => a.status === 'pending');
  const pendingListings = (data.marketplaceListings ?? []).filter((l) => l.status === 'pending');
  const pendingWhiteLabel = (data.whiteLabelLicenses ?? []).filter((l) => l.status === 'pending');
  const draftContracts = (data.enterpriseContracts ?? []).filter((c) => c.status === 'draft');
  const currentActorId = data.actor?.id ?? null;
  const mfaReady = /^\d{6,8}$/.test(mfaCode.trim());
  const fixedRule = (data.pricingRules ?? []).find((r) => r.scope === 'pricing' && r.ruleKey === 'minimum_charge_usd');
  const analyticsTiles: Array<[string, string, 'usd' | 'number']> = [
    ['MRR USD', 'mrrUsd', 'number'], ['ARR USD', 'arrUsd', 'number'], ['Active subscriptions', 'activeSubscriptions', 'number'], ['Churned subscriptions', 'churnedSubscriptions', 'number'],
    ['Active customer organisations', 'activeCustomerOrganizations', 'number'], ['ARPA (USD)', 'arpaUsdMinor', 'usd'],
    ['Collected (USD)', 'collectedUsdMinor', 'usd'], ['Outstanding (USD)', 'outstandingUsdMinor', 'usd'], ['Refunded (USD)', 'refundedUsdMinor', 'usd'], ['Total AI cost USD', 'totalAiCostUsd', 'number'], ['AI cost last 30 days USD', 'aiCostUsdLast30Days', 'number'],
    ['Acquisition cost (USD)', 'acquisitionCostUsdMinor', 'usd'], ['CAC (USD)', 'cacUsdMinor', 'usd'], ['LTV (USD)', 'ltvMinor', 'usd'], ['Active add-ons', 'addonCount', 'number'], ['Enterprise contract value (USD)', 'enterpriseContractValueUsdMinor', 'usd'],
    ['Partner commission accrued (USD)', 'partnerCommissionAccruedUsdMinor', 'usd'], ['Credit liability (credits)', 'creditLiability', 'number'], ['Dunning scheduled', 'dunningScheduled', 'number'], ['Marketplace purchases', 'marketplacePurchaseCount', 'number'],
    ['Net revenue retention %', 'nrrPercent', 'number'], ['Gross revenue retention %', 'grrPercent', 'number'],
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Platform Operations"
        title="Commercial Control Centre"
        description="Plans, subscriptions, invoices, credits, tax, dunning, webhooks and the financial ledger."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link to="/platform/tenants" className={LINK_BUTTON_SECONDARY}><ArrowLeft className="h-3.5 w-3.5" /> Tenants</Link>
            <Button size="sm" variant="secondary" onClick={() => void load()} loading={loading}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>
          </div>
        }
      />

      <Surface className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="flex items-center gap-2 text-sm font-semibold text-ink"><KeyRound className="h-4 w-4 text-accent" aria-hidden="true" /> MFA step-up</p>
          <p className="max-w-2xl text-xs leading-relaxed text-ink-muted">
            Every change on this console sends your current 6–8 digit authenticator code as an MFA step-up header. The code is
            never stored and is only attached to requests from this page. If you have not enrolled an authenticator yet, the
            server will ask you to enable MFA before financial actions can proceed.
          </p>
        </div>
        <div className="w-full lg:w-64">
          <Field label="MFA step-up code" hint={mfaReady ? 'Code ready — it will be attached to your next change.' : 'Enter the current 6–8 digit code from your authenticator app.'}>
            <Input
              value={mfaCode}
              onChange={(e) => { setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 8)); setMfaNotice(null); }}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              placeholder="6–8 digit code"
              aria-label="MFA step-up code"
            />
          </Field>
        </div>
      </Surface>

      {mfaNotice && (
        <Alert tone="warn" title="MFA step-up required">
          <p>{mfaNotice}</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => setMfaNotice(null)}>Dismiss</Button>
        </Alert>
      )}

      {formError && (
        <Alert tone="danger" title="Action not completed">
          <p>{formError}</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => setFormError(null)}>Dismiss</Button>
        </Alert>
      )}

      <nav aria-label="Commercial sections" className="flex flex-wrap gap-2">
        {TABS.map((tab) => (
          <Link
            key={tab.key}
            to={`/platform/commercial/${tab.key}`}
            aria-current={section === tab.key ? 'page' : undefined}
            className={clsx(NAV_BUTTON_BASE, section === tab.key ? 'bg-accent text-accent-ink' : 'border border-line-strong bg-surface text-ink hover:bg-surface-hover')}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      {section === 'overview' && (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Surface><p className="text-xs text-ink-muted">Active subscriptions</p><p className="font-mono text-2xl break-words">{activeSubs.length}</p></Surface>
            <Surface><p className="text-xs text-ink-muted">Monthly recurring revenue</p><p className="font-mono text-2xl break-words">${mrr.toLocaleString()}</p></Surface>
            <Surface><p className="text-xs text-ink-muted">Outstanding invoices</p><p className="font-mono text-2xl break-words">{formatCurrencyMinor(outstanding, 'USD')}</p></Surface>
            <Surface><p className="text-xs text-ink-muted">Credit liability</p><p className="font-mono text-2xl break-words">{creditLiability.toLocaleString()}</p></Surface>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Surface className="space-y-3">
              <h2 className="text-sm font-semibold text-ink">Needs attention</h2>
              <div className="grid gap-2 text-xs sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded-[4px] border border-line bg-surface-muted/50 px-3 py-2"><span>Spending approvals pending</span><span className="font-mono">{pendingApprovals.length}</span></div>
                <div className="flex items-center justify-between gap-2 rounded-[4px] border border-line bg-surface-muted/50 px-3 py-2"><span>Listings awaiting approval</span><span className="font-mono">{pendingListings.length}</span></div>
                <div className="flex items-center justify-between gap-2 rounded-[4px] border border-line bg-surface-muted/50 px-3 py-2"><span>White-label licenses pending</span><span className="font-mono">{pendingWhiteLabel.length}</span></div>
                <div className="flex items-center justify-between gap-2 rounded-[4px] border border-line bg-surface-muted/50 px-3 py-2"><span>Draft enterprise contracts</span><span className="font-mono">{draftContracts.length}</span></div>
              </div>
              <p className="text-xs text-ink-muted">Pending records can be reviewed in Procurement, Marketplace and Enterprise Contracts.</p>
            </Surface>
            <Surface className="space-y-2">
              <h2 className="text-sm font-semibold text-ink">Provider status</h2>
              <StatusLine tone={data.provider.paystackConfigured ? 'ok' : 'warn'} label={data.provider.paystackConfigured ? `Paystack ${data.provider.paystackMode}` : 'Paystack not configured'} />
              <p className="text-xs text-ink-muted">Provider credentials are environment secrets; this console never displays them.</p>
            </Surface>
          </div>
        </div>
      )}

      {section === 'plans' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Plans</h2>
            {data.plans.length === 0 && <p className="text-xs text-ink-muted">No plans configured.</p>}
            {data.plans.map((p) => (
              <div key={p.key} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span>{p.name} ({p.key})</span>
                <span className="flex flex-wrap items-center gap-2">
                  <span>{p.isPublic ? 'Public' : 'Hidden'} · {p.active ? 'Active' : 'Inactive'}</span>
                  {p.isPublic ? (
                    <Button size="sm" variant="secondary" loading={busy === `plan:${p.key}:public`} onClick={() => setConfirmAction({
                      title: `Hide ${p.name} from the public catalog?`,
                      description: 'New customers will no longer see this plan on pricing or checkout. Existing subscriptions are not changed. You can publish it again later.',
                      confirmLabel: 'Hide plan',
                      run: () => updatePlan(p.key, { isPublic: false }, `plan:${p.key}:public`),
                    })}>Hide</Button>
                  ) : (
                    <Button size="sm" variant="secondary" loading={busy === `plan:${p.key}:public`} onClick={() => void updatePlan(p.key, { isPublic: true }, `plan:${p.key}:public`)}>Publish</Button>
                  )}
                  {p.active ? (
                    <Button size="sm" variant="ghost" loading={busy === `plan:${p.key}:active`} onClick={() => setConfirmAction({
                      title: `Disable ${p.name}?`,
                      description: 'New checkouts for this plan will be rejected while it is inactive. Existing subscriptions are not rewritten, but customers cannot re-subscribe or upgrade into it.',
                      confirmLabel: 'Disable plan',
                      tone: 'danger',
                      run: () => updatePlan(p.key, { active: false }, `plan:${p.key}:active`),
                    })}>Disable</Button>
                  ) : (
                    <Button size="sm" variant="secondary" loading={busy === `plan:${p.key}:active`} onClick={() => void updatePlan(p.key, { active: true }, `plan:${p.key}:active`)}>Enable</Button>
                  )}
                </span>
              </div>
            ))}
            {data.publicPlans && (
              <p className="pt-1 text-[11px] text-ink-muted">
                Public catalog: {data.publicPlans.map((p) => `${p.name}${p.monthlyUsd == null ? ' (custom)' : p.monthlyUsd === 0 ? ' (free)' : ` $${p.monthlyUsd}/mo`}`).join(' · ') || 'none'}
              </p>
            )}
          </Surface>
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Plan versions</h2>
            {data.versions.length === 0 && <p className="text-xs text-ink-muted">No plan versions yet.</p>}
            {data.versions.map((v) => (
              <div key={v.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span>{v.planKey} v{v.version}</span>
                <span>{v.monthlyPriceUsd == null ? 'Custom' : `$${v.monthlyPriceUsd}`} · {v.active ? 'Active' : 'Superseded'}</span>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-3 lg:col-span-2">
            <div>
              <h2 className="text-sm font-semibold text-ink">Create plan version</h2>
              <p className="text-xs text-ink-muted">Immutable versioning for prices, seats, discounts, trials and feature entitlements. Leave features empty to inherit the active version's entitlements. Creating a version supersedes the previous public version immediately.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Plan">
                <Select value={versionForm.planKey} onChange={(e) => selectVersionPlan(e.target.value as PlanKey)}>
                  {PUBLIC_PLAN_KEYS.map((key) => <option key={key} value={key}>{BILLING_PLANS[key].name} ({key})</option>)}
                </Select>
              </Field>
              <Field label="Monthly price USD (blank = custom)">
                <Input value={versionForm.monthlyPriceUsd} onChange={(e) => setVersionForm({ ...versionForm, monthlyPriceUsd: e.target.value })} placeholder="1400" />
              </Field>
              <Field label="Annual discount %"><Input type="number" min={0} max={90} step={1} value={versionForm.annualDiscountPercent} onChange={(e) => setVersionForm({ ...versionForm, annualDiscountPercent: e.target.value })} /></Field>
              <Field label="Trial days"><Input type="number" min={0} max={90} step={1} value={versionForm.trialDays} onChange={(e) => setVersionForm({ ...versionForm, trialDays: e.target.value })} /></Field>
              <Field label="Included seats"><Input type="number" min={1} step={1} value={versionForm.includedSeats} onChange={(e) => setVersionForm({ ...versionForm, includedSeats: e.target.value })} /></Field>
              <Field label="Extra seat USD/month"><Input type="number" min={0} step={1} value={versionForm.extraSeatMonthlyUsd} onChange={(e) => setVersionForm({ ...versionForm, extraSeatMonthlyUsd: e.target.value })} /></Field>
              <Field label="Max extra seats"><Input type="number" min={0} step={1} value={versionForm.maxExtraSeats} onChange={(e) => setVersionForm({ ...versionForm, maxExtraSeats: e.target.value })} /></Field>
              <Field label="Reason (required)"><Input value={versionForm.reason} onChange={(e) => setVersionForm({ ...versionForm, reason: e.target.value })} placeholder="Price refresh" /></Field>
              <Field label="Features JSON (optional)" className="sm:col-span-2 lg:col-span-4">
                <Input value={versionForm.featuresJson} onChange={(e) => setVersionForm({ ...versionForm, featuresJson: e.target.value })} placeholder='[{"featureKey":"ai_tasks","enabled":true,"limitValue":5000,"unit":"tasks/month"}]' />
              </Field>
            </div>
            <Button loading={savingVersion} onClick={() => submitPlanVersion()}>Create plan version</Button>
          </Surface>
        </div>
      )}

      {section === 'addons' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Add-on catalog</h2>
            {(data.addons ?? []).length === 0 && <p className="text-xs text-ink-muted">No add-ons configured.</p>}
            {(data.addons ?? []).map((a) => (
              <div key={a.key} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{a.name} ({a.key}) · ${a.monthlyPriceUsd}/mo · {a.active ? 'Active' : 'Inactive'}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setAddonForm({ key: a.key, name: a.name, description: a.description, monthlyPriceUsd: String(a.monthlyPriceUsd), sortOrder: String(a.sortOrder), active: a.active })}
                  >
                    Edit
                  </Button>
                  {a.active ? (
                    <Button size="sm" variant="secondary" loading={busy === `addon:${a.key}`} onClick={() => setConfirmAction({
                      title: `Deactivate ${a.name}?`,
                      description: 'It will no longer be offered at checkout. Workspaces that already bought the add-on keep their active purchase until it ends.',
                      confirmLabel: 'Deactivate add-on',
                      tone: 'danger',
                      run: () => setAddonActive(a.key, false),
                    })}>Deactivate</Button>
                  ) : (
                    <Button size="sm" variant="secondary" loading={busy === `addon:${a.key}`} onClick={() => void setAddonActive(a.key, true)}>Activate</Button>
                  )}
                </span>
              </div>
            ))}
            <p className="text-xs text-ink-muted">Creating with an existing key updates that add-on. Deactivating hides it from checkout; it does not cancel active purchases.</p>
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Save add-on</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Key" hint="Lowercase letters, digits, underscores."><Input value={addonForm.key} onChange={(e) => setAddonForm({ ...addonForm, key: e.target.value.toLowerCase() })} placeholder="a2a_relay" /></Field>
              <Field label="Name"><Input value={addonForm.name} onChange={(e) => setAddonForm({ ...addonForm, name: e.target.value })} /></Field>
              <Field label="Monthly USD"><Input type="number" min={0} step={1} value={addonForm.monthlyPriceUsd} onChange={(e) => setAddonForm({ ...addonForm, monthlyPriceUsd: e.target.value })} /></Field>
              <Field label="Sort order"><Input type="number" min={0} step={1} value={addonForm.sortOrder} onChange={(e) => setAddonForm({ ...addonForm, sortOrder: e.target.value })} /></Field>
            </div>
            <Field label="Description"><Input value={addonForm.description} onChange={(e) => setAddonForm({ ...addonForm, description: e.target.value })} /></Field>
            <label className="flex items-center gap-2 text-xs text-ink-muted">
              <input type="checkbox" checked={addonForm.active} onChange={(e) => setAddonForm({ ...addonForm, active: e.target.checked })} /> Available at checkout
            </label>
            <Button size="sm" loading={busy === 'addon'} onClick={() => void submitAddon()}>Save add-on</Button>
            <h3 className="pt-2 text-xs font-semibold text-ink">Recent add-on purchases</h3>
            {(data.addOnPurchases ?? []).length === 0 ? <p className="text-xs text-ink-muted">No add-on purchases yet.</p> : (data.addOnPurchases ?? []).map((p) => (
              <div key={p.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0"><span className="min-w-0 break-words">{p.organizationId} · {p.addonKey}</span><StatusLine tone={statusTone(p.status)} label={p.status} /></div>
            ))}
          </Surface>
          <Surface className="space-y-2 lg:col-span-2">
            <h2 className="text-sm font-semibold text-ink">Automatic top-up attempts</h2>
            <p className="text-xs text-ink-muted">An unknown attempt has blocked further automatic charges for that organisation and granted no credits. Verify the charge in the provider dashboard or settlement statement, then resolve it here. Confirming success grants the snapshotted credits and posts the balanced cash/deferred-revenue entry atomically; confirming failure closes the attempt without granting credits.</p>
            {(data.autoTopupAttempts ?? []).length === 0 ? <p className="text-xs text-ink-muted">No automatic top-up attempts.</p> : (data.autoTopupAttempts ?? []).map((a) => (
              <div key={a.id} className="space-y-1 border-b border-line py-2 text-xs last:border-0">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="min-w-0 break-all">{a.status} · {a.organizationId} · {a.reference}</span>
                  <span>{a.credits.toLocaleString()} credits · {formatCurrencyMinor(a.amountMinor, a.currency)}</span>
                </div>
                {a.providerResponse && <p className="break-words text-ink-muted">{a.providerResponse}</p>}
                {a.status === 'unknown' && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button size="sm" variant="secondary" onClick={() => { setTopupTarget({ id: a.id, action: 'confirm_succeeded', organizationId: a.organizationId, reference: a.reference, credits: a.credits, amountMinor: a.amountMinor, currency: a.currency }); setTopupEvidence(''); setTopupNote(''); setTopupFee(''); setTopupError(null); }}>Confirm charge succeeded…</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setTopupTarget({ id: a.id, action: 'confirm_failed', organizationId: a.organizationId, reference: a.reference, credits: a.credits, amountMinor: a.amountMinor, currency: a.currency }); setTopupEvidence(''); setTopupNote(''); setTopupFee(''); setTopupError(null); }}>Confirm charge failed…</Button>
                  </div>
                )}
                {a.resolutionNote && <p className="break-words text-ink-muted">Resolved{a.resolvedByLabel ? ` by ${a.resolvedByLabel}` : ''}: {a.resolutionNote} (evidence {a.evidenceRef})</p>}
              </div>
            ))}
          </Surface>
        </div>
      )}

      {section === 'pricing' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Currency rates</h2>
            <p className="text-xs text-ink-muted">Rates are indicative FX from USD. Inactive currencies are removed from checkout; provider-supported currencies settle directly through Paystack, others settle in USD.</p>
            {(data.currencies ?? []).length === 0 && <p className="text-xs text-ink-muted">No currency rates configured.</p>}
            {(data.currencies ?? []).map((c) => {
              const draft = currencyDrafts[c.currency];
              if (!draft) return null;
              return (
                <div key={c.currency} className="space-y-2 border-b border-line pb-3 last:border-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-sm font-semibold text-ink">{c.currency}</span>
                    <StatusLine tone={c.active ? 'ok' : 'neutral'} label={c.active ? 'Active' : 'Inactive'} />
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Field label={`Rate from USD (${c.currency})`}>
                      <Input
                        type="number"
                        step="any"
                        min={0}
                        value={draft.rateFromUsd}
                        onChange={(e) => setCurrencyDrafts({ ...currencyDrafts, [c.currency]: { ...draft, rateFromUsd: e.target.value } })}
                      />
                    </Field>
                    <Field label={`Minor factor (${c.currency})`}>
                      <Input
                        type="number"
                        min={1}
                        step={1}
                        value={draft.minorFactor}
                        onChange={(e) => setCurrencyDrafts({ ...currencyDrafts, [c.currency]: { ...draft, minorFactor: e.target.value } })}
                      />
                    </Field>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
                    <label className="flex items-center gap-2"><input type="checkbox" checked={draft.providerSupported} onChange={(e) => setCurrencyDrafts({ ...currencyDrafts, [c.currency]: { ...draft, providerSupported: e.target.checked } })} /> Settles directly via Paystack</label>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={draft.active} onChange={(e) => setCurrencyDrafts({ ...currencyDrafts, [c.currency]: { ...draft, active: e.target.checked } })} /> Active at checkout</label>
                    <Button size="sm" variant="secondary" loading={busy === `currency:${c.currency}`} onClick={() => void saveCurrency(c.currency)}>Save {c.currency}</Button>
                  </div>
                </div>
              );
            })}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Minimum charge rule</h2>
            <p className="text-xs text-ink-muted">Checkout floors the order total at this USD amount. {fixedRule ? `Editing rule “${fixedRule.id}”.` : 'No existing rule; saving creates one.'}</p>
            <Field label="Minimum charge USD" error={minChargeRule.trim() && (!Number.isFinite(Number(minChargeRule)) || Number(minChargeRule) < 0) ? 'Enter a non-negative USD amount.' : null}>
              <Input type="number" min={0} step="any" value={minChargeRule} onChange={(e) => setMinChargeRule(e.target.value)} />
            </Field>
            <Button size="sm" loading={busy === 'pricing-rule'} onClick={() => void saveMinChargeRule()}>Save pricing rule</Button>
            {(data.pricingRules ?? []).length > 0 && (
              <div className="space-y-1 pt-2 text-xs text-ink-muted">
                <p className="text-xs font-semibold text-ink">All pricing rules</p>
                {(data.pricingRules ?? []).map((r) => <p key={r.id} className="break-words font-mono text-[11px]">{r.id} · {r.scope}/{r.ruleKey} · {r.active ? 'active' : 'inactive'} · {JSON.stringify(r.value)}</p>)}
              </div>
            )}
          </Surface>
        </div>
      )}

      {section === 'subscriptions' && (
        <Surface className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">Subscriptions</h2>
          {data.subscriptions.length === 0 ? (
            <p className="text-xs text-ink-muted">No subscriptions yet.</p>
          ) : (
            data.subscriptions.map((sub) => (
              <div key={sub.id} className="grid gap-2 border-b border-line py-2 text-xs last:border-0 sm:grid-cols-5">
                <span className="min-w-0 break-all">{sub.organizationId}</span>
                <span>{sub.planName} · {sub.billingCycle}</span>
                <span>${Number(sub.monthlyPriceUsd).toLocaleString()}/mo</span>
                <span>{dateLabel(sub.renewsAt)}</span>
                <StatusLine tone={statusTone(sub.status)} label={sub.status} />
              </div>
            ))
          )}
        </Surface>
      )}

      {section === 'invoices' && (
        <div className="space-y-4">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Invoices</h2>
            {data.invoices.length === 0 && <p className="text-xs text-ink-muted">No invoices yet.</p>}
            {data.invoices.map((inv) => (
              <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{inv.invoiceNumber} · {inv.organizationId} · {formatCurrencyMinor(inv.amountMinor, inv.currency)}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusLine tone={statusTone(inv.status)} label={inv.status} />
                  {inv.status === 'paid' ? (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => openCreditNote(inv)}>Credit note…</Button>
                      <Button size="sm" variant="secondary" onClick={() => openRefund(inv)}>Refund…</Button>
                    </>
                  ) : (
                    <span className="text-ink-muted">Only paid invoices can be refunded or credited</span>
                  )}
                </span>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Refunds and adjustments</h2>
            {data.adjustments.some((a) => a.kind === 'refund' && a.status === 'pending' && /outcome unknown/i.test(a.gatewayResponse)) && (
              <Alert tone="warn" title="Refunds awaiting provider reconciliation">
                A timed-out refund remains reserved and must not be resubmitted with a new request. Verify the provider dashboard or settlement statement, then create a finance resolution below for another administrator to approve.
              </Alert>
            )}
            {data.adjustments.length === 0 ? (
              <p className="text-xs text-ink-muted">No adjustments recorded.</p>
            ) : (
              data.adjustments.map((a) => (
                <div key={a.id} className="space-y-1 border-b border-line py-2 text-xs last:border-0">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="min-w-0 break-words">{a.kind} · {a.organizationId}</span>
                    <span>{formatCurrencyMinor(a.amountMinor, a.currency)} · {a.status}</span>
                  </div>
                  <p className="break-all text-ink-muted">Reference: {a.reference}</p>
                  {a.gatewayResponse && (
                    <p className="break-words text-ink-muted">{a.gatewayResponse}</p>
                  )}
                  {a.kind === 'refund' && a.status === 'pending' && /outcome unknown/i.test(a.gatewayResponse) && (
                    (data.financeResolutions ?? []).some((r) => r.status === 'pending' && r.billingAdjustmentId === a.id) ? (
                      <p className="text-ink-muted">Finance resolution pending another administrator.</p>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={() => openFinanceRequest(a)}>Create resolution request…</Button>
                    )
                  )}
                </div>
              ))
            )}
          </Surface>
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Finance resolutions</h2>
            <p className="text-xs text-ink-muted">
              Requires two different platform administrators and MFA step-up. Creating a request does not change money or access; approval settles the adjustment and, for a full confirmed refund, revokes access.
            </p>
            {(data.financeResolutions ?? []).length === 0 ? (
              <p className="text-xs text-ink-muted">No finance resolution requests yet.</p>
            ) : (
              [...(data.financeResolutions ?? [])].sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending')).map((r) => (
                <div key={r.id} className="space-y-1 border-b border-line py-2 text-xs last:border-0">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="min-w-0 break-words">{r.action} · {r.organizationId}</span>
                    <span>{formatCurrencyMinor(r.amountMinor, r.currency)} · {r.status}</span>
                  </div>
                  <p className="break-all text-ink-muted">Evidence: {r.evidenceRef}{r.providerObjectId ? ` · provider object ${r.providerObjectId}` : ''}</p>
                  <p className="break-words text-ink-muted">Requested by {r.requestedByLabel}: {r.requestReason}</p>
                  {r.decisionNote && (
                    <p className="break-words text-ink-muted">Decision {r.decidedByLabel ? `by ${r.decidedByLabel}` : ''}: {r.decisionNote}</p>
                  )}
                  {r.status === 'pending' && (
                    currentActorId === r.requestedByUserId ? (
                      <p className="text-ink-muted">Awaiting a different platform administrator.</p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="secondary" onClick={() => { setResolutionTarget({ id: r.id, decision: 'approve', action: r.action, organizationId: r.organizationId, amountMinor: r.amountMinor, currency: r.currency }); setResolutionNote(''); setResolutionError(null); }}>Approve…</Button>
                        <Button size="sm" variant="ghost" onClick={() => { setResolutionTarget({ id: r.id, decision: 'reject', action: r.action, organizationId: r.organizationId, amountMinor: r.amountMinor, currency: r.currency }); setResolutionNote(''); setResolutionError(null); }}>Reject…</Button>
                      </div>
                    )
                  )}
                </div>
              ))
            )}
          </Surface>
        </div>
      )}

      {section === 'credits' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Credit wallets</h2>
            {data.wallets.length === 0 ? <p className="text-xs text-ink-muted">No credit wallets yet.</p> : data.wallets.map((w) => (
              <div key={w.organizationId} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-all">{w.organizationId}</span>
                <span>{(w.purchasedBalance + w.promotionalBalance + w.grantedBalance).toLocaleString()} total · {w.purchasedBalance} purchased · {w.promotionalBalance} promo · {w.grantedBalance} granted</span>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Grant credits</h2>
            <p className="text-xs text-ink-muted">Uses the MFA step-up code above. Idempotency keys make double clicks safe.</p>
            <Field label="Organization ID" required><Input value={grant.organizationId} onChange={(e) => setGrant({ ...grant, organizationId: e.target.value })} /></Field>
            <Field label="Category">
              <Select value={grant.category} onChange={(e) => setGrant({ ...grant, category: e.target.value })}>
                <option value="granted">Granted</option>
                <option value="promotional">Promotional</option>
                <option value="purchased">Purchased</option>
              </Select>
            </Field>
            <Field label="Amount (credits)" required><Input type="number" min={1} step={1} value={grant.amount} onChange={(e) => setGrant({ ...grant, amount: e.target.value })} /></Field>
            <Field label="Reason" required><Input value={grant.reason} onChange={(e) => setGrant({ ...grant, reason: e.target.value })} placeholder="Service credit for onboarding delay" /></Field>
            <Field label="Expires at (optional)"><Input type="datetime-local" value={grant.expiresAt} onChange={(e) => setGrant({ ...grant, expiresAt: e.target.value })} /></Field>
            <Button loading={busy === 'grant'} onClick={() => void submitGrant()}>Grant credits</Button>
          </Surface>
          <Surface className="space-y-3 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink">Credit packages</h2>
              <span className="text-[11px] text-ink-muted">Deactivated packages stop appearing in workspace billing.</span>
            </div>
            {data.creditPackages.length === 0 ? <p className="text-xs text-ink-muted">No credit packages.</p> : data.creditPackages.map((pkg) => (
              <div key={pkg.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{pkg.name} · {pkg.credits.toLocaleString()} credits · {formatCurrencyMinor(pkg.priceMinor, pkg.currency)}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusLine tone={pkg.active ? 'ok' : 'neutral'} label={pkg.active ? 'Active' : 'Inactive'} />
                  {pkg.active ? (
                    <Button size="sm" variant="ghost" loading={busy === `credit-package:${pkg.id}`} onClick={() => void setCreditPackageActive(pkg.id, pkg.name, false)}>Deactivate</Button>
                  ) : (
                    <Button size="sm" variant="secondary" loading={busy === `credit-package:${pkg.id}`} onClick={() => void setCreditPackageActive(pkg.id, pkg.name, true)}>Activate</Button>
                  )}
                </span>
              </div>
            ))}
            <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2 lg:grid-cols-5">
              <Field label="Name"><Input value={creditPkgForm.name} onChange={(e) => setCreditPkgForm({ ...creditPkgForm, name: e.target.value })} /></Field>
              <Field label="Credits"><Input type="number" min={1} step={1} value={creditPkgForm.credits} onChange={(e) => setCreditPkgForm({ ...creditPkgForm, credits: e.target.value })} /></Field>
              <Field label="Price (minor units)"><Input type="number" min={0} step={1} value={creditPkgForm.priceMinor} onChange={(e) => setCreditPkgForm({ ...creditPkgForm, priceMinor: e.target.value })} /></Field>
              <Field label="Currency">
                <Select value={creditPkgForm.currency} onChange={(e) => setCreditPkgForm({ ...creditPkgForm, currency: e.target.value })}>
                  {CURRENCY_OPTIONS.map((code) => <option key={code} value={code}>{code}</option>)}
                </Select>
              </Field>
              <Field label="Expires days (optional)"><Input type="number" min={1} step={1} value={creditPkgForm.expiresInDays} onChange={(e) => setCreditPkgForm({ ...creditPkgForm, expiresInDays: e.target.value })} /></Field>
            </div>
            <Button size="sm" loading={busy === 'credit-package'} onClick={() => void submitCreditPackage()}>Save credit package</Button>
          </Surface>
          <Surface className="space-y-2 lg:col-span-2">
            <h2 className="text-sm font-semibold text-ink">Credit allocations</h2>
            <p className="text-xs text-ink-muted">Enforced member and team credit budgets. Active budgets cap credit-funded overage from the shared workspace wallet; a member covered by both a personal and a team budget must fit both. Budgets expire automatically and are released when usage is refunded. Workspace administrators manage them under Billing &amp; Subscription → Credits.</p>
            {(data.creditAllocations ?? []).length === 0 ? <p className="text-xs text-ink-muted">No allocations yet.</p> : (data.creditAllocations ?? []).map((a) => (
              <div key={a.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-all">{a.organizationId} · {a.userId ? `user ${a.userId}` : `team ${a.teamId}`}</span>
                <span>{Number(a.amount).toLocaleString()} credits</span>
              </div>
            ))}
          </Surface>
        </div>
      )}

      {section === 'tax' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Tax configurations</h2>
            {data.taxConfigurations.length === 0 ? <p className="text-xs text-ink-muted">No tax configurations. Live checkout is blocked until one matches the billing country.</p> : data.taxConfigurations.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-all">{t.countryCode} {t.region || 'default'} · {t.taxName} · {t.ratePercent}%{t.inclusive ? ' inclusive' : ''} · {t.active ? 'active' : 'inactive'}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setTax({ id: t.id, countryCode: t.countryCode, region: t.region || '', taxName: t.taxName, ratePercent: String(t.ratePercent), inclusive: t.inclusive ? 'true' : 'false' })}
                >
                  Edit
                </Button>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink">{tax.id ? 'Edit tax configuration' : 'Save tax configuration'}</h2>
              {tax.id && <Button size="sm" variant="ghost" onClick={() => setTax({ id: '', countryCode: 'NG', region: '', taxName: 'VAT', ratePercent: '7.5', inclusive: 'false' })}>New configuration</Button>}
            </div>
            <p className="text-xs text-ink-muted">The matching country tax configuration is applied to checkout quotes. Saving overwrites the configuration with the same ID.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Country code" required><Input value={tax.countryCode} onChange={(e) => setTax({ ...tax, countryCode: e.target.value.toUpperCase() })} placeholder="NG" /></Field>
              <Field label="Region"><Input value={tax.region} onChange={(e) => setTax({ ...tax, region: e.target.value })} placeholder="Optional state/region" /></Field>
              <Field label="Tax name" required><Input value={tax.taxName} onChange={(e) => setTax({ ...tax, taxName: e.target.value })} /></Field>
              <Field label="Rate %" required><Input type="number" min={0} max={100} step="any" value={tax.ratePercent} onChange={(e) => setTax({ ...tax, ratePercent: e.target.value })} /></Field>
            </div>
            <label className="flex items-center gap-2 text-xs text-ink-muted"><input type="checkbox" checked={tax.inclusive === 'true'} onChange={(e) => setTax({ ...tax, inclusive: e.target.checked ? 'true' : 'false' })} /> Prices include this tax</label>
            <Button loading={busy === 'tax'} onClick={() => void submitTax()}>Save tax configuration</Button>
          </Surface>
          <Surface className="space-y-3 lg:col-span-2">
            <h2 className="text-sm font-semibold text-ink">Coupons</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Code" required><Input value={coupon.code} onChange={(e) => setCoupon({ ...coupon, code: e.target.value.toUpperCase() })} placeholder="TESSERA20" /></Field>
              <Field label="Description" required><Input value={coupon.description} onChange={(e) => setCoupon({ ...coupon, description: e.target.value })} /></Field>
              <Field label="Discount %" required><Input type="number" min={1} max={90} step={1} value={coupon.discountPercent} onChange={(e) => setCoupon({ ...coupon, discountPercent: e.target.value })} /></Field>
              <Field label="Max redemptions" required><Input type="number" min={1} step={1} value={coupon.maxRedemptions} onChange={(e) => setCoupon({ ...coupon, maxRedemptions: e.target.value })} /></Field>
            </div>
            <Button loading={busy === 'coupon'} onClick={() => void submitCoupon()}>Create coupon</Button>
            <div className="space-y-1">
              {data.coupons.length === 0 && <p className="text-xs text-ink-muted">No coupons yet.</p>}
              {data.coupons.map((c) => (
                <div key={c.id} className="flex flex-wrap justify-between gap-2 text-xs">
                  <span>{c.code} · {c.discountPercent}% · {c.active ? 'active' : 'inactive'}</span>
                  <span>{c.redemptionCount} redeemed</span>
                </div>
              ))}
            </div>
            {(data.promotionRedemptions ?? []).length > 0 && (
              <div className="space-y-1 pt-2">
                <p className="text-xs font-semibold text-ink">Recent promotion redemptions</p>
                {(data.promotionRedemptions ?? []).map((r) => (
                  <div key={r.id} className="flex flex-wrap justify-between gap-2 text-xs">
                    <span className="min-w-0 break-all">{r.promoCode} · {r.organizationId}</span>
                    <span>{formatCurrencyMinor(r.amountMinor, r.currency)}</span>
                  </div>
                ))}
              </div>
            )}
          </Surface>
        </div>
      )}

      {section === 'enterprise' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Enterprise contracts</h2>
            {data.enterpriseContracts.length === 0 ? <p className="text-xs text-ink-muted">No enterprise contracts.</p> : data.enterpriseContracts.map((c) => (
              <div key={c.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{c.contractNumber} · {c.organizationId} · {formatCurrencyMinor(c.customPriceMinor, c.currency)} · {c.billingCycle} · {dateLabel(c.startAt)} → {dateLabel(c.endAt)}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusLine tone={statusTone(c.status)} label={c.status} />
                  {canTransition(c.status, 'active', CONTRACT_TRANSITIONS) && c.status !== 'active' && (
                    <Button size="sm" variant="secondary" loading={busy === `contract:${c.id}:active`} onClick={() => setConfirmAction({
                      title: 'Activate enterprise contract?',
                      description: 'Activation writes the contract entitlements and switches the workspace to an enterprise subscription immediately.',
                      confirmLabel: 'Activate contract',
                      run: () => updateContractStatus(c.id, 'active'),
                    })}>Activate</Button>
                  )}
                  {canTransition(c.status, 'expired', CONTRACT_TRANSITIONS) && (
                    <Button size="sm" variant="ghost" loading={busy === `contract:${c.id}:expired`} onClick={() => setConfirmAction({
                      title: 'Mark contract expired?',
                      description: 'Expired is terminal from the active state in the lifecycle; reactivation is still possible from the expired state.',
                      confirmLabel: 'Mark expired',
                      run: () => updateContractStatus(c.id, 'expired'),
                    })}>Expire</Button>
                  )}
                  {canTransition(c.status, 'cancelled', CONTRACT_TRANSITIONS) && (
                    <Button size="sm" variant="ghost" loading={busy === `contract:${c.id}:cancelled`} onClick={() => setConfirmAction({
                      title: 'Cancel enterprise contract?',
                      description: 'Cancelled is terminal. This records the contract as cancelled but does not itself downgrade the subscription — adjust the workspace plan separately if access should change.',
                      confirmLabel: 'Cancel contract',
                      tone: 'danger',
                      run: () => updateContractStatus(c.id, 'cancelled'),
                    })}>Cancel contract</Button>
                  )}
                </span>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Create enterprise contract</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Organization ID" required><Input value={contract.organizationId} onChange={(e) => setContract({ ...contract, organizationId: e.target.value })} /></Field>
              <Field label="Purchase order ref"><Input value={contract.purchaseOrderRef} onChange={(e) => setContract({ ...contract, purchaseOrderRef: e.target.value })} /></Field>
              <Field label="Starts at" required><Input type="datetime-local" value={contract.startAt} onChange={(e) => setContract({ ...contract, startAt: e.target.value })} /></Field>
              <Field label="Ends at" required><Input type="datetime-local" value={contract.endAt} onChange={(e) => setContract({ ...contract, endAt: e.target.value })} /></Field>
              <Field label="Billing cycle"><Select value={contract.billingCycle} onChange={(e) => setContract({ ...contract, billingCycle: e.target.value })}><option value="annual">Annual</option><option value="monthly">Monthly</option></Select></Field>
              <Field label="Currency" required><Input value={contract.currency} onChange={(e) => setContract({ ...contract, currency: e.target.value.toUpperCase() })} placeholder="USD" /></Field>
              <Field label="Custom price (minor units)" hint="Total contract value in the smallest currency unit."><Input type="number" min={0} step={1} value={contract.customPriceMinor} onChange={(e) => setContract({ ...contract, customPriceMinor: e.target.value })} /></Field>
              <Field label="Payment terms (days)"><Input type="number" min={0} max={180} step={1} value={contract.paymentTermsDays} onChange={(e) => setContract({ ...contract, paymentTermsDays: e.target.value })} /></Field>
            </div>
            <Field label="Entitlement overrides (JSON array)"><Input value={contract.featuresJson} onChange={(e) => setContract({ ...contract, featuresJson: e.target.value })} placeholder='[{"featureKey":"ai_tasks","limitValue":5000}]' /></Field>
            <label className="flex items-center gap-2 text-xs text-ink-muted"><input type="checkbox" checked={contract.activate} onChange={(e) => setContract({ ...contract, activate: e.target.checked })} /> Activate immediately (writes contract entitlements and enterprise subscription)</label>
            <Button loading={busy === 'contract'} onClick={() => void submitContract()}>Create contract</Button>
          </Surface>
        </div>
      )}

      {section === 'partners' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Partners</h2>
            {data.partners.length === 0 ? <p className="text-xs text-ink-muted">No partners yet.</p> : data.partners.map((p) => (
              <div key={p.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{p.name} · {p.type}{p.referralCode ? ` · ${p.referralCode}` : ''}</span>
                <span>{p.commissionPercent}% · {p.status}</span>
              </div>
            ))}
            <h3 className="pt-2 text-xs font-semibold text-ink">Commission accruals</h3>
            {data.partnerCommissions.length === 0 ? <p className="text-xs text-ink-muted">No commissions accrued.</p> : data.partnerCommissions.map((c) => (
              <div key={c.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0"><span className="min-w-0 break-all">{c.partnerId} · {c.organizationId || '—'}</span><span>{formatCurrencyMinor(c.amountMinor, c.currency)} · {c.status}</span></div>
            ))}
            <h3 className="pt-2 text-xs font-semibold text-ink">Payouts</h3>
            {data.partnerPayouts.length === 0 ? <p className="text-xs text-ink-muted">No partner payouts.</p> : data.partnerPayouts.map((p) => (
              <div key={p.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0"><span className="min-w-0 break-words">{p.partnerId} · {p.reference}</span><span>{formatCurrencyMinor(p.amountMinor, p.currency)} · {p.status}</span></div>
            ))}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Create partner</h2>
            <Field label="Partner name" required><Input value={partner.name} onChange={(e) => setPartner({ ...partner, name: e.target.value })} /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Type"><Select value={partner.type} onChange={(e) => setPartner({ ...partner, type: e.target.value })}><option value="referral">Referral</option><option value="reseller">Reseller</option><option value="integration">Integration</option></Select></Field>
              <Field label="Commission %"><Input type="number" min={0} max={80} step={1} value={partner.commissionPercent} onChange={(e) => setPartner({ ...partner, commissionPercent: e.target.value })} /></Field>
            </div>
            <Field label="Payout terms"><Input value={partner.payoutTerms} onChange={(e) => setPartner({ ...partner, payoutTerms: e.target.value })} placeholder="Net 30 after invoice settlement" /></Field>
            <Button loading={busy === 'partner'} onClick={() => void submitPartner()}>Create partner</Button>
            <p className="text-xs text-ink-muted">Commission accrual and payout recording are not exposed in this console yet; use the finance workflow until those actions are added.</p>
          </Surface>
        </div>
      )}

      {section === 'marketplace' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Marketplace listings</h2>
            {data.marketplaceListings.length === 0 ? <p className="text-xs text-ink-muted">No marketplace listings.</p> : data.marketplaceListings.map((l) => (
              <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">
                  {l.name} · {l.providerKey} · {formatCurrencyMinor(l.priceMinor, l.currency)} · one-time
                  <span className="text-ink-muted"> · {l.fulfilmentMode === 'entitlement' ? `auto-grants ${l.fulfilmentFeatureKey}` : l.fulfilmentMode === 'connector' ? `connector delivery (${l.fulfilmentAdapterKey ?? 'no key'})` : 'manual fulfilment'}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusLine tone={statusTone(l.status)} label={l.status} />
                  {l.status === 'pending' && (
                    <Button size="sm" variant="secondary" loading={busy === `listing:${l.id}`} onClick={() => setConfirmAction({
                      title: `Approve ${l.name}?`,
                      description: 'Approved listings become purchasable by workspace admins at the configured price. Approval requires your MFA step-up code.',
                      confirmLabel: 'Approve listing',
                      run: () => approveListing(l.id),
                    })}>Approve</Button>
                  )}
                </span>
              </div>
            ))}
            <h3 className="pt-2 text-xs font-semibold text-ink">Purchases</h3>
            {data.marketplacePurchases.length === 0 ? <p className="text-xs text-ink-muted">No marketplace purchases.</p> : data.marketplacePurchases.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-all">
                  {p.organizationId} · {p.listingId}
                  <span className="text-ink-muted"> · {p.fulfilmentStatus === 'fulfilled' ? `delivered${p.fulfilmentReference ? ` (${p.fulfilmentReference})` : ''}` : 'awaiting fulfilment'}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusLine tone={statusTone(p.status)} label={p.status} />
                  {canTransition(p.status, 'fulfilled', PURCHASE_TRANSITIONS) && p.status !== 'fulfilled' && (
                    <Button size="sm" variant="secondary" loading={busy === `purchase:${p.id}:fulfilled`} onClick={() => void updateMarketplacePurchase(p.id, 'fulfilled')}>Mark fulfilled</Button>
                  )}
                  {p.status === 'refunded' && <span className="text-ink-muted">Refunded — terminal</span>}
                </span>
              </div>
            ))}
            {(data.referralEvents ?? []).length > 0 && (
              <>
                <h3 className="pt-2 text-xs font-semibold text-ink">Partner referrals</h3>
                {(data.referralEvents ?? []).map((r) => (
                  <div key={r.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                    <span className="min-w-0 break-words">{r.partnerId || '—'} · {r.referredOrganizationId || '—'}</span>
                    <span>{r.eventType} · {dateLabel(r.occurredAt)}</span>
                  </div>
                ))}
              </>
            )}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Create marketplace listing</h2>
            <p className="text-xs text-ink-muted">New listings always start as pending and are one-time purchases. They become purchasable only after the separate approval action above. Manual listings stay awaiting fulfilment until an administrator delivers them; automatic listings grant one known plan feature immediately after verified payment; connector listings deliver through a deployment-registered adapter after verified payment (unregistered keys stay manually deliverable). Recurring marketplace billing is not yet supported.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Provider key" required><Input value={listing.providerKey} onChange={(e) => setListing({ ...listing, providerKey: e.target.value })} placeholder="data_enrichment" /></Field>
              <Field label="Name" required><Input value={listing.name} onChange={(e) => setListing({ ...listing, name: e.target.value })} /></Field>
              <Field label="Fulfilment">
                <Select value={listing.fulfilmentMode} onChange={(e) => setListing({ ...listing, fulfilmentMode: e.target.value, fulfilmentFeatureKey: e.target.value === 'entitlement' ? listing.fulfilmentFeatureKey : '', fulfilmentAdapterKey: e.target.value === 'connector' ? listing.fulfilmentAdapterKey : '' })}>
                  <option value="manual">Manual after verified payment</option>
                  <option value="entitlement">Automatic feature grant</option>
                  <option value="connector">Connector delivery (registered adapter)</option>
                </Select>
              </Field>
              {listing.fulfilmentMode === 'entitlement' && (
                <Field label="Feature to grant">
                  <Select value={listing.fulfilmentFeatureKey} onChange={(e) => setListing({ ...listing, fulfilmentFeatureKey: e.target.value })}>
                    <option value="">Select a known plan feature…</option>
                    {Object.keys(PLAN_FEATURE_MIN_PLAN).map((feature) => (
                      <option key={feature} value={feature}>{feature}</option>
                    ))}
                  </Select>
                </Field>
              )}
              {listing.fulfilmentMode === 'connector' && (
                <Field label="Adapter key" hint="Must match an adapter registered by this deployment (lowercase letters, digits, _ or -). Purchases stay manually deliverable until it is registered.">
                  <Input value={listing.fulfilmentAdapterKey} onChange={(e) => setListing({ ...listing, fulfilmentAdapterKey: e.target.value })} placeholder="e.g. crm-sync" maxLength={64} />
                </Field>
              )}
              <Field label="Price (minor units)" required><Input type="number" min={1} step={1} value={listing.priceMinor} onChange={(e) => setListing({ ...listing, priceMinor: e.target.value })} /></Field>
              <Field label="Currency">
                <Select value={listing.currency} onChange={(e) => setListing({ ...listing, currency: e.target.value })}>
                  {CURRENCY_OPTIONS.map((code) => <option key={code} value={code}>{code}</option>)}
                </Select>
              </Field>
            </div>
            <Field label="Description"><Input value={listing.description} onChange={(e) => setListing({ ...listing, description: e.target.value })} /></Field>
            <Button loading={busy === 'listing'} onClick={() => void submitListing()}>Create listing as pending</Button>
          </Surface>
        </div>
      )}

      {section === 'procurement' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Purchase orders</h2>
            {(data.purchaseOrders ?? []).length === 0 ? <p className="text-xs text-ink-muted">No purchase orders.</p> : (data.purchaseOrders ?? []).map((po) => (
              <div key={po.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{po.poNumber} · {po.organizationId} · {formatCurrencyMinor(po.amountMinor, po.currency)}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusLine tone={statusTone(po.status)} label={po.status} />
                  {canTransition(po.status, 'approved', PO_TRANSITIONS) && po.status !== 'approved' && <Button size="sm" variant="secondary" loading={busy === `po:${po.id}:approved`} onClick={() => void updatePurchaseOrderStatus(po.id, 'approved')}>Approve</Button>}
                  {canTransition(po.status, 'paid', PO_TRANSITIONS) && po.status !== 'paid' && <Button size="sm" variant="secondary" loading={busy === `po:${po.id}:paid`} onClick={() => void updatePurchaseOrderStatus(po.id, 'paid')}>Mark paid</Button>}
                  {canTransition(po.status, 'cancelled', PO_TRANSITIONS) && (
                    <Button size="sm" variant="ghost" loading={busy === `po:${po.id}:cancelled`} onClick={() => setConfirmAction({
                      title: `Cancel purchase order ${po.poNumber}?`,
                      description: 'Cancelled is a terminal state for this purchase order and cannot be undone.',
                      confirmLabel: 'Cancel purchase order',
                      tone: 'danger',
                      run: () => updatePurchaseOrderStatus(po.id, 'cancelled'),
                    })}>Cancel</Button>
                  )}
                </span>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Spending approvals</h2>
            {(data.spendingApprovals ?? []).length === 0 ? <p className="text-xs text-ink-muted">No spending approvals.</p> : (data.spendingApprovals ?? []).map((a) => {
              const ownRequest = Boolean(currentActorId && a.requestedByUserId && a.requestedByUserId === currentActorId);
              return (
                <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                  <span className="min-w-0 break-words">{a.reason} · {formatCurrencyMinor(a.amountMinor, a.currency)} · {a.organizationId}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <StatusLine tone={statusTone(a.status)} label={a.status} />
                    {a.status === 'pending' && ownRequest && <span className="text-ink-muted">Awaiting another admin</span>}
                    {a.status === 'pending' && !ownRequest && (
                      <>
                        <Button size="sm" variant="secondary" loading={busy === `approval:${a.id}:approved`} onClick={() => void updateSpendingApproval(a.id, 'approved')}>Approve</Button>
                        <Button size="sm" variant="ghost" loading={busy === `approval:${a.id}:rejected`} onClick={() => setConfirmAction({
                          title: 'Reject spending approval?',
                          description: 'Rejected is terminal for this request. The requesting workspace will need to submit a new request.',
                          confirmLabel: 'Reject request',
                          tone: 'danger',
                          run: () => updateSpendingApproval(a.id, 'rejected'),
                        })}>Reject</Button>
                      </>
                    )}
                    {a.status !== 'pending' && <span className="text-ink-muted">Decided — no further action</span>}
                  </span>
                </div>
              );
            })}
            <p className="text-xs text-ink-muted">Requests can only be decided while pending, and you cannot approve your own request. Decided requests are locked.</p>
          </Surface>
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Workspace licenses</h2>
            {(data.workspaceLicenses ?? []).length === 0 ? <p className="text-xs text-ink-muted">No workspace licenses.</p> : (data.workspaceLicenses ?? []).map((l) => (
              <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{l.organizationId} · {l.seats} seats · {formatCurrencyMinor(l.priceMinor, l.currency)}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusLine tone={statusTone(l.status)} label={l.status} />
                  {l.status === 'active' && <Button size="sm" variant="secondary" loading={busy === `workspace-license:${l.id}:suspended`} onClick={() => void updateWorkspaceLicenseStatus(l.id, 'suspended')}>Suspend</Button>}
                  {l.status === 'suspended' && <Button size="sm" variant="secondary" loading={busy === `workspace-license:${l.id}:active`} onClick={() => void updateWorkspaceLicenseStatus(l.id, 'active')}>Reactivate</Button>}
                  {canTransition(l.status, 'expired', WORKSPACE_LICENSE_TRANSITIONS) && (
                    <Button size="sm" variant="ghost" loading={busy === `workspace-license:${l.id}:expired`} onClick={() => setConfirmAction({
                      title: 'Expire workspace license?',
                      description: 'Expired is terminal for this license and cannot be reactivated from this console.',
                      confirmLabel: 'Expire license',
                      tone: 'danger',
                      run: () => updateWorkspaceLicenseStatus(l.id, 'expired'),
                    })}>Expire</Button>
                  )}
                </span>
              </div>
            ))}
            <h2 className="pt-3 text-sm font-semibold text-ink">White-label licenses</h2>
            {(data.whiteLabelLicenses ?? []).length === 0 ? <p className="text-xs text-ink-muted">No white-label licenses.</p> : (data.whiteLabelLicenses ?? []).map((l) => (
              <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{l.brandName} · {l.organizationId} · {formatCurrencyMinor(l.annualFeeMinor, l.currency)}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusLine tone={statusTone(l.status)} label={l.status} />
                  {canTransition(l.status, 'active', WHITE_LABEL_TRANSITIONS) && l.status !== 'active' && (
                    <Button size="sm" variant="secondary" loading={busy === `white-label:${l.id}:active`} onClick={() => setConfirmAction({
                      title: `Activate white-label license for ${l.brandName}?`,
                      description: 'Activation grants the white-label entitlement to this workspace under its license terms.',
                      confirmLabel: 'Activate license',
                      run: () => updateWhiteLabelStatus(l.id, 'active'),
                    })}>Activate</Button>
                  )}
                  {canTransition(l.status, 'suspended', WHITE_LABEL_TRANSITIONS) && l.status === 'active' && (
                    <Button size="sm" variant="ghost" loading={busy === `white-label:${l.id}:suspended`} onClick={() => void updateWhiteLabelStatus(l.id, 'suspended')}>Suspend</Button>
                  )}
                  {canTransition(l.status, 'rejected', WHITE_LABEL_TRANSITIONS) && (
                    <Button size="sm" variant="ghost" loading={busy === `white-label:${l.id}:rejected`} onClick={() => setConfirmAction({
                      title: `Reject white-label license for ${l.brandName}?`,
                      description: 'Rejected is terminal for this license. The workspace would need to request a new white-label license.',
                      confirmLabel: 'Reject license',
                      tone: 'danger',
                      run: () => updateWhiteLabelStatus(l.id, 'rejected'),
                    })}>Reject</Button>
                  )}
                </span>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Create procurement record</h2>
            <Field label="Organization ID" required><Input value={procForm.organizationId} onChange={(e) => setProcForm({ ...procForm, organizationId: e.target.value })} /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Cost center name"><Input value={procForm.costCenterName} onChange={(e) => setProcForm({ ...procForm, costCenterName: e.target.value })} /></Field>
              <Field label="Budget (minor units)" hint="e.g. 500000 = $5,000.00"><Input type="number" min={0} step={1} value={procForm.budgetMinor} onChange={(e) => setProcForm({ ...procForm, budgetMinor: e.target.value })} /></Field>
              <Field label="Approval amount (minor units)"><Input type="number" min={1} step={1} value={procForm.approvalAmount} onChange={(e) => setProcForm({ ...procForm, approvalAmount: e.target.value })} /></Field>
              <Field label="Approval reason"><Input value={procForm.approvalReason} onChange={(e) => setProcForm({ ...procForm, approvalReason: e.target.value })} /></Field>
              <Field label="Approval cost center (optional)">
                <Select value={procForm.approvalCostCenterId} onChange={(e) => setProcForm({ ...procForm, approvalCostCenterId: e.target.value })}>
                  <option value="">Unassigned</option>
                  {(data.costCenters ?? []).filter((c) => c.organizationId === procForm.organizationId.trim() && c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="PO number"><Input value={procForm.poNumber} onChange={(e) => setProcForm({ ...procForm, poNumber: e.target.value })} /></Field>
              <Field label="PO amount (minor units)"><Input type="number" min={1} step={1} value={procForm.poAmount} onChange={(e) => setProcForm({ ...procForm, poAmount: e.target.value })} /></Field>
              <Field label="Workspace seats"><Input type="number" min={1} step={1} value={procForm.seats} onChange={(e) => setProcForm({ ...procForm, seats: e.target.value })} /></Field>
              <Field label="License price (minor units)"><Input type="number" min={0} step={1} value={procForm.licensePrice} onChange={(e) => setProcForm({ ...procForm, licensePrice: e.target.value })} /></Field>
              <Field label="Parent organization ID (optional)" hint="Defaults to the organization ID above."><Input value={procForm.parentOrganizationId} onChange={(e) => setProcForm({ ...procForm, parentOrganizationId: e.target.value })} /></Field>
              <Field label="White-label brand"><Input value={procForm.brandName} onChange={(e) => setProcForm({ ...procForm, brandName: e.target.value })} /></Field>
              <Field label="Annual fee (minor units)"><Input type="number" min={0} step={1} value={procForm.annualFee} onChange={(e) => setProcForm({ ...procForm, annualFee: e.target.value })} /></Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" loading={busy === 'cost-center'} onClick={() => void submitCostCenter()}>Cost center</Button>
              <Button size="sm" variant="secondary" loading={busy === 'proc-approval'} onClick={() => void submitProcurementApproval()}>Approval</Button>
              <Button size="sm" variant="secondary" loading={busy === 'po'} onClick={() => void submitPurchaseOrder()}>Purchase order</Button>
              <Button size="sm" variant="secondary" loading={busy === 'workspace-license'} onClick={() => void submitWorkspaceLicense()}>Workspace license</Button>
              <Button size="sm" variant="secondary" loading={busy === 'white-label'} onClick={() => void submitWhiteLabel()}>White-label</Button>
            </div>
            <div className="space-y-1 pt-2">
              <p className="text-xs font-semibold text-ink">Cost centers</p>
              {(data.costCenters ?? []).length === 0 ? <p className="text-xs text-ink-muted">No cost centers.</p> : (data.costCenters ?? []).map((c) => (
                <div key={c.id} className="flex flex-wrap justify-between gap-2 text-xs"><span className="min-w-0 break-words">{c.name} · {c.organizationId}</span><span>{formatCurrencyMinor(c.budgetMinor, c.currency)} · {c.active ? 'active' : 'inactive'}</span></div>
              ))}
            </div>
          </Surface>
        </div>
      )}

      {section === 'lifecycle' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Lifecycle campaigns</h2>
            {(data.lifecycleCampaigns ?? []).length === 0 ? <p className="text-xs text-ink-muted">No lifecycle campaigns yet.</p> : (data.lifecycleCampaigns ?? []).map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{c.name} · {c.trigger.replace(/_/g, ' ')}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusLine tone={c.active ? 'ok' : 'neutral'} label={c.active ? 'Active' : 'Inactive'} />
                  {c.active ? (
                    <Button size="sm" variant="ghost" loading={busy === `campaign:${c.id}`} onClick={() => void setCampaignActive(c.id, false)}>Pause</Button>
                  ) : (
                    <Button size="sm" variant="secondary" loading={busy === `campaign:${c.id}`} onClick={() => setConfirmAction({
                      title: `Activate ${c.name}?`,
                      description: 'Active lifecycle campaigns may send notifications to workspaces that match the trigger. Make sure the message and action URL are final.',
                      confirmLabel: 'Activate campaign',
                      run: () => setCampaignActive(c.id, true),
                    })}>Activate</Button>
                  )}
                </span>
              </div>
            ))}
            <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
              <Field label="Name"><Input value={campaignForm.name} onChange={(e) => setCampaignForm({ ...campaignForm, name: e.target.value })} /></Field>
              <Field label="Trigger">
                <Select value={campaignForm.trigger} onChange={(e) => setCampaignForm({ ...campaignForm, trigger: e.target.value })}>
                  <option value="trial_will_end">Trial ending</option>
                  <option value="past_due">Past due</option>
                  <option value="cancellation_scheduled">Cancellation scheduled</option>
                  <option value="win_back_30d">Win-back 30d</option>
                </Select>
              </Field>
              <Field label="Notification title"><Input value={campaignForm.title} onChange={(e) => setCampaignForm({ ...campaignForm, title: e.target.value })} /></Field>
              <Field label="Action URL" hint="Site-relative path like /org/billing or an https URL."><Input value={campaignForm.actionUrl} onChange={(e) => setCampaignForm({ ...campaignForm, actionUrl: e.target.value })} /></Field>
            </div>
            <Field label="Body"><Textarea rows={2} value={campaignForm.body} onChange={(e) => setCampaignForm({ ...campaignForm, body: e.target.value })} /></Field>
            <label className="flex items-center gap-2 text-xs text-ink-muted"><input type="checkbox" checked={campaignForm.active} onChange={(e) => setCampaignForm({ ...campaignForm, active: e.target.checked })} /> Activate as soon as it is created</label>
            <Button size="sm" loading={busy === 'campaign'} onClick={() => void submitCampaign()}>Create campaign</Button>
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Acquisition costs</h2>
            {(data.acquisitionCosts ?? []).length === 0 ? <p className="text-xs text-ink-muted">No acquisition costs recorded.</p> : (data.acquisitionCosts ?? []).map((c) => (
              <div key={c.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{c.channel} · {c.campaign || '—'} · {dateLabel(c.periodStart)} → {dateLabel(c.periodEnd)}</span>
                <span>{formatCurrencyMinor(c.amountMinor, c.currency)}</span>
              </div>
            ))}
            <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
              <Field label="Channel" required><Input value={acqForm.channel} onChange={(e) => setAcqForm({ ...acqForm, channel: e.target.value })} placeholder="paid_search" /></Field>
              <Field label="Campaign"><Input value={acqForm.campaign} onChange={(e) => setAcqForm({ ...acqForm, campaign: e.target.value })} /></Field>
              <Field label="Amount (minor units)" required><Input type="number" min={1} step={1} value={acqForm.amountMinor} onChange={(e) => setAcqForm({ ...acqForm, amountMinor: e.target.value })} /></Field>
              <Field label="Currency"><Input value={acqForm.currency} onChange={(e) => setAcqForm({ ...acqForm, currency: e.target.value.toUpperCase() })} /></Field>
              <Field label="Period start" required><Input type="datetime-local" value={acqForm.periodStart} onChange={(e) => setAcqForm({ ...acqForm, periodStart: e.target.value })} /></Field>
              <Field label="Period end" required><Input type="datetime-local" value={acqForm.periodEnd} onChange={(e) => setAcqForm({ ...acqForm, periodEnd: e.target.value })} /></Field>
            </div>
            <Button size="sm" loading={busy === 'acquisition'} onClick={() => void submitAcquisition()}>Record acquisition cost</Button>
          </Surface>
          <Surface className="space-y-3 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink">Cancellation reasons</h2>
              <Button size="sm" variant="ghost" loading={loadingCancellations} onClick={() => void loadCancellations()}>
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </Button>
            </div>
            {cancellationsError ? (
              <Alert tone="danger" title="Cancellation analytics unavailable"><p>{cancellationsError}</p></Alert>
            ) : cancellations ? (
              <>
                {cancellations.byReasonCode.length === 0 ? <p className="text-xs text-ink-muted">No cancellation events recorded yet.</p> : (
                  <div className="flex flex-wrap gap-4 text-xs">
                    {cancellations.byReasonCode.map((r) => <span key={r.reasonCode}>{CANCEL_REASON_LABELS[r.reasonCode] || r.reasonCode}: <strong>{r.count}</strong></span>)}
                  </div>
                )}
                {cancellations.byAlternative.length > 0 && (
                  <div className="flex flex-wrap gap-4 text-xs text-ink-muted">
                    {cancellations.byAlternative.map((r) => <span key={r.offeredAlternative}>Alternative offered — {CANCEL_ALTERNATIVE_LABELS[r.offeredAlternative] || r.offeredAlternative}: <strong>{r.count}</strong></span>)}
                  </div>
                )}
                {cancellations.recent.length > 0 && (
                  <div className="space-y-1 pt-2">
                    <p className="text-xs font-semibold text-ink">Recent cancellations</p>
                    {cancellations.recent.slice(0, 10).map((r) => (
                      <div key={r.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-1.5 text-xs last:border-0">
                        <span className="min-w-0 break-all">{r.organizationId} · {CANCEL_REASON_LABELS[r.reasonCode] || r.reasonCode} · offered {CANCEL_ALTERNATIVE_LABELS[r.offeredAlternative] || r.offeredAlternative}</span>
                        <span>{dateLabel(r.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs text-ink-muted">Loading cancellation analytics…</p>
            )}
          </Surface>
        </div>
      )}

      {section === 'analytics' && (
        <div className="space-y-4">
          {loadingAnalytics ? <Skeleton className="h-64 w-full" /> : analyticsError ? (
            <Alert tone="danger" title="Revenue analytics unavailable">
              <p>{analyticsError}</p>
              <Button size="sm" variant="secondary" className="mt-2" loading={loadingAnalytics} onClick={() => void loadAnalytics()}>
                <RefreshCw className="h-3.5 w-3.5" /> Retry analytics
              </Button>
            </Alert>
          ) : analytics ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {analyticsTiles.map(([label, key, format]) => (
                  <Surface key={key}>
                    <p className="text-xs text-ink-muted">{label}</p>
                    <p className="break-words font-mono text-xl">
                      {analytics[key] == null ? '—' : format === 'usd' ? formatCurrencyMinor(Number(analytics[key]), 'USD') : String(analytics[key])}
                    </p>
                  </Surface>
                ))}
              </div>
              <Surface className="space-y-2">
                <h2 className="text-sm font-semibold text-ink">MRR by plan</h2>
                {Array.isArray(analytics.mrrByPlan) && (analytics.mrrByPlan as Array<{ planKey: string; mrrUsd: number; count: number }>).length > 0 ? (analytics.mrrByPlan as Array<{ planKey: string; mrrUsd: number; count: number }>).map((row) => (
                  <div key={row.planKey} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                    <span>{row.planKey}</span>
                    <span>${Number(row.mrrUsd).toLocaleString()} · {row.count}</span>
                  </div>
                )) : <p className="text-xs text-ink-muted">No active plan revenue yet.</p>}
              </Surface>
              <Surface className="space-y-2">
                <h2 className="text-sm font-semibold text-ink">MRR movements (month to date)</h2>
                {analytics.mrrMovements ? (() => {
                  const mv = analytics.mrrMovements as { periodLabel: string; historyStart: string | null; historyCoversPeriodStart: boolean; newMrrUsdMinor: number; expansionMrrUsdMinor: number; contractionMrrUsdMinor: number; churnedMrrUsdMinor: number; pausedMrrUsdMinor: number; reactivationMrrUsdMinor: number; netMrrMovementUsdMinor: number; movementCount: number; note: string };
                  return (
                    <>
                      <p className="text-xs text-ink-muted">{mv.periodLabel} · {mv.movementCount} movements · {mv.historyStart ? `first recorded ${new Date(mv.historyStart).toLocaleDateString()} (partial coverage)` : 'no movement history recorded yet'}.</p>
                      <div className="space-y-1 text-xs">
                        <p>New {formatCurrencyMinor(mv.newMrrUsdMinor, 'USD')} · Expansion {formatCurrencyMinor(mv.expansionMrrUsdMinor, 'USD')} · Reactivation {formatCurrencyMinor(mv.reactivationMrrUsdMinor, 'USD')}</p>
                        <p>Contraction {formatCurrencyMinor(-mv.contractionMrrUsdMinor, 'USD')} · Churned {formatCurrencyMinor(-mv.churnedMrrUsdMinor, 'USD')} · Paused {formatCurrencyMinor(-mv.pausedMrrUsdMinor, 'USD')}</p>
                        <p className="font-medium text-ink">Net MRR movement {formatCurrencyMinor(mv.netMrrMovementUsdMinor, 'USD')}</p>
                      </div>
                      <p className="text-xs text-ink-muted">{mv.note}</p>
                    </>
                  );
                })() : <p className="text-xs text-ink-muted">No MRR movement history yet.</p>}
              </Surface>
              <Surface className="space-y-2">
                <h2 className="text-sm font-semibold text-ink">Cohort revenue retention</h2>
                {analytics.cohortRetention ? (() => {
                  const cohort = analytics.cohortRetention as {
                    available: boolean; baselinePeriodStart: string | null; latestPeriodStart: string | null; closedPeriods: string[];
                    cohortOrganizationCount: number; baselineMrrUsdMinor: number; currentMrrUsdMinor: number; retainedMrrUsdMinor: number;
                    churnedOrganizationCount: number; contractedOrganizationCount: number; expandedOrganizationCount: number; note: string;
                  };
                  return cohort.available ? (
                    <>
                      <p className="text-xs text-ink-muted">Closed cohort months {cohort.closedPeriods.join(', ')} · {cohort.cohortOrganizationCount} workspaces in the {cohort.baselinePeriodStart ? new Date(cohort.baselinePeriodStart).toISOString().slice(0, 7) : ''} paying cohort.</p>
                      <div className="space-y-1 text-xs">
                        <p>Baseline {formatCurrencyMinor(cohort.baselineMrrUsdMinor, 'USD')} · Current {formatCurrencyMinor(cohort.currentMrrUsdMinor, 'USD')} · Retained (expansion excluded) {formatCurrencyMinor(cohort.retainedMrrUsdMinor, 'USD')}</p>
                        <p>Expanded {cohort.expandedOrganizationCount} · Contracted {cohort.contractedOrganizationCount} · Churned {cohort.churnedOrganizationCount}</p>
                      </div>
                      <p className="text-xs text-ink-muted">{cohort.note}</p>
                    </>
                  ) : <p className="text-xs text-ink-muted">{cohort.note} {cohort.closedPeriods.length > 0 ? `Closed snapshot periods: ${cohort.closedPeriods.join(', ')}.` : ''}</p>;
                })() : <p className="text-xs text-ink-muted">No cohort snapshots recorded yet.</p>}
              </Surface>
              <Surface className="space-y-2">
                <h2 className="text-sm font-semibold text-ink">Deferred revenue roll-forward (month to date)</h2>
                {analytics.deferredRevenueRollForward ? (() => {
                  const roll = analytics.deferredRevenueRollForward as {
                    periodLabel: string;
                    openingDeferredUsdMinor: number;
                    additionsUsdMinor: number;
                    recognizedUsdMinor: number;
                    refundClearedUsdMinor: number;
                    otherAdjustmentsUsdMinor: number;
                    closingDeferredUsdMinor: number;
                    activeScheduleRemainingUsdMinor: number;
                    ledgerLessActiveSchedulesUsdMinor: number;
                    activeScheduleCount: number;
                    completedScheduleCount: number;
                    cancelledScheduleCount: number;
                    byCurrency?: Array<{ currency: string; openingMinor: number; additionsMinor: number; recognizedMinor: number; refundClearedMinor: number; otherAdjustmentsMinor: number; closingMinor: number }>;
                    byOrganization?: Array<{ organizationId: string; organizationName: string; currencies: string[]; openingDeferredUsdMinor: number; additionsUsdMinor: number; recognizedUsdMinor: number; refundClearedUsdMinor: number; otherAdjustmentsUsdMinor: number; closingDeferredUsdMinor: number }>;
                    note: string;
                  };
                  return (
                    <>
                      <p className="text-xs text-ink-muted">{roll.periodLabel} · schedules active {roll.activeScheduleCount} · completed {roll.completedScheduleCount} · cancelled {roll.cancelledScheduleCount}</p>
                      <div className="space-y-1 text-xs">
                        <p>Opening {formatCurrencyMinor(roll.openingDeferredUsdMinor, 'USD')} · Additions {formatCurrencyMinor(roll.additionsUsdMinor, 'USD')} · Other adjustments {formatCurrencyMinor(roll.otherAdjustmentsUsdMinor, 'USD')}</p>
                        <p>Recognized {formatCurrencyMinor(-roll.recognizedUsdMinor, 'USD')} · Refund clearing {formatCurrencyMinor(-roll.refundClearedUsdMinor, 'USD')}</p>
                        <p className="font-medium text-ink">Closing deferred revenue {formatCurrencyMinor(roll.closingDeferredUsdMinor, 'USD')}</p>
                        <p>Active schedule remaining {formatCurrencyMinor(roll.activeScheduleRemainingUsdMinor, 'USD')} · Ledger less active schedules {formatCurrencyMinor(roll.ledgerLessActiveSchedulesUsdMinor, 'USD')}</p>
                      </div>
                      {(roll.byCurrency ?? []).length > 0 && (
                        <div className="space-y-1 text-xs">
                          <p className="font-medium text-ink">By currency (raw minor units)</p>
                          {(roll.byCurrency ?? []).map((row) => (
                            <div key={row.currency} className="flex flex-wrap justify-between gap-2 border-b border-line py-1 last:border-0">
                              <span className="font-medium">{row.currency}</span>
                              <span className="min-w-0 break-words">
                                Opening {formatCurrencyMinor(row.openingMinor, row.currency)} · Additions {formatCurrencyMinor(row.additionsMinor, row.currency)} · Recognized {formatCurrencyMinor(-row.recognizedMinor, row.currency)} · Refund clearing {formatCurrencyMinor(-row.refundClearedMinor, row.currency)} · Other {formatCurrencyMinor(row.otherAdjustmentsMinor, row.currency)} · Closing {formatCurrencyMinor(row.closingMinor, row.currency)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {(roll.byOrganization ?? []).length > 0 && (
                        <div className="space-y-1 text-xs">
                          <p className="font-medium text-ink">By workspace (USD-normalized)</p>
                          {(roll.byOrganization ?? []).map((row) => (
                            <div key={row.organizationId} className="flex flex-wrap justify-between gap-2 border-b border-line py-1 last:border-0">
                              <span className="min-w-0 break-words">{row.organizationName} <span className="text-ink-muted">({row.currencies.join(', ')})</span></span>
                              <span className="min-w-0 break-words">Opening {formatCurrencyMinor(row.openingDeferredUsdMinor, 'USD')} · Additions {formatCurrencyMinor(row.additionsUsdMinor, 'USD')} · Recognized {formatCurrencyMinor(-row.recognizedUsdMinor, 'USD')} · Refund clearing {formatCurrencyMinor(-row.refundClearedUsdMinor, 'USD')} · Other {formatCurrencyMinor(row.otherAdjustmentsUsdMinor, 'USD')} · Closing {formatCurrencyMinor(row.closingDeferredUsdMinor, 'USD')}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <p className="text-xs text-ink-muted">{roll.note}</p>
                    </>
                  );
                })() : <p className="text-xs text-ink-muted">No deferred-revenue roll-forward yet.</p>}
              </Surface>
              <Surface className="space-y-2">
                <h2 className="text-sm font-semibold text-ink">Feature profitability</h2>
                {Array.isArray(analytics.featureProfitability) && (analytics.featureProfitability as Array<{ featureKey: string; usageCount: number; uniqueOrganizations?: number; adoptionRatePercent?: number | null; directCostUsd: number; directCostPerUseUsd?: number | null; directCostPerOrganizationUsd?: number | null; note: string }>).length > 0 ? (analytics.featureProfitability as Array<{ featureKey: string; usageCount: number; uniqueOrganizations?: number; adoptionRatePercent?: number | null; directCostUsd: number; directCostPerUseUsd?: number | null; directCostPerOrganizationUsd?: number | null; note: string }>).map((row) => (
                  <div key={row.featureKey} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                    <span>{row.featureKey} · {row.usageCount} uses · {row.uniqueOrganizations ?? 0} organisations · {row.adoptionRatePercent == null ? 'adoption n/a' : `${row.adoptionRatePercent}% adoption`}</span>
                    <span className="min-w-0 break-words">
                      ${Number(row.directCostUsd).toFixed(2)} direct cost{row.directCostPerUseUsd != null ? ` · $${Number(row.directCostPerUseUsd).toFixed(4)}/use` : ''}{row.directCostPerOrganizationUsd != null ? ` · $${Number(row.directCostPerOrganizationUsd).toFixed(4)}/org` : ''} · {row.note}
                    </span>
                  </div>
                )) : <p className="text-xs text-ink-muted">No feature usage or AI cost records yet.</p>}
              </Surface>
            </>
          ) : (
            <Alert tone="info" title="No analytics yet">Analytics will appear after commercial activity is recorded.</Alert>
          )}
        </div>
      )}

      {section === 'reconciliation' && (
        <Surface className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">Provider reconciliation runs</h2>
          <p className="text-xs text-ink-muted">
            Persisted reports from the finance reconciliation command. Each run compares settled local transactions with the provider window, including verified fee evidence. A run with mismatches stays visible so finance can investigate; an empty list means no run has been persisted yet.
          </p>
          {(data.reconciliationRuns ?? []).length === 0 ? (
            <p className="text-xs text-ink-muted">No reconciliation runs recorded. Run <code>npm run finance:reconcile</code> on an operator machine with database and Paystack credentials.</p>
          ) : (data.reconciliationRuns ?? []).map((run) => {
            const summary = run.summary as {
              mismatches?: Array<{ reference: string; type: string; localAmountMinor?: number; remoteAmountMinor?: number; localFeeMinor?: number; remoteFeeMinor?: number }>;
              transfers?: { count?: number; totalMinor?: number; currencies?: Record<string, number> };
              feeComparable?: number;
              feeUnknown?: number;
            };
            return (
              <div key={run.id} className="space-y-2 border-b border-line py-3 text-xs last:border-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words font-medium text-ink">{run.provider} · window {dateLabel(run.windowFrom)} → {dateLabel(run.windowTo)} · recorded {dateLabel(run.reconciledAt)}</span>
                  <StatusLine tone={run.reconciled ? 'ok' : 'danger'} label={run.reconciled ? 'reconciled' : 'mismatches'} />
                  <Button size="sm" variant="secondary" onClick={() => {
                    const csv = buildReconciliationMismatchCsv(summary);
                    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement('a');
                    link.href = url;
                    link.download = `reconciliation-${run.id}.csv`;
                    link.click();
                    URL.revokeObjectURL(url);
                  }}>Export mismatches CSV</Button>
                </div>
                <p>Local settled {run.localSettled} · provider settled {run.remoteSettled} · matched {run.matched} · fees compared {run.feeComparable} · fees unknown {run.feeUnknown}</p>
                {summary.transfers && (
                  <p className="text-ink-muted">Provider transfers in window: {summary.transfers.count ?? 0} · {Object.entries(summary.transfers.currencies ?? {}).map(([currency, amount]) => `${currency} ${(Number(amount) / 100).toFixed(2)}`).join(' · ') || 'no transfer totals'}</p>
                )}
                {(summary.mismatches ?? []).length > 0 && (
                  <div className="space-y-1">
                    {(summary.mismatches ?? []).map((mismatch, index) => (
                      <p key={`${mismatch.reference}:${mismatch.type}:${index}`} className="break-all text-tone-danger">
                        {mismatch.reference} · {mismatch.type}
                        {mismatch.localAmountMinor !== undefined || mismatch.remoteAmountMinor !== undefined ? ` · local ${mismatch.localAmountMinor ?? '—'} / provider ${mismatch.remoteAmountMinor ?? '—'} minor units` : ''}
                        {mismatch.localFeeMinor !== undefined || mismatch.remoteFeeMinor !== undefined ? ` · fee local ${mismatch.localFeeMinor ?? 'unknown'} / provider ${mismatch.remoteFeeMinor ?? 'unknown'}` : ''}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </Surface>
      )}

      {section === 'operations' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Dunning attempts</h2>
            {data.dunning.length === 0 ? <p className="text-xs text-ink-muted">No dunning attempts.</p> : data.dunning.map((d) => (
              <div key={d.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-all">{d.organizationId} · attempt {d.attemptNo}</span>
                <span>{d.status} · {dateLabel(d.scheduledAt)}</span>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Webhook events</h2>
            {data.webhooks.length === 0 ? <p className="text-xs text-ink-muted">No webhook events recorded.</p> : data.webhooks.map((w) => (
              <div key={w.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span className="min-w-0 break-words">{w.providerKey} · {w.eventType}</span>
                <span>{w.status}</span>
              </div>
            ))}
          </Surface>
        </div>
      )}

      {section === 'ledger' && (
        <Surface className="space-y-2">
          <h2 className="text-sm font-semibold text-ink">Financial ledger entries</h2>
          {data.ledger.length === 0 ? <p className="text-xs text-ink-muted">No posted ledger entries.</p> : data.ledger.map((entry) => (
            <div key={entry.id} className="grid gap-2 border-b border-line py-2 text-xs last:border-0 sm:grid-cols-5">
              <span className="min-w-0 break-all">{entry.organizationId}</span>
              <span>{entry.account}</span>
              <span>Dr {entry.debitMinor}</span>
              <span>Cr {entry.creditMinor}</span>
              <span>{entry.currency}</span>
            </div>
          ))}
        </Surface>
      )}

      {/* Auto top-up unknown outcome resolution — MFA-authorized, audited. */}
      <Dialog
        open={Boolean(topupTarget)}
        onClose={() => { if (!topupBusy) setTopupTarget(null); }}
        title={topupTarget?.action === 'confirm_succeeded' ? 'Confirm automatic top-up charge succeeded' : 'Confirm automatic top-up charge failed'}
        description={topupTarget?.action === 'confirm_succeeded'
          ? 'Only confirm after verifying the successful charge in Paystack. This grants the snapshotted credits and posts the cash/deferred-revenue entry in one transaction.'
          : 'Only confirm when provider evidence shows the charge did not succeed. No credits are granted; the attempt remains in history.'}
        footer={
          <>
            <Button variant="ghost" disabled={topupBusy} onClick={() => setTopupTarget(null)}>Cancel</Button>
            <Button variant={topupTarget?.action === 'confirm_succeeded' ? 'danger' : 'secondary'} loading={topupBusy} onClick={() => void submitTopupResolution()}>
              {topupTarget?.action === 'confirm_succeeded' ? 'Confirm and grant credits' : 'Confirm failed'}
            </Button>
          </>
        }
      >
        {topupTarget && (
          <div className="space-y-3">
            <Alert tone="warn" title="Provider evidence required">
              {topupTarget.organizationId} · {topupTarget.reference} · {topupTarget.credits} credits · {formatCurrencyMinor(topupTarget.amountMinor, topupTarget.currency)}.
            </Alert>
            <Field label="Evidence reference (required)" hint="Provider dashboard case, transaction reference, or settlement statement.">
              <Input value={topupEvidence} onChange={(e) => setTopupEvidence(e.target.value)} maxLength={400} />
            </Field>
            {topupTarget.action === 'confirm_succeeded' && (
              <Field label="Verified provider fee (minor units, optional)" hint="Leave blank if the provider evidence does not state the fee; do not enter zero unless the fee is confirmed as zero.">
                <Input type="number" min={0} max={topupTarget.amountMinor} step={1} value={topupFee} onChange={(e) => setTopupFee(e.target.value)} placeholder="Unknown" />
              </Field>
            )}
            <Field label="Resolution note (required)">
              <Textarea rows={3} value={topupNote} onChange={(e) => setTopupNote(e.target.value)} maxLength={400} />
            </Field>
            <p className="text-xs text-ink-muted">Uses the current MFA step-up code entered at the top of the page.</p>
            {topupError && <p role="alert" className="text-xs leading-relaxed text-tone-danger">{topupError}</p>}
          </div>
        )}
      </Dialog>

      {/* Finance resolution request — proposal only; another admin must decide. */}
      <Dialog
        open={Boolean(financeTarget)}
        onClose={() => { if (!financeBusy) setFinanceTarget(null); }}
        title="Finance resolution request"
        description="Propose how to settle an unresolved refund reservation using evidence from the provider. This creates no credit note, cash movement, or access change until a different administrator approves it."
        footer={
          <>
            <Button variant="ghost" disabled={financeBusy} onClick={() => setFinanceTarget(null)}>Cancel</Button>
            <Button variant="secondary" loading={financeBusy} onClick={() => void submitFinanceRequest()}>Submit request</Button>
          </>
        }
      >
        {financeTarget && (
          <div className="space-y-3">
            <Alert tone="warn" title="Provider evidence required">
              {formatCurrencyMinor(financeTarget.amountMinor, financeTarget.currency)} for {financeTarget.organizationId}. Confirm only what the provider dashboard or settlement statement verifies. If the provider confirms no refund exists, release the reservation instead.
            </Alert>
            <Field label="Proposed resolution">
              <Select value={financeForm.action} onChange={(e) => updateFinanceIntent({ action: e.target.value as typeof financeForm.action, providerObjectId: e.target.value === 'confirm_refund' ? financeForm.providerObjectId : '' })}>
                <option value="release_reservation">Provider confirms no refund — release the reservation</option>
                <option value="confirm_refund">Provider confirms refund processed — credit the invoice</option>
              </Select>
            </Field>
            {financeForm.action === 'confirm_refund' ? (
              <Field label="Provider refund object id (required)" hint="Use the provider refund identifier, not the local request id. It becomes the idempotent credit-note source.">
                <Input value={financeForm.providerObjectId} onChange={(e) => updateFinanceIntent({ providerObjectId: e.target.value })} maxLength={200} placeholder="Provider refund id" />
              </Field>
            ) : (
              <p className="text-xs text-ink-muted">Releasing the reservation makes the remaining refundable capacity available again. A later authoritative provider refund webhook can still record the refund and credit the invoice.</p>
            )}
            <Field label="Evidence reference (required)" hint="Settlement statement, provider dashboard case, or payout report reference.">
              <Input value={financeForm.evidenceRef} onChange={(e) => updateFinanceIntent({ evidenceRef: e.target.value })} maxLength={400} placeholder="e.g. Paystack settlement 2026-12-31" />
            </Field>
            <Field label="Reason (required)">
              <Input value={financeForm.reason} onChange={(e) => updateFinanceIntent({ reason: e.target.value })} maxLength={400} placeholder="What the evidence shows" />
            </Field>
            <p className="text-xs text-ink-muted">Uses the current MFA step-up code entered at the top of the page. A second administrator must approve or reject the request.</p>
            {financeError && <p role="alert" className="text-xs leading-relaxed text-tone-danger">{financeError}</p>}
          </div>
        )}
      </Dialog>

      {/* Finance decision — independent approver, MFA step-up, audited. */}
      <Dialog
        open={Boolean(resolutionTarget)}
        onClose={() => { if (!resolutionBusy) setResolutionTarget(null); }}
        title={resolutionTarget ? (resolutionTarget.decision === 'approve' ? 'Approve finance resolution' : 'Reject finance resolution') : 'Finance resolution decision'}
        description={resolutionTarget?.action === 'confirm_refund'
          ? (resolutionTarget.decision === 'approve'
            ? 'Approval marks the refund processed, issues the credit note and ledger entry, and revokes service only when the full paid amount is recovered.'
            : 'Rejection leaves the refund reservation unresolved; no credit note or access change is made.')
          : (resolutionTarget?.decision === 'approve'
            ? 'Approval releases the reserved refundable capacity without creating a credit note or changing the invoice. A later provider refund can still be recorded.'
            : 'Rejection keeps the reservation in place; no credit note or access change is made.')}
        footer={
          <>
            <Button variant="ghost" disabled={resolutionBusy} onClick={() => setResolutionTarget(null)}>Cancel</Button>
            <Button variant={resolutionTarget?.decision === 'approve' ? 'danger' : 'secondary'} loading={resolutionBusy} onClick={() => void submitResolutionDecision()}>
              {resolutionTarget?.decision === 'approve' ? 'Approve resolution' : 'Reject resolution'}
            </Button>
          </>
        }
      >
        {resolutionTarget && (
          <div className="space-y-3">
            <Alert tone={resolutionTarget.decision === 'approve' ? 'warn' : 'info'} title="Decision affects the customer workspace">
              {resolutionTarget.action} · {formatCurrencyMinor(resolutionTarget.amountMinor, resolutionTarget.currency)} · {resolutionTarget.organizationId}
            </Alert>
            <Field label="Verification note (required)">
              <Textarea rows={3} value={resolutionNote} onChange={(e) => setResolutionNote(e.target.value)} maxLength={400} placeholder="What you verified and why this decision is correct" />
            </Field>
            <p className="text-xs text-ink-muted">Uses the current MFA step-up code entered at the top of the page. The requester cannot decide their own request.</p>
            {resolutionError && <p role="alert" className="text-xs leading-relaxed text-tone-danger">{resolutionError}</p>}
          </div>
        )}
      </Dialog>

      {/* Refund dialog — destructive, MFA-authorized, idempotent */}
      <Dialog
        open={Boolean(refundTarget)}
        onClose={() => { if (!refundBusy) setRefundTarget(null); }}
        title={refundTarget ? `Refund invoice ${refundTarget.invoiceNumber}` : 'Refund invoice'}
        description="Refunds are sent to the payment provider and recorded as credit notes. A partial refund preserves service; recovering the full paid amount revokes access. The action is final once the provider processes it."
        footer={
          <>
            <Button variant="ghost" disabled={refundBusy} onClick={() => setRefundTarget(null)}>Cancel</Button>
            <Button variant="danger" loading={refundBusy} onClick={() => void submitRefund()}>Process refund</Button>
          </>
        }
      >
        {refundTarget && (
          <div className="space-y-3">
            <Alert tone="warn" title="Review before refunding">
              Invoice total: {formatCurrencyMinor(refundTarget.amountMinor, refundTarget.currency)} for {refundTarget.organizationId}.
              A partial refund issues a credit note and leaves the subscription active. A full refund revokes prepaid access after provider confirmation. Issued invoices are never erased or voided.
            </Alert>
            <Field label="Refund amount (minor units)" hint="Leave blank to request the remaining refundable balance. Cumulative provider refunds cannot exceed the captured amount.">
              <Input
                type="number"
                min={1}
                step={1}
                value={refundForm.amountMinor}
                onChange={(e) => {
                  setRefundForm({ ...refundForm, amountMinor: e.target.value });
                  setRefundIdempotencyKey(`admin-refund:${refundTarget.invoiceId}:${crypto.randomUUID()}`);
                }}
                placeholder={String(refundTarget.amountMinor)}
              />
            </Field>
            <Field label="Reason (required)">
              <Input
                value={refundForm.reason}
                onChange={(e) => {
                  setRefundForm({ ...refundForm, reason: e.target.value });
                  setRefundIdempotencyKey(`admin-refund:${refundTarget.invoiceId}:${crypto.randomUUID()}`);
                }}
                placeholder="Duplicate charge; customer requested refund"
              />
            </Field>
            <Field label="MFA step-up code (required)" hint="Current 6–8 digit authenticator code. Required for this refund regardless of the code at the top of the page.">
              <Input value={refundForm.mfaCode} onChange={(e) => setRefundForm({ ...refundForm, mfaCode: e.target.value.replace(/\D/g, '').slice(0, 8) })} inputMode="numeric" autoComplete="one-time-code" maxLength={8} placeholder="6–8 digit code" />
            </Field>
            {refundError && <p role="alert" className="text-xs leading-relaxed text-tone-danger">{refundError}</p>}
          </div>
        )}
      </Dialog>

      {/* Credit-note dialog — operator issued, MFA-authorized, idempotent */}
      <Dialog
        open={Boolean(creditNoteTarget)}
        onClose={() => { if (!creditNoteBusy) setCreditNoteTarget(null); }}
        title={creditNoteTarget ? `Issue credit note for ${creditNoteTarget.invoiceNumber}` : 'Issue credit note'}
        description="Issues a credit note against a paid invoice without moving money through the payment provider. Standard policy settles unearned deferred revenue first (cash-refund corrections); goodwill keeps service unchanged and posts the service portion to the refunds contra account. The recognition schedule is only reduced under the standard policy."
        footer={
          <>
            <Button variant="ghost" disabled={creditNoteBusy} onClick={() => setCreditNoteTarget(null)}>Cancel</Button>
            <Button loading={creditNoteBusy} onClick={() => void submitCreditNote()}>Issue credit note</Button>
          </>
        }
      >
        {creditNoteTarget && (
          <div className="space-y-3">
            <Alert tone="warn" title="Review before issuing">
              Invoice total: {formatCurrencyMinor(creditNoteTarget.amountMinor, creditNoteTarget.currency)} for {creditNoteTarget.organizationId}.
              Cumulative credit notes cannot exceed the captured amount. Issued invoices are never erased or voided.
            </Alert>
            <Field label="Credit-note amount (minor units, required)" hint="Whole minor units for the invoice currency; capped server-side by the remaining creditable balance.">
              <Input
                type="number"
                min={1}
                step={1}
                value={creditNoteForm.amountMinor}
                onChange={(e) => {
                  setCreditNoteForm({ ...creditNoteForm, amountMinor: e.target.value });
                  setCreditNoteIdempotencyKey(`admin-credit-note:${creditNoteTarget.invoiceId}:${crypto.randomUUID()}`);
                }}
                placeholder={String(creditNoteTarget.amountMinor)}
              />
            </Field>
            <Field label="Allocation policy" hint="Standard settles unearned deferred revenue first and reduces the recognition schedule. Goodwill leaves service and the schedule unchanged.">
              <Select value={creditNoteForm.allocationPolicy} onChange={(e) => {
                setCreditNoteForm({ ...creditNoteForm, allocationPolicy: e.target.value as 'standard' | 'goodwill' });
                setCreditNoteIdempotencyKey(`admin-credit-note:${creditNoteTarget.invoiceId}:${crypto.randomUUID()}`);
              }}>
                <option value="standard">Standard — settle unearned deferred first</option>
                <option value="goodwill">Goodwill — service continues, refunds contra</option>
              </Select>
            </Field>
            <Field label="Reason (required)">
              <Input
                value={creditNoteForm.reason}
                onChange={(e) => {
                  setCreditNoteForm({ ...creditNoteForm, reason: e.target.value });
                  setCreditNoteIdempotencyKey(`admin-credit-note:${creditNoteTarget.invoiceId}:${crypto.randomUUID()}`);
                }}
                placeholder="Service outage goodwill credit; subscription unchanged"
              />
            </Field>
            <Field label="MFA step-up code (required)" hint="Current 6–8 digit authenticator code. Required for this credit note regardless of the code at the top of the page.">
              <Input value={creditNoteForm.mfaCode} onChange={(e) => setCreditNoteForm({ ...creditNoteForm, mfaCode: e.target.value.replace(/\D/g, '').slice(0, 8) })} inputMode="numeric" autoComplete="one-time-code" maxLength={8} placeholder="6–8 digit code" />
            </Field>
            {creditNoteError && <p role="alert" className="text-xs leading-relaxed text-tone-danger">{creditNoteError}</p>}
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(confirmAction)}
        onClose={() => { if (!confirmBusy) setConfirmAction(null); }}
        title={confirmAction?.title || ''}
        description={confirmAction?.description}
        footer={
          <>
            <Button variant="ghost" disabled={confirmBusy} onClick={() => setConfirmAction(null)}>Cancel</Button>
            <Button variant={confirmAction?.tone === 'danger' ? 'danger' : 'primary'} loading={confirmBusy} onClick={() => void runConfirmed()}>
              {confirmAction?.confirmLabel || 'Confirm'}
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-ink-muted">
          Changes made here are audited and require the MFA step-up code from the top of this page. The result is reported as a notification.
        </p>
      </Dialog>
    </div>
  );
}
