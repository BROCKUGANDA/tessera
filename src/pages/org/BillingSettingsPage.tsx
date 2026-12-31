import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CreditCard, Download, RefreshCw } from 'lucide-react';
import clsx from 'clsx';
import { apiDownload, apiJson } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { formatCurrencyMinor, type BillingAddonDef, type BillingPlanDef } from '../../domain/billingAndTools';
import { formatUsageLimit, usageBarPercent } from '../../domain/entitlements';
import { Alert, Button, Dialog, Field, Input, PageHeader, Select, Skeleton, StatusLine, Surface, useToast } from '../../components/ui';

interface BillingOverview {
  paystackConfigured: boolean;
  paystackMode: string;
  isSandbox: boolean;
  subscription: {
    planKey: string;
    planName: string;
    billingCycle: string;
    seatLimit: number;
    seatsUsed: number;
    monthlyPriceUsd: number;
    status: string;
    renewsAt: string | null;
    cancelAtPeriodEnd: boolean;
    extraSeats?: number;
    addons?: string[];
  } | null;
  usage: Array<{ metricKey: string; label: string; unit: string; quantity: number; limitValue: number; overLimit: boolean }>;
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
  invoices: Array<{
    id: string;
    invoiceNumber: string;
    amountMinor: number;
    currency: string;
    status: string;
    issuedAt: string;
    planName: string;
    creditedMinor?: number;
    creditNotes?: Array<{ id: string; number: string; amountMinor: number; currency: string; reason: string; status: string; issuedAt: string }>;
  }>;
  plans: Array<BillingPlanDef & { annualDiscountPercent: number }>;
  addons?: BillingAddonDef[];
  paymentMethods?: Array<{ id: string; provider: string; brand: string; last4: string; expMonth: number | null; expYear: number | null; isDefault: boolean; status: string }>;
  addOnPurchases?: Array<{ id: string; addonKey: string; quantity: number; status: string; startsAt: string; endsAt: string | null }>;
}

interface CreditsData {
  wallet: { purchasedBalance: number; promotionalBalance: number; grantedBalance: number; totalBalance: number; currency: string };
  transactions: Array<{ id: string; kind: string; category: string; amount: number; balanceAfter: number; reason: string; createdAt: string }>;
  packages: Array<{ id: string; name: string; credits: number; priceMinor: number; currency: string; expiresInDays: number | null }>;
}

interface CreditAllocation {
  id: string;
  userId: string | null;
  teamId: string | null;
  amount: number;
  expiresAt: string | null;
  createdAt: string;
  usedCredits?: number;
  remainingCredits?: number;
}

interface AutoTopupData {
  mandate: {
    enabled: boolean;
    packageId: string;
    paymentMethodId: string;
    thresholdCredits: number;
    monthlyMaxCharges: number;
    monthlyMaxSpendMinor: number;
    currency: string;
    contactEmail: string;
    consentAt: string | null;
  } | null;
  attempts: Array<{ id: string; reference: string; credits: number; amountMinor: number; currency: string; status: string; providerResponse: string; createdAt: string }>;
  usableCredits: number;
}

interface ProcurementData {
  purchaseOrders: Array<{ id: string; poNumber: string; amountMinor: number; currency: string; status: string }>;
  costCenters: Array<{ id: string; name: string; budgetMinor: number; currency: string; active: boolean }>;
  spendingApprovals: Array<{ id: string; amountMinor: number; currency: string; status: string; reason: string; requestedByUserId: string | null; costCenterId?: string | null }>;
  workspaceLicenses: Array<{ id: string; seats: number; status: string; currency: string; priceMinor: number }>;
  whiteLabelLicenses: Array<{ id: string; brandName: string; status: string; currency: string; annualFeeMinor: number }>;
}

interface MarketplaceListing {
  id: string;
  name: string;
  description: string;
  priceMinor: number;
  currency: string;
  fulfilmentMode?: 'manual' | 'entitlement';
  fulfilmentFeatureKey?: string | null;
}

interface MarketplacePurchase {
  id: string;
  listingId: string;
  status: string;
  providerReference: string | null;
  fulfilmentStatus?: string;
  fulfilledAt?: string | null;
  fulfilmentReference?: string | null;
}

interface OrgPeople {
  members: Array<{ userId: string; email: string; displayName: string; status: string }>;
  teams: Array<{ id: string; name: string }>;
}

const SECTIONS = [
  { key: 'overview', label: 'Overview' },
  { key: 'plan', label: 'Plan' },
  { key: 'usage', label: 'Usage' },
  { key: 'credits', label: 'Credits' },
  { key: 'invoices', label: 'Invoices' },
  { key: 'profile', label: 'Billing profile' },
  { key: 'payment', label: 'Payment methods' },
  { key: 'addons', label: 'Add-ons' },
  { key: 'procurement', label: 'Procurement' },
  { key: 'marketplace', label: 'Marketplace' },
  { key: 'cancel', label: 'Cancellation' },
];

const CANCELLATION_REASONS: Array<{ value: string; label: string }> = [
  { value: 'too_expensive', label: 'Too expensive' },
  { value: 'missing_features', label: 'Missing features' },
  { value: 'low_usage', label: 'Low usage' },
  { value: 'switching', label: 'Switching provider' },
  { value: 'business_closed', label: 'Business closed' },
  { value: 'temporary_pause', label: 'Temporary pause' },
  { value: 'support_issue', label: 'Support issue' },
  { value: 'other', label: 'Other' },
];

const ALTERNATIVES: Array<{ value: string; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'downgrade', label: 'Downgrade' },
  { value: 'pause', label: 'Pause' },
  { value: 'reduce_seats', label: 'Reduce seats' },
  { value: 'annual_switch', label: 'Switch to annual' },
  { value: 'support', label: 'Contact support' },
];

const PROFILE_CURRENCIES = ['USD', 'NGN', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR'];

const MINOR_HINT = 'Minor units (e.g. 500000 = $5,000.00).';

const LINK_BUTTON_PRIMARY =
  'inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[4px] bg-accent px-3 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-hover';
const LINK_BUTTON_SECONDARY =
  'inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[4px] border border-line-strong bg-surface px-3 text-xs font-medium text-ink transition-colors hover:bg-surface-hover';
const NAV_BUTTON_BASE = 'inline-flex h-9 cursor-pointer items-center justify-center rounded-[4px] px-3 text-xs font-medium transition-colors';

function readErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function isNonNegativeInteger(value: string): boolean {
  if (!/^\d+$/.test(value.trim())) return false;
  return Number.isSafeInteger(Number(value));
}

function isPositiveInteger(value: string): boolean {
  return isNonNegativeInteger(value) && Number(value) > 0;
}

function statusTone(status: string): 'ok' | 'warn' | 'danger' | 'neutral' {
  if (status === 'paid' || status === 'active' || status === 'approved' || status === 'fulfilled') return 'ok';
  if (status === 'cancelled' || status === 'rejected' || status === 'failed' || status === 'refunded') return 'danger';
  if (status === 'pending' || status === 'received' || status === 'suspended' || status === 'draft' || status === 'initialized') return 'warn';
  return 'neutral';
}

export function BillingSettingsPage() {
  const params = useParams<{ section?: string }>();
  const [searchParams] = useSearchParams();
  const section = SECTIONS.some((s) => s.key === params.section) ? params.section! : 'overview';
  const paymentReference = searchParams.get('reference') || searchParams.get('trxref') || '';
  const { pushToast } = useToast();
  const { me } = useAuth();
  const currentUserId = me?.actor.userId ?? null;

  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [credits, setCredits] = useState<CreditsData | null>(null);
  const [allocations, setAllocations] = useState<CreditAllocation[]>([]);
  const [procurement, setProcurement] = useState<ProcurementData | null>(null);
  const [marketplace, setMarketplace] = useState<{ listings: MarketplaceListing[]; purchases: MarketplacePurchase[] } | null>(null);
  const [people, setPeople] = useState<OrgPeople>({ members: [], teams: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [partialErrors, setPartialErrors] = useState<string[]>([]);

  const [busy, setBusy] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{ title: string; description: string; confirmLabel: string; tone?: 'danger' | 'primary'; run: () => Promise<void> } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [profile, setProfile] = useState({ legalName: '', billingEmail: '', addressLine: '', city: '', country: 'Nigeria', taxId: '', preferredCurrency: 'USD' });
  const [profileAttempted, setProfileAttempted] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelReasonCode, setCancelReasonCode] = useState('other');
  const [offeredAlternative, setOfferedAlternative] = useState('none');

  const [allocationForm, setAllocationForm] = useState({ targetType: 'user' as 'user' | 'team', targetId: '', amount: '100', expiresAt: '' });
  const [allocationError, setAllocationError] = useState<string | null>(null);
  const [autoTopup, setAutoTopup] = useState<AutoTopupData | null>(null);
  const [autoForm, setAutoForm] = useState({
    enabled: false,
    packageId: '',
    paymentMethodId: '',
    thresholdCredits: '20',
    monthlyMaxCharges: '1',
    monthlyMaxSpendMinor: '',
    contactEmail: '',
    consent: false,
  });
  const [autoError, setAutoError] = useState<string | null>(null);

  const [procurementForm, setProcurementForm] = useState({ costCenterName: '', costCenterBudget: '0', approvalCostCenterId: '', approvalAmount: '100', approvalReason: '', poNumber: '', poAmount: '0' });
  const [licenseForm, setLicenseForm] = useState({ seats: '1', price: '0', brandName: '', annualFee: '0' });
  const [procurementError, setProcurementError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ovRes, crRes, allocRes, procRes, mktRes, mktPurchasesRes, peopleRes, topupRes] = await Promise.allSettled([
        apiJson<BillingOverview>('/api/v1/billing/overview'),
        apiJson<CreditsData>('/api/v1/billing/credits'),
        apiJson<{ allocations: CreditAllocation[] }>('/api/v1/org/billing/credits/allocations'),
        apiJson<ProcurementData>('/api/v1/org/procurement'),
        apiJson<{ listings: MarketplaceListing[] }>('/api/v1/billing/marketplace'),
        apiJson<{ purchases: MarketplacePurchase[] }>('/api/v1/billing/marketplace/purchases'),
        apiJson<{ members: OrgPeople['members']; teams: OrgPeople['teams'] }>('/api/v1/org/overview'),
        apiJson<AutoTopupData>('/api/v1/billing/credits/auto-topup'),
      ]);
      if (ovRes.status === 'rejected') throw ovRes.reason;
      if (crRes.status === 'rejected') throw crRes.reason;
      const ov = ovRes.value;

      const missing: string[] = [];
      if (topupRes.status === 'fulfilled') {
        const topup = topupRes.value;
        setAutoTopup(topup);
        const packageId = topup.mandate?.packageId ?? crRes.value.packages[0]?.id ?? '';
        const paymentMethodId = topup.mandate?.paymentMethodId ?? ov.paymentMethods?.find((m) => m.status === 'active' && m.provider === 'paystack')?.id ?? '';
        setAutoForm({
          enabled: topup.mandate?.enabled ?? false,
          packageId,
          paymentMethodId,
          thresholdCredits: String(topup.mandate?.thresholdCredits ?? 20),
          monthlyMaxCharges: String(topup.mandate?.monthlyMaxCharges ?? 1),
          monthlyMaxSpendMinor: String(topup.mandate?.monthlyMaxSpendMinor ?? crRes.value.packages[0]?.priceMinor ?? ''),
          contactEmail: topup.mandate?.contactEmail ?? ov.billingProfile?.billingEmail ?? '',
          consent: false,
        });
      } else {
        missing.push('auto top-up settings');
        setAutoTopup(null);
      }
      setAllocations(allocRes.status === 'fulfilled' ? allocRes.value.allocations ?? [] : (missing.push('credit allocations'), []));
      setProcurement(procRes.status === 'fulfilled' ? procRes.value : (missing.push('procurement records'), null));
      setMarketplace(
        mktRes.status === 'fulfilled' || mktPurchasesRes.status === 'fulfilled'
          ? {
              listings: mktRes.status === 'fulfilled' ? mktRes.value.listings ?? [] : (missing.push('marketplace listings'), []),
              purchases: mktPurchasesRes.status === 'fulfilled' ? mktPurchasesRes.value.purchases ?? [] : (missing.push('marketplace purchases'), []),
            }
          : null,
      );
      if (peopleRes.status === 'fulfilled') {
        setPeople({
          members: (peopleRes.value.members ?? []).filter((m) => m.status === 'active' && m.userId),
          teams: peopleRes.value.teams ?? [],
        });
      } else {
        missing.push('member and team directory');
        setPeople({ members: [], teams: [] });
      }
      setPartialErrors(missing);
      setOverview(ov);
      setCredits(crRes.value);
      if (ov.billingProfile) {
        setProfile({
          legalName: ov.billingProfile.legalName,
          billingEmail: ov.billingProfile.billingEmail,
          addressLine: ov.billingProfile.addressLine,
          city: ov.billingProfile.city,
          country: ov.billingProfile.country,
          taxId: ov.billingProfile.taxId,
          preferredCurrency: ov.billingProfile.preferredCurrency,
        });
      }
    } catch (err) {
      setError(readErrorMessage(err, 'Unable to load billing.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A Paystack live checkout for a credit package or marketplace purchase
  // returns to billing with a reference. Confirmation is asynchronous via the
  // verified webhook, so refresh once shortly after landing and let the user
  // refresh again instead of claiming a success we cannot verify here.
  useEffect(() => {
    if (!paymentReference) return;
    const timer = window.setTimeout(() => void load(), 3500);
    return () => window.clearTimeout(timer);
  }, [paymentReference, load]);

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

  const saveProfile = async () => {
    setProfileAttempted(true);
    const legalName = profile.legalName.trim();
    const billingEmail = profile.billingEmail.trim();
    if (legalName.length < 2 || legalName.length > 160) {
      pushToast('Enter a legal name between 2 and 160 characters.', 'danger');
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(billingEmail)) {
      pushToast('Enter a valid billing email address.', 'danger');
      return;
    }
    await runAction('profile', async () => {
      try {
        await apiJson('/api/v1/billing/profile', { method: 'PUT', body: JSON.stringify({ ...profile, legalName, billingEmail }) });
        pushToast('Billing profile saved.', 'ok');
        setProfileAttempted(false);
        await load();
      } catch (err) {
        pushToast(readErrorMessage(err, 'Unable to save billing profile.'), 'danger');
      }
    });
  };

  const cancelSubscription = async () => {
    setBusy('cancel');
    try {
      await apiJson('/api/v1/billing/subscription/cancel', {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason.trim() || 'Requested by workspace admin', reasonCode: cancelReasonCode, offeredAlternative }),
      });
      pushToast('Cancellation scheduled for the end of the current period.', 'ok');
      await load();
    } catch (err) {
      pushToast(readErrorMessage(err, 'Unable to schedule cancellation.'), 'danger');
    } finally {
      setBusy(null);
    }
  };

  const resumeSubscription = async () => {
    await runAction('resume', async () => {
      try {
        await apiJson('/api/v1/billing/subscription/resume', { method: 'POST' });
        pushToast('Subscription renewal resumed.', 'ok');
        await load();
      } catch (err) {
        pushToast(readErrorMessage(err, 'Unable to resume subscription.'), 'danger');
      }
    });
  };

  const setDefaultMethod = async (id: string) => {
    await runAction(`default:${id}`, async () => {
      try {
        await apiJson(`/api/v1/billing/payment-methods/${id}/default`, { method: 'PATCH' });
        pushToast('Default payment method updated.', 'ok');
        await load();
      } catch (err) {
        pushToast(readErrorMessage(err, 'Unable to set default payment method.'), 'danger');
      }
    });
  };

  const removeMethod = async (id: string) => {
    await runAction(`remove:${id}`, async () => {
      try {
        await apiJson(`/api/v1/billing/payment-methods/${id}`, { method: 'DELETE' });
        pushToast('Payment method removed.', 'ok');
        await load();
      } catch (err) {
        pushToast(readErrorMessage(err, 'Unable to remove payment method.'), 'danger');
      }
    });
  };

  const allocateCredits = async () => {
    setAllocationError(null);
    if (!allocationForm.targetId) {
      setAllocationError(`Select a ${allocationForm.targetType === 'user' ? 'member' : 'team'} to receive this budget.`);
      return;
    }
    if (!isPositiveInteger(allocationForm.amount)) {
      setAllocationError('Credit amount must be a whole number greater than 0.');
      return;
    }
    if (allocationForm.expiresAt && Number.isNaN(new Date(allocationForm.expiresAt).getTime())) {
      setAllocationError('Enter a valid expiry date or leave it blank.');
      return;
    }
    await runAction('allocate', async () => {
      try {
        await apiJson('/api/v1/org/billing/credits/allocations', {
          method: 'POST',
          body: JSON.stringify({
            ...(allocationForm.targetType === 'user' ? { userId: allocationForm.targetId } : { teamId: allocationForm.targetId }),
            amount: Number(allocationForm.amount),
            expiresAt: allocationForm.expiresAt ? new Date(allocationForm.expiresAt).toISOString() : null,
          }),
        });
        pushToast('Credit budget created. Applicable credit-funded overage is now capped by it.', 'ok');
        setAllocationForm({ targetType: allocationForm.targetType, targetId: '', amount: '100', expiresAt: '' });
        await load();
      } catch (err) {
        setAllocationError(readErrorMessage(err, 'Unable to record credit earmark.'));
      }
    });
  };

  const saveAutoTopup = async () => {
    setAutoError(null);
    if (!autoForm.enabled) {
      if (!autoTopup?.mandate) {
        setAutoError('No auto top-up mandate exists to disable.');
        return;
      }
      await runAction('auto-topup', async () => {
        try {
          await apiJson('/api/v1/billing/credits/auto-topup', { method: 'PUT', body: JSON.stringify({ enabled: false, consent: false }) });
          pushToast('Auto top-up disabled. No further automatic charges will be initiated.', 'ok');
          await load();
        } catch (err) {
          setAutoError(readErrorMessage(err, 'Unable to disable auto top-up.'));
        }
      });
      return;
    }
    if (!autoForm.packageId || !autoForm.paymentMethodId) {
      setAutoError('Choose a credit package and an active saved card.');
      return;
    }
    if (!isNonNegativeInteger(autoForm.thresholdCredits) || !/^\d+$/.test(autoForm.monthlyMaxCharges) || Number(autoForm.monthlyMaxCharges) < 1 || Number(autoForm.monthlyMaxCharges) > 20) {
      setAutoError('Enter a whole-number threshold and 1–20 maximum attempts per month.');
      return;
    }
    if (!isPositiveInteger(autoForm.monthlyMaxSpendMinor)) {
      setAutoError('Enter a positive monthly maximum spend in minor units.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(autoForm.contactEmail.trim())) {
      setAutoError('Enter a valid receipt email for successful automatic charges.');
      return;
    }
    if (!autoForm.consent) {
      setAutoError('Tick the explicit consent checkbox to enable automatic charges.');
      return;
    }
    await runAction('auto-topup', async () => {
      try {
        await apiJson('/api/v1/billing/credits/auto-topup', {
          method: 'PUT',
          body: JSON.stringify({
            enabled: true,
            packageId: autoForm.packageId,
            paymentMethodId: autoForm.paymentMethodId,
            thresholdCredits: Number(autoForm.thresholdCredits),
            monthlyMaxCharges: Number(autoForm.monthlyMaxCharges),
            monthlyMaxSpendMinor: Number(autoForm.monthlyMaxSpendMinor),
            contactEmail: autoForm.contactEmail.trim(),
            consent: true,
          }),
        });
        pushToast('Auto top-up enabled with your explicit consent and monthly limits.', 'ok');
        await load();
      } catch (err) {
        setAutoError(readErrorMessage(err, 'Unable to save auto top-up settings.'));
      }
    });
  };

  const createCostCenter = async () => {
    setProcurementError(null);
    if (procurementForm.costCenterName.trim().length < 2) return setProcurementError('Cost center name must be at least 2 characters.');
    if (!isNonNegativeInteger(procurementForm.costCenterBudget)) return setProcurementError('Cost center budget must be a whole number of minor units (0 or more).');
    await runAction('cost-center', async () => {
      try {
        await apiJson('/api/v1/org/procurement/cost-centers', {
          method: 'POST',
          body: JSON.stringify({ name: procurementForm.costCenterName.trim(), budgetMinor: Number(procurementForm.costCenterBudget), currency: 'USD' }),
        });
        pushToast('Cost center created.', 'ok');
        setProcurementForm({ ...procurementForm, costCenterName: '', costCenterBudget: '0' });
        await load();
      } catch (err) {
        setProcurementError(readErrorMessage(err, 'Unable to create cost center.'));
      }
    });
  };

  const createSpendingApproval = async () => {
    setProcurementError(null);
    if (!isPositiveInteger(procurementForm.approvalAmount)) return setProcurementError('Approval amount must be a whole number of minor units greater than 0.');
    if (procurementForm.approvalReason.trim().length < 2) return setProcurementError('Describe what the spending request is for (at least 2 characters).');
    await runAction('approval', async () => {
      try {
        await apiJson('/api/v1/org/procurement/spending-approvals', {
          method: 'POST',
          body: JSON.stringify({
            costCenterId: procurementForm.approvalCostCenterId || null,
            amountMinor: Number(procurementForm.approvalAmount),
            currency: 'USD',
            reason: procurementForm.approvalReason.trim(),
          }),
        });
        pushToast('Spending approval requested. Another workspace admin must approve it.', 'ok');
        setProcurementForm({ ...procurementForm, approvalAmount: '100', approvalReason: '', approvalCostCenterId: '' });
        await load();
      } catch (err) {
        setProcurementError(readErrorMessage(err, 'Unable to request spending approval.'));
      }
    });
  };

  const createPurchaseOrder = async () => {
    setProcurementError(null);
    if (!procurementForm.poNumber.trim()) return setProcurementError('Enter a purchase order number.');
    if (!isPositiveInteger(procurementForm.poAmount)) return setProcurementError('Purchase order amount must be a whole number of minor units greater than 0.');
    await runAction('po', async () => {
      try {
        await apiJson('/api/v1/org/procurement/purchase-orders', {
          method: 'POST',
          body: JSON.stringify({ poNumber: procurementForm.poNumber.trim(), amountMinor: Number(procurementForm.poAmount), currency: 'USD' }),
        });
        pushToast('Purchase order recorded.', 'ok');
        setProcurementForm({ ...procurementForm, poNumber: '', poAmount: '0' });
        await load();
      } catch (err) {
        setProcurementError(readErrorMessage(err, 'Unable to create purchase order.'));
      }
    });
  };

  const createWorkspaceLicense = async () => {
    setProcurementError(null);
    if (!isPositiveInteger(licenseForm.seats)) return setProcurementError('Workspace seats must be a whole number greater than 0.');
    if (!isNonNegativeInteger(licenseForm.price)) return setProcurementError('License price must be a whole number of minor units (0 or more).');
    await runAction('workspace-license', async () => {
      try {
        await apiJson('/api/v1/org/procurement/workspace-licenses', {
          method: 'POST',
          body: JSON.stringify({ seats: Number(licenseForm.seats), priceMinor: Number(licenseForm.price), currency: 'USD' }),
        });
        pushToast('Workspace license created.', 'ok');
        setLicenseForm({ ...licenseForm, seats: '1', price: '0' });
        await load();
      } catch (err) {
        setProcurementError(readErrorMessage(err, 'Unable to create workspace license.'));
      }
    });
  };

  const createWhiteLabel = async () => {
    setProcurementError(null);
    if (licenseForm.brandName.trim().length < 2) return setProcurementError('Enter the white-label brand name (at least 2 characters).');
    if (!isNonNegativeInteger(licenseForm.annualFee)) return setProcurementError('Annual fee must be a whole number of minor units (0 or more).');
    await runAction('white-label', async () => {
      try {
        await apiJson('/api/v1/org/procurement/white-label-licenses', {
          method: 'POST',
          body: JSON.stringify({ brandName: licenseForm.brandName.trim(), annualFeeMinor: Number(licenseForm.annualFee), currency: 'USD' }),
        });
        pushToast('White-label license requested. A platform administrator must activate it.', 'ok');
        setLicenseForm({ ...licenseForm, brandName: '', annualFee: '0' });
        await load();
      } catch (err) {
        setProcurementError(readErrorMessage(err, 'Unable to request white-label license.'));
      }
    });
  };

  const decideSpendingApproval = async (id: string, status: 'approved' | 'rejected') => {
    await runAction(`approval:${id}`, async () => {
      try {
        await apiJson(`/api/v1/org/procurement/spending-approvals/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
        pushToast(`Spending approval ${status}.`, 'ok');
        await load();
      } catch (err) {
        pushToast(readErrorMessage(err, 'Unable to update spending approval.'), 'danger');
      }
    });
  };

  const buyMarketplaceListing = async (listing: MarketplaceListing) => {
    await runAction(`listing:${listing.id}`, async () => {
      try {
        const result = await apiJson<{ mode: string; reference: string; authorizationUrl?: string }>(`/api/v1/billing/marketplace/listings/${listing.id}/checkout`, { method: 'POST' });
        if (result.mode === 'sandbox') {
          await apiJson('/api/v1/billing/marketplace/purchases/sandbox-complete', { method: 'POST', body: JSON.stringify({ reference: result.reference }) });
          pushToast('Sandbox marketplace purchase completed.', 'ok');
          await load();
          return;
        }
        if (result.authorizationUrl) {
          window.location.href = result.authorizationUrl;
          return;
        }
        pushToast('Paystack did not return a payment link. No purchase was started.', 'danger');
      } catch (err) {
        pushToast(readErrorMessage(err, 'Unable to start marketplace purchase.'), 'danger');
      }
    });
  };

  const buyCredits = async (pkg: CreditsData['packages'][number]) => {
    await runAction(`credit:${pkg.id}`, async () => {
      try {
        const result = await apiJson<{ mode: string; reference: string; authorizationUrl?: string }>(`/api/v1/billing/credits/packages/${pkg.id}/checkout`, { method: 'POST' });
        if (result.mode === 'sandbox') {
          // The backend intentionally exposes no sandbox settlement route for
          // credit packages, so a sandbox click would leave a dangling
          // transaction. Tell the truth instead of showing a false success.
          pushToast('Sandbox credit purchases are not settled in demonstration sessions. No credits were added.', 'info');
          return;
        }
        if (result.authorizationUrl) {
          window.location.href = result.authorizationUrl;
          return;
        }
        pushToast('Paystack did not return a payment link. No credit purchase was started.', 'danger');
      } catch (err) {
        pushToast(readErrorMessage(err, 'Unable to start credit purchase.'), 'danger');
      }
    });
  };

  const downloadInvoice = async (invoiceId: string) => {
    await runAction(`invoice:${invoiceId}`, async () => {
      try {
        await apiDownload(`/api/v1/billing/invoices/${invoiceId}/pdf`, `invoice-${invoiceId}.pdf`);
      } catch (err) {
        pushToast(readErrorMessage(err, 'Unable to download invoice.'), 'danger');
      }
    });
  };

  const activeMembers = people.members;
  const teams = people.teams;

  const allocatedTotal = useMemo(
    () => allocations.filter((a) => !a.expiresAt || new Date(a.expiresAt).getTime() > Date.now()).reduce((sum, a) => sum + Number(a.amount || 0), 0),
    [allocations],
  );
  const walletTotal = credits?.wallet.totalBalance ?? 0;
  const unallocated = Math.max(0, walletTotal - allocatedTotal);

  const memberLabel = (userId: string | null) => {
    if (!userId) return 'Unassigned user';
    const member = activeMembers.find((m) => m.userId === userId);
    return member ? `${member.displayName} (${member.email})` : `User ${userId}`;
  };
  const teamLabel = (teamId: string | null) => {
    if (!teamId) return 'Unassigned team';
    const team = teams.find((t) => t.id === teamId);
    return team ? team.name : `Team ${teamId}`;
  };
  const addonName = (key: string) => overview?.addons?.find((a) => a.key === key)?.name || key;

  if (loading && !overview) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }
  if (error || !overview) {
    return (
      <Alert tone="danger" title="Billing unavailable">
        <p>{error || 'Unable to load billing.'}</p>
        <Button size="sm" variant="secondary" className="mt-2" onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" /> Try again
        </Button>
      </Alert>
    );
  }

  const sub = overview.subscription;
  const plan = overview.plans.find((p) => p.key === sub?.planKey);
  const profileNameError = profile.legalName.trim().length < 2 ? 'Enter the legal entity name (at least 2 characters).' : null;
  const profileEmailError = !/^\S+@\S+\.\S+$/.test(profile.billingEmail.trim()) ? 'Enter a valid billing email address.' : null;
  const hasActiveSubscription = Boolean(sub) && ['active', 'trialing', 'past_due'].includes(sub!.status);
  const isSandbox = overview.isSandbox;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Settings"
        title="Billing & Subscription"
        description="Plan, usage, credits, invoices and payment details for this workspace."
        actions={
          <Link to="/org/overview" className={LINK_BUTTON_SECONDARY}>
            <ArrowLeft className="h-3.5 w-3.5" /> Back to workspace
          </Link>
        }
      />
      <nav aria-label="Billing sections" className="flex flex-wrap gap-2">
        {SECTIONS.map((item) => (
          <Link
            key={item.key}
            to={`/org/billing/${item.key}`}
            aria-current={section === item.key ? 'page' : undefined}
            className={clsx(NAV_BUTTON_BASE, section === item.key ? 'bg-accent text-accent-ink' : 'border border-line-strong bg-surface text-ink hover:bg-surface-hover')}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      {partialErrors.length > 0 && (
        <Alert tone="warn" title="Some billing sections could not be loaded">
          <p>{partialErrors.join(', ')} unavailable. Other sections are still usable.</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" /> Retry reload
          </Button>
        </Alert>
      )}

      <Alert tone="info" title="No-refund policy">
        <p>
          All payments are final and non-refundable. Tessera does not offer cash refunds, partial-period refunds, or
          credits for unused time. Cancelling stops future renewals and paid access continues through the end of the
          current billing period.{' '}
          <Link to="/refund-policy" className="font-medium underline">Read the no-refund policy</Link>.
        </p>
      </Alert>

      {paymentReference && (
        <Alert tone="info" title="Confirming your payment with Paystack">
          <p>
            Reference <span className="break-all font-mono">{paymentReference}</span>. Credits and marketplace purchases are
            added once Paystack's verified webhook settles the charge. Refresh below if this page does not update on its own.
          </p>
          <Button size="sm" variant="secondary" className="mt-2" loading={loading} onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh status
          </Button>
        </Alert>
      )}

      {section === 'overview' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-3">
            <p className="text-xs uppercase tracking-wider text-ink-muted">Current subscription</p>
            <h2 className="font-display text-2xl text-ink">{sub ? `${sub.planName} · ${sub.billingCycle}` : 'No subscription'}</h2>
            {sub ? (
              <>
                <StatusLine tone={sub.cancelAtPeriodEnd ? 'warn' : sub.status === 'active' ? 'ok' : 'warn'} label={sub.cancelAtPeriodEnd ? 'Cancels at period end' : sub.status} />
                <p className="text-sm text-ink-muted">Next renewal: {sub.renewsAt ? new Date(sub.renewsAt).toLocaleDateString() : 'No renewal date'}</p>
                <p className="text-sm text-ink-muted">Seats: {sub.seatsUsed}/{sub.seatLimit} used</p>
                <p className="text-sm text-ink-muted">Monthly price: ${sub.monthlyPriceUsd}</p>
              </>
            ) : (
              <p className="text-sm text-ink-muted">Choose a plan to activate intelligence workflows.</p>
            )}
            <div className="flex flex-wrap gap-2 pt-2">
              <Link to="/org/billing/plan" className={LINK_BUTTON_PRIMARY}>Compare plans</Link>
              <Link to="/org/checkout" className={LINK_BUTTON_SECONDARY}>Checkout</Link>
            </div>
          </Surface>
          <Surface className="space-y-3">
            <p className="text-xs uppercase tracking-wider text-ink-muted">Credits</p>
            <p className="font-mono text-3xl text-ink">{credits?.wallet.totalBalance.toLocaleString() ?? 0}</p>
            <p className="text-xs text-ink-muted">Purchased {credits?.wallet.purchasedBalance ?? 0} · Promotional {credits?.wallet.promotionalBalance ?? 0} · Granted {credits?.wallet.grantedBalance ?? 0}</p>
            <p className="text-xs text-ink-muted">Credits are drawn down when metered usage exceeds plan allowances for AI tasks, discovery runs, mutual introductions, and A2A requests.</p>
            <Link to="/org/billing/credits" className={LINK_BUTTON_SECONDARY}>Open credit wallet</Link>
          </Surface>
          <Surface className="space-y-3 lg:col-span-2">
            <p className="text-xs uppercase tracking-wider text-ink-muted">Usage this period</p>
            {overview.usage.length === 0 ? (
              <p className="text-xs text-ink-muted">No metered usage recorded for this period.</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {overview.usage.map((u) => {
                  const pct = usageBarPercent(u.quantity, u.limitValue);
                  return (
                    <div key={u.metricKey} className="space-y-1">
                      <div className="flex justify-between gap-2 text-xs">
                        <span className="text-ink">{u.label}</span>
                        <span className="font-mono text-ink-muted">{u.quantity} / {Number.isFinite(u.limitValue) ? formatUsageLimit(u.limitValue) : 'Unlimited'}</span>
                      </div>
                      <div className="h-2 rounded bg-surface-muted"><div className="h-2 rounded bg-accent" style={{ width: `${pct}%` }} /></div>
                    </div>
                  );
                })}
              </div>
            )}
          </Surface>
          <Surface className="space-y-3 lg:col-span-2">
            <h2 className="text-sm font-semibold text-ink">Automatic credit top-up</h2>
            <p className="text-xs text-ink-muted">
              Optional explicit-consent top-up using an active saved card. When enabled, the billing worker may charge the selected package once usable credits are at or below your threshold, within your monthly attempt and spend limits. Failed attempts count toward the attempt limit; an unknown charge blocks further automatic attempts and must be reconciled. You can disable future charges at any time. Current usable credits: {autoTopup?.usableCredits ?? 0}.
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Automatic top-up">
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input type="checkbox" checked={autoForm.enabled} onChange={(e) => setAutoForm({ ...autoForm, enabled: e.target.checked })} />
                  Enabled
                </label>
              </Field>
              <Field label="Credit package">
                <Select value={autoForm.packageId} disabled={!autoForm.enabled} onChange={(e) => setAutoForm({ ...autoForm, packageId: e.target.value, monthlyMaxSpendMinor: String(credits?.packages.find((p) => p.id === e.target.value)?.priceMinor ?? autoForm.monthlyMaxSpendMinor) })}>
                  <option value="">Select a package…</option>
                  {(credits?.packages ?? []).map((pkg) => <option key={pkg.id} value={pkg.id}>{pkg.name} · {pkg.credits.toLocaleString()} credits · {formatCurrencyMinor(pkg.priceMinor, pkg.currency)}</option>)}
                </Select>
              </Field>
              <Field label="Saved card" hint="Only active reusable card payment methods for this organisation can be selected.">
                <Select value={autoForm.paymentMethodId} disabled={!autoForm.enabled} onChange={(e) => setAutoForm({ ...autoForm, paymentMethodId: e.target.value })}>
                  <option value="">Select a card…</option>
                  {(overview.paymentMethods ?? []).filter((m) => m.status === 'active' && m.provider === 'paystack').map((m) => <option key={m.id} value={m.id}>{m.brand} ending {m.last4}</option>)}
                </Select>
              </Field>
              <Field label="Trigger at or below (usable credits)">
                <Input type="number" min={0} step={1} disabled={!autoForm.enabled} value={autoForm.thresholdCredits} onChange={(e) => setAutoForm({ ...autoForm, thresholdCredits: e.target.value })} />
              </Field>
              <Field label="Maximum attempts per month" hint="1–20; failed attempts count too.">
                <Input type="number" min={1} max={20} step={1} disabled={!autoForm.enabled} value={autoForm.monthlyMaxCharges} onChange={(e) => setAutoForm({ ...autoForm, monthlyMaxCharges: e.target.value })} />
              </Field>
              <Field label="Maximum spend per month (minor units)">
                <Input type="number" min={1} step={1} disabled={!autoForm.enabled} value={autoForm.monthlyMaxSpendMinor} onChange={(e) => setAutoForm({ ...autoForm, monthlyMaxSpendMinor: e.target.value })} />
              </Field>
              <Field label="Receipt email">
                <Input type="email" disabled={!autoForm.enabled} value={autoForm.contactEmail} onChange={(e) => setAutoForm({ ...autoForm, contactEmail: e.target.value })} />
              </Field>
            </div>
            {autoForm.enabled && (
              <label className="flex items-start gap-2 text-xs leading-relaxed text-ink-muted">
                <input type="checkbox" className="mt-0.5" checked={autoForm.consent} onChange={(e) => setAutoForm({ ...autoForm, consent: e.target.checked })} />
                <span>I authorise Tessera to automatically charge the selected saved card for the selected credit package when my usable credits reach the threshold, up to the attempt and spend limits above. I understand charges are final once verified and can disable future automatic top-ups here at any time.</span>
              </label>
            )}
            {autoError && <p role="alert" className="text-xs text-tone-danger">{autoError}</p>}
            <Button size="sm" loading={busy === 'auto-topup'} onClick={() => void saveAutoTopup()}>{autoForm.enabled ? 'Enable automatic top-up' : 'Disable automatic top-up'}</Button>
            {(autoTopup?.attempts ?? []).length > 0 && (
              <div className="space-y-1">
                <h3 className="text-xs font-semibold text-ink">Recent automatic attempts</h3>
                {(autoTopup?.attempts ?? []).map((a) => (
                  <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                    <span className="min-w-0 break-all">{a.reference} · {a.credits.toLocaleString()} credits · {formatCurrencyMinor(a.amountMinor, a.currency)}</span>
                    <span className="flex items-center gap-2"><StatusLine tone={statusTone(a.status)} label={a.status} /><span className="text-ink-muted">{new Date(a.createdAt).toLocaleDateString()}</span></span>
                  </div>
                ))}
              </div>
            )}
          </Surface>
        </div>
      )}

      {section === 'plan' && (
        <div className="grid gap-4 md:grid-cols-2">
          {overview.plans.filter((p) => p.monthlyUsd != null && p.monthlyUsd > 0).map((p) => (
            <Surface key={p.key} className="flex flex-col justify-between gap-4">
              <div>
                <h3 className="font-display text-xl text-ink">{p.name}</h3>
                <p className="text-xs text-ink-muted">{p.tagline}</p>
                <p className="mt-2 font-mono text-lg text-ink">${p.monthlyUsd}/mo</p>
                <p className="text-xs text-ink-muted">{p.includedSeats} included seats · {p.annualDiscountPercent}% annual discount</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link to={`/checkout?plan=${p.key}&cycle=${sub?.billingCycle || 'annual'}`} className={LINK_BUTTON_PRIMARY}>
                  Choose {p.name}
                </Link>
                {plan?.key === p.key && <StatusLine tone="ok" label="Current plan" />}
              </div>
            </Surface>
          ))}
          {overview.plans.filter((p) => p.monthlyUsd != null && p.monthlyUsd > 0).length === 0 && (
            <Alert tone="warn" title="No self-serve plans available">No active plans are published for checkout. Contact support if this persists.</Alert>
          )}
        </div>
      )}

      {section === 'usage' && (
        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">Usage and allowances</h2>
          {overview.usage.length === 0 && <p className="text-xs text-ink-muted">No metered usage recorded for this period.</p>}
          {overview.usage.map((u) => (
            <div key={u.metricKey} className="space-y-1 border-b border-line pb-3 last:border-0">
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <span>{u.label}</span>
                <span className="font-mono">{u.quantity} / {Number.isFinite(u.limitValue) ? formatUsageLimit(u.limitValue) : 'Unlimited'} {u.unit}</span>
              </div>
              <div className="h-2 rounded bg-surface-muted"><div className="h-2 rounded bg-accent" style={{ width: `${usageBarPercent(u.quantity, u.limitValue)}%` }} /></div>
              {u.overLimit && <p className="text-xs text-warn">Allowance exhausted. Upgrade or purchase credits to continue.</p>}
            </div>
          ))}
        </Surface>
      )}

      {section === 'credits' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Credit wallet</h2>
            <p className="font-mono text-3xl">{walletTotal.toLocaleString()}</p>
            <p className="text-xs text-ink-muted">Purchased {credits?.wallet.purchasedBalance ?? 0} · Promotional {credits?.wallet.promotionalBalance ?? 0} · Granted {credits?.wallet.grantedBalance ?? 0}</p>
            <p className="text-xs text-ink-muted">Credits are consumed when metered usage exceeds plan allowances for AI tasks, discovery runs, mutual introductions, and A2A requests.</p>
            <p className="text-xs text-ink-muted">Earmarked for planning: {allocatedTotal.toLocaleString()} · Not earmarked: {unallocated.toLocaleString()}</p>
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Credit packages</h2>
            {isSandbox && (
              <p className="rounded-[4px] border border-line bg-surface-muted p-2 text-xs text-ink-muted">
                Demonstration workspaces cannot settle credit package purchases. Ask a platform administrator to grant credits
                for this sandbox workspace.
              </p>
            )}
            {credits?.packages.length ? (
              credits.packages.map((pkg) => (
                <div key={pkg.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-2 last:border-0">
                  <div className="min-w-0">
                    <p className="text-sm text-ink">{pkg.name}</p>
                    <p className="text-xs text-ink-muted">
                      {pkg.credits.toLocaleString()} credits · {formatCurrencyMinor(pkg.priceMinor, pkg.currency)}
                      {pkg.expiresInDays ? ` · expires after ${pkg.expiresInDays} days` : ''}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    disabled={isSandbox}
                    loading={busy === `credit:${pkg.id}`}
                    title={isSandbox ? 'Credit package checkout is unavailable in the sandbox demo.' : undefined}
                    onClick={() => {
                      setConfirmAction({
                        title: `Buy ${pkg.name}?`,
                        description: `${pkg.credits.toLocaleString()} credits for ${formatCurrencyMinor(pkg.priceMinor, pkg.currency)}. You will be redirected to Paystack to pay; credits are added after the charge is verified.`,
                        confirmLabel: 'Continue to Paystack',
                        run: () => buyCredits(pkg),
                      });
                    }}
                  >
                    <CreditCard className="h-3.5 w-3.5" /> Buy
                  </Button>
                </div>
              ))
            ) : (
              <p className="text-xs text-ink-muted">No credit packages are configured.</p>
            )}
          </Surface>
          <Surface className="space-y-2 lg:col-span-2">
            <h2 className="text-sm font-semibold text-ink">Credit history</h2>
            {(credits?.transactions ?? []).length === 0 ? (
              <p className="text-xs text-ink-muted">No credit transactions yet.</p>
            ) : (
              credits!.transactions.map((tx) => (
                <div key={tx.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                  <span className="min-w-0">
                    {tx.reason || tx.kind}
                    <span className="ml-2 text-ink-muted">{new Date(tx.createdAt).toLocaleDateString()}</span>
                  </span>
                  <span className={tx.amount < 0 ? 'text-warn' : 'text-ok'}>{tx.amount > 0 ? '+' : ''}{tx.amount}</span>
                </div>
              ))
            )}
          </Surface>
          <Surface className="space-y-3 lg:col-span-2">
            <h2 className="text-sm font-semibold text-ink">Credit budgets</h2>
            <p className="text-xs text-ink-muted">
              A budget caps how many credits a specific member or team may spend on credit-funded overage from the shared workspace wallet.
              When a member has both a personal budget and a team budget, both limits apply. With no active budget, the shared wallet alone
              limits spending. Remaining budget capacity counts against the unallocated balance, budgets expire automatically on their end date,
              and are released as usage is refunded. Exactly one recipient is required.
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Allocate to">
                <Select
                  value={allocationForm.targetType}
                  onChange={(e) => setAllocationForm({ ...allocationForm, targetType: e.target.value as 'user' | 'team', targetId: '' })}
                >
                  <option value="user">Member</option>
                  <option value="team">Team</option>
                </Select>
              </Field>
              <Field
                label={allocationForm.targetType === 'user' ? 'Member' : 'Team'}
                hint={people.members.length === 0 && people.teams.length === 0 ? 'Directory unavailable. Retry reload above.' : undefined}
              >
                <Select
                  value={allocationForm.targetId}
                  onChange={(e) => setAllocationForm({ ...allocationForm, targetId: e.target.value })}
                >
                  <option value="">Select…</option>
                  {allocationForm.targetType === 'user'
                    ? activeMembers.map((m) => <option key={m.userId} value={m.userId}>{m.displayName} ({m.email})</option>)
                    : teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              </Field>
              <Field label="Amount (credits)" error={allocationError && !isPositiveInteger(allocationForm.amount) ? 'Enter a whole number greater than 0.' : undefined}>
                <Input
                  type="number"
                  min={1}
                  step={1}
                  value={allocationForm.amount}
                  onChange={(e) => setAllocationForm({ ...allocationForm, amount: e.target.value })}
                />
              </Field>
              <Field label="Expires at (optional)">
                <Input type="datetime-local" value={allocationForm.expiresAt} onChange={(e) => setAllocationForm({ ...allocationForm, expiresAt: e.target.value })} />
              </Field>
            </div>
            {allocationError && <p role="alert" className="text-xs text-tone-danger">{allocationError}</p>}
            <Button
              size="sm"
              loading={busy === 'allocate'}
              disabled={people.members.length === 0 && people.teams.length === 0}
              onClick={() => void allocateCredits()}
            >
              Create budget
            </Button>
            {allocations.length === 0 ? (
              <p className="text-xs text-ink-muted">No allocations yet.</p>
            ) : (
              allocations.map((a) => (
                <div key={a.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                  <span className="min-w-0 break-words">{a.userId ? memberLabel(a.userId) : teamLabel(a.teamId)}</span>
                  <span>
                    Used {(a.usedCredits ?? 0).toLocaleString()} of {a.amount.toLocaleString()} · {(a.remainingCredits ?? a.amount).toLocaleString()} remaining
                    {a.expiresAt ? ` · expires ${new Date(a.expiresAt).toLocaleDateString()}` : ' · no expiry'}
                  </span>
                </div>
              ))
            )}
          </Surface>
        </div>
      )}

      {section === 'payment' && (
        <Surface className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">Payment methods</h2>
          <p className="text-xs text-ink-muted">The default method is used for subscription renewals. Removing a saved method cannot be undone; if it is the default, another active method becomes the default when one exists.</p>
          {(overview.paymentMethods ?? []).filter((m) => m.status === 'active').length === 0 ? (
            <p className="text-xs text-ink-muted">No saved payment methods. Complete a checkout to store a masked card authorization.</p>
          ) : (
            (overview.paymentMethods ?? []).filter((m) => m.status === 'active').map((m) => (
              <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3 text-xs last:border-0">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{m.brand || 'Card'} •••• {m.last4}</p>
                  <p className="text-ink-muted">{m.expMonth && m.expYear ? `Expires ${m.expMonth}/${m.expYear}` : 'No expiry recorded'} · {m.provider}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {m.isDefault && <StatusLine tone="ok" label="Default" />}
                  {!m.isDefault && (
                    <Button size="sm" variant="secondary" loading={busy === `default:${m.id}`} onClick={() => void setDefaultMethod(m.id)}>Set default</Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={busy === `remove:${m.id}`}
                    onClick={() => setConfirmAction({
                      title: 'Remove payment method?',
                      description: `${m.brand || 'Card'} ending ${m.last4} will be removed from this workspace and can no longer be used for future charges. This cannot be undone.`,
                      confirmLabel: 'Remove method',
                      tone: 'danger',
                      run: () => removeMethod(m.id),
                    })}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            ))
          )}
        </Surface>
      )}

      {section === 'addons' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Active add-ons</h2>
            {(overview.addOnPurchases ?? []).filter((a) => a.status === 'active').length === 0 ? (
              <p className="text-xs text-ink-muted">No active add-ons.</p>
            ) : (
              (overview.addOnPurchases ?? []).filter((a) => a.status === 'active').map((a) => (
                <div key={a.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                  <span>{addonName(a.addonKey)}</span>
                  <span>{a.quantity > 1 ? `${a.quantity} × ` : ''}{a.endsAt ? `ends ${new Date(a.endsAt).toLocaleDateString()}` : 'active'}</span>
                </div>
              ))
            )}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Available add-ons</h2>
            {(overview.addons ?? []).length === 0 && <p className="text-xs text-ink-muted">No add-ons are currently available.</p>}
            {(overview.addons ?? []).map((a) => (
              <div key={a.key} className="flex justify-between gap-3 border-b border-line py-2 text-xs last:border-0">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{a.name}</p>
                  <p className="text-ink-muted">{a.description}</p>
                </div>
                <span className="shrink-0 font-mono">${a.monthlyUsd}/mo</span>
              </div>
            ))}
            <Link to="/org/checkout" className={LINK_BUTTON_SECONDARY}>Add at checkout</Link>
          </Surface>
        </div>
      )}

      {section === 'procurement' && (
        <>
          {procurementError && <Alert tone="danger" title="Check the procurement form">{procurementError}</Alert>}
          <div className="grid gap-4 lg:grid-cols-2">
            <Surface className="space-y-3">
              <h2 className="text-sm font-semibold text-ink">Cost centers</h2>
              {(procurement?.costCenters ?? []).length === 0 ? (
                <p className="text-xs text-ink-muted">No cost centers.</p>
              ) : (
                (procurement?.costCenters ?? []).map((c) => (
                  <div key={c.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                    <span className="min-w-0 break-words">{c.name}</span>
                    <span>{formatCurrencyMinor(c.budgetMinor, c.currency)} · {c.active ? 'active' : 'inactive'}</span>
                  </div>
                ))
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="New cost center"><Input value={procurementForm.costCenterName} onChange={(e) => setProcurementForm({ ...procurementForm, costCenterName: e.target.value })} /></Field>
                <Field label="Budget (minor units)" hint={MINOR_HINT}><Input type="number" min={0} step={1} value={procurementForm.costCenterBudget} onChange={(e) => setProcurementForm({ ...procurementForm, costCenterBudget: e.target.value })} /></Field>
              </div>
              <Button size="sm" variant="secondary" loading={busy === 'cost-center'} onClick={() => void createCostCenter()}>Create cost center</Button>
            </Surface>

            <Surface className="space-y-3">
              <h2 className="text-sm font-semibold text-ink">Spending approvals</h2>
              {(procurement?.spendingApprovals ?? []).length === 0 ? (
                <p className="text-xs text-ink-muted">No spending approvals.</p>
              ) : (
                (procurement?.spendingApprovals ?? []).map((a) => (
                  <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                    <span className="min-w-0 break-words">{a.reason} · {formatCurrencyMinor(a.amountMinor, a.currency)}</span>
                    <span className="flex flex-wrap items-center gap-2">
                      <StatusLine tone={statusTone(a.status)} label={a.status} />
                      {a.status === 'pending' && a.requestedByUserId === currentUserId && (
                        <span className="text-ink-muted">Awaiting another admin</span>
                      )}
                      {a.status === 'pending' && a.requestedByUserId !== currentUserId && (
                        <>
                          <Button size="sm" variant="secondary" loading={busy === `approval:${a.id}`} onClick={() => void decideSpendingApproval(a.id, 'approved')}>Approve</Button>
                          <Button size="sm" variant="ghost" disabled={busy === `approval:${a.id}`} onClick={() => void decideSpendingApproval(a.id, 'rejected')}>Reject</Button>
                        </>
                      )}
                    </span>
                  </div>
                ))
              )}
              <p className="text-xs text-ink-muted">You cannot approve or reject a spending request you created yourself; another workspace admin must decide it.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Amount (minor units)" hint={MINOR_HINT}><Input type="number" min={1} step={1} value={procurementForm.approvalAmount} onChange={(e) => setProcurementForm({ ...procurementForm, approvalAmount: e.target.value })} /></Field>
                <Field label="Reason"><Input value={procurementForm.approvalReason} onChange={(e) => setProcurementForm({ ...procurementForm, approvalReason: e.target.value })} placeholder="Annual security review" /></Field>
                <Field label="Cost center (optional)" className="sm:col-span-2">
                  <Select value={procurementForm.approvalCostCenterId} onChange={(e) => setProcurementForm({ ...procurementForm, approvalCostCenterId: e.target.value })}>
                    <option value="">Unassigned</option>
                    {(procurement?.costCenters ?? []).filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
              </div>
              <Button size="sm" variant="secondary" loading={busy === 'approval'} onClick={() => void createSpendingApproval()}>Request approval</Button>
            </Surface>

            <Surface className="space-y-3">
              <h2 className="text-sm font-semibold text-ink">Purchase orders</h2>
              {(procurement?.purchaseOrders ?? []).length === 0 ? (
                <p className="text-xs text-ink-muted">No purchase orders.</p>
              ) : (
                (procurement?.purchaseOrders ?? []).map((po) => (
                  <div key={po.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                    <span className="min-w-0 break-words">{po.poNumber}</span>
                    <span>{formatCurrencyMinor(po.amountMinor, po.currency)} · {po.status}</span>
                  </div>
                ))
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="PO number"><Input value={procurementForm.poNumber} onChange={(e) => setProcurementForm({ ...procurementForm, poNumber: e.target.value })} placeholder="PO-2027-001" /></Field>
                <Field label="Amount (minor units)" hint={MINOR_HINT}><Input type="number" min={1} step={1} value={procurementForm.poAmount} onChange={(e) => setProcurementForm({ ...procurementForm, poAmount: e.target.value })} /></Field>
              </div>
              <Button size="sm" variant="secondary" loading={busy === 'po'} onClick={() => void createPurchaseOrder()}>Record purchase order</Button>
            </Surface>

            <Surface className="space-y-3">
              <h2 className="text-sm font-semibold text-ink">Licenses</h2>
              {(procurement?.workspaceLicenses ?? []).length === 0 && (procurement?.whiteLabelLicenses ?? []).length === 0 && (
                <p className="text-xs text-ink-muted">No workspace or white-label licenses.</p>
              )}
              {(procurement?.workspaceLicenses ?? []).map((l) => (
                <div key={l.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                  <span>Workspace · {l.seats} seats</span>
                  <span>{formatCurrencyMinor(l.priceMinor, l.currency)} · {l.status}</span>
                </div>
              ))}
              {(procurement?.whiteLabelLicenses ?? []).map((l) => (
                <div key={l.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                  <span className="min-w-0 break-words">White-label · {l.brandName}</span>
                  <span>{formatCurrencyMinor(l.annualFeeMinor, l.currency)} · {l.status}</span>
                </div>
              ))}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Workspace seats"><Input type="number" min={1} step={1} value={licenseForm.seats} onChange={(e) => setLicenseForm({ ...licenseForm, seats: e.target.value })} /></Field>
                <Field label="License price (minor units)" hint={MINOR_HINT}><Input type="number" min={0} step={1} value={licenseForm.price} onChange={(e) => setLicenseForm({ ...licenseForm, price: e.target.value })} /></Field>
              </div>
              <Button size="sm" variant="secondary" loading={busy === 'workspace-license'} onClick={() => void createWorkspaceLicense()}>Create workspace license</Button>
              <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
                <Field label="White-label brand name"><Input value={licenseForm.brandName} onChange={(e) => setLicenseForm({ ...licenseForm, brandName: e.target.value })} /></Field>
                <Field label="Annual fee (minor units)" hint={MINOR_HINT}><Input type="number" min={0} step={1} value={licenseForm.annualFee} onChange={(e) => setLicenseForm({ ...licenseForm, annualFee: e.target.value })} /></Field>
              </div>
              <Button size="sm" variant="secondary" loading={busy === 'white-label'} onClick={() => void createWhiteLabel()}>Request white-label license</Button>
              <p className="text-xs text-ink-muted">White-label licenses start as pending and are activated by a platform administrator.</p>
            </Surface>
          </div>
        </>
      )}

      {section === 'marketplace' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Marketplace listings</h2>
            {(marketplace?.listings ?? []).length === 0 ? (
              <p className="text-xs text-ink-muted">No approved marketplace listings.</p>
            ) : (
              (marketplace?.listings ?? []).map((l) => (
                <div key={l.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3 text-xs last:border-0">
                  <div className="min-w-0">
                    <p className="font-medium text-ink">{l.name}</p>
                    <p className="text-ink-muted">{l.description}</p>
                    <p className="text-ink-muted">
                      {l.fulfilmentMode === 'entitlement'
                        ? `Automatic fulfilment: grants ${l.fulfilmentFeatureKey}`
                        : 'Manual fulfilment after payment'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono">{formatCurrencyMinor(l.priceMinor, l.currency)}</span>
                    <Button
                      size="sm"
                      loading={busy === `listing:${l.id}`}
                      onClick={() => setConfirmAction({
                        title: `Buy ${l.name}?`,
                        description: `${formatCurrencyMinor(l.priceMinor, l.currency)} will be charged to this workspace through Paystack. ${isSandbox ? 'This is a synthetic sandbox purchase.' : l.fulfilmentMode === 'entitlement' ? `Payment is verified first, then ${l.fulfilmentFeatureKey} is provisioned automatically.` : 'Payment is verified first; delivery is completed manually by the Tessera team.'}`,
                        confirmLabel: isSandbox ? 'Complete sandbox purchase' : 'Continue to Paystack',
                        run: () => buyMarketplaceListing(l),
                      })}
                    >
                      Buy
                    </Button>
                  </div>
                </div>
              ))
            )}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Purchase history</h2>
            {(marketplace?.purchases ?? []).length === 0 ? (
              <p className="text-xs text-ink-muted">No marketplace purchases.</p>
            ) : (
              (marketplace?.purchases ?? []).map((p) => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                  <div className="min-w-0">
                    <p className="text-ink">{marketplace?.listings.find((l) => l.id === p.listingId)?.name || p.listingId}</p>
                    {p.providerReference && <p className="break-all font-mono text-[11px] text-ink-muted">{p.providerReference}</p>}
                    {p.fulfilledAt && <p className="text-ink-muted">Delivered {new Date(p.fulfilledAt).toLocaleDateString()}</p>}
                  </div>
                  <span className="flex flex-wrap items-center gap-2">
                    <StatusLine tone={statusTone(p.status)} label={p.status} />
                    <StatusLine
                      tone={p.fulfilmentStatus === 'fulfilled' ? 'ok' : 'warn'}
                      label={p.fulfilmentStatus === 'fulfilled' ? 'delivered' : 'awaiting fulfilment'}
                    />
                  </span>
                </div>
              ))
            )}
          </Surface>
        </div>
      )}

      {section === 'invoices' && (
        <Surface className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">Invoices</h2>
          {overview.invoices.length === 0 ? (
            <p className="text-xs text-ink-muted">No invoices yet.</p>
          ) : (
            overview.invoices.map((inv) => (
              <div key={inv.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3 last:border-0">
                <div className="min-w-0">
                  <p className="text-sm text-ink">{inv.invoiceNumber} · {inv.planName}</p>
                  <p className="text-xs text-ink-muted">{new Date(inv.issuedAt).toLocaleDateString()} · {formatCurrencyMinor(inv.amountMinor, inv.currency)}</p>
                  {(inv.creditedMinor ?? 0) > 0 && (
                    <div className="mt-1 space-y-0.5">
                      <p className="text-xs text-ink-muted">
                        Credited {formatCurrencyMinor(inv.creditedMinor ?? 0, inv.currency)} · net {formatCurrencyMinor(Math.max(0, inv.amountMinor - (inv.creditedMinor ?? 0)), inv.currency)}
                      </p>
                      {inv.creditNotes?.map((note) => (
                        <p key={note.id} className="text-xs text-ink-muted">
                          Credit note {note.number} · {formatCurrencyMinor(note.amountMinor, note.currency)} · {note.reason}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <StatusLine tone={inv.status === 'paid' ? 'ok' : inv.status === 'void' ? 'neutral' : 'warn'} label={inv.status} />
                  <Button size="sm" variant="secondary" loading={busy === `invoice:${inv.id}`} onClick={() => void downloadInvoice(inv.id)}>
                    <Download className="h-3.5 w-3.5" /> PDF
                  </Button>
                </div>
              </div>
            ))
          )}
        </Surface>
      )}

      {section === 'profile' && (
        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">Billing profile and tax details</h2>
          <p className="text-xs text-ink-muted">The legal name and billing email appear on invoices. Your country determines which tax configuration applies at checkout.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Legal name" required error={profileAttempted ? profileNameError : null}>
              <Input value={profile.legalName} onChange={(e) => setProfile({ ...profile, legalName: e.target.value })} />
            </Field>
            <Field label="Billing email" required error={profileAttempted ? profileEmailError : null}>
              <Input type="email" value={profile.billingEmail} onChange={(e) => setProfile({ ...profile, billingEmail: e.target.value })} />
            </Field>
            <Field label="Address"><Input value={profile.addressLine} onChange={(e) => setProfile({ ...profile, addressLine: e.target.value })} /></Field>
            <Field label="City"><Input value={profile.city} onChange={(e) => setProfile({ ...profile, city: e.target.value })} /></Field>
            <Field label="Country"><Input value={profile.country} onChange={(e) => setProfile({ ...profile, country: e.target.value })} /></Field>
            <Field label="Tax ID"><Input value={profile.taxId} onChange={(e) => setProfile({ ...profile, taxId: e.target.value })} /></Field>
            <Field label="Preferred currency">
              <Select value={profile.preferredCurrency} onChange={(e) => setProfile({ ...profile, preferredCurrency: e.target.value })}>
                {PROFILE_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
              </Select>
            </Field>
          </div>
          <Button loading={busy === 'profile'} onClick={() => void saveProfile()}>Save billing profile</Button>
          <p className="text-xs text-ink-muted">Payment method: {overview.billingProfile?.lastCardBrand ? `${overview.billingProfile.lastCardBrand} ending ${overview.billingProfile.lastCardLast4}` : 'not on file'}.</p>
        </Surface>
      )}

      {section === 'cancel' && (
        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">Subscription cancellation</h2>
          {!sub ? (
            <Alert tone="info" title="No subscription to cancel">Activate a plan first. There is nothing scheduled for renewal.</Alert>
          ) : sub.cancelAtPeriodEnd ? (
            <>
              <Alert tone="warn" title="Cancellation scheduled">
                Your workspace keeps paid access until {sub.renewsAt ? new Date(sub.renewsAt).toLocaleDateString() : 'the end of the period'}.
                Automatic renewal has been stopped.
              </Alert>
              <Button
                variant="secondary"
                loading={busy === 'resume'}
                onClick={() => setConfirmAction({
                  title: 'Resume automatic renewal?',
                  description: `Your ${sub.planName} subscription will renew on ${sub.renewsAt ? new Date(sub.renewsAt).toLocaleDateString() : 'the next billing date'} and the saved payment method will be charged.`,
                  confirmLabel: 'Resume renewal',
                  run: resumeSubscription,
                })}
              >
                Resume renewal
              </Button>
            </>
          ) : hasActiveSubscription ? (
            <>
              <p className="text-sm text-ink-muted">You can downgrade, reduce seats, or contact support instead. Cancellation stops future renewals, keeps your data, and leaves paid access active until the current period ends. Payments are non-refundable; cancelling does not generate a refund or credit for the current period.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Primary reason">
                  <Select value={cancelReasonCode} onChange={(e) => setCancelReasonCode(e.target.value)}>
                    {CANCELLATION_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                  </Select>
                </Field>
                <Field label="Alternative considered">
                  <Select value={offeredAlternative} onChange={(e) => setOfferedAlternative(e.target.value)}>
                    {ALTERNATIVES.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
                  </Select>
                </Field>
              </div>
              <Field label="Additional detail (optional)">
                <Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Consolidating teams, seasonal pause, etc." maxLength={400} />
              </Field>
              <Button
                variant="secondary"
                loading={busy === 'cancel'}
                onClick={() => setConfirmAction({
                  title: 'Schedule cancellation?',
                  description: `Automatic renewal will stop. Paid access continues until ${sub.renewsAt ? new Date(sub.renewsAt).toLocaleDateString() : 'the end of the current period'}. You can resume renewal before then. No refund is issued for the current period under the no-refund policy. Reason recorded: ${CANCELLATION_REASONS.find((r) => r.value === cancelReasonCode)?.label || cancelReasonCode}.`,
                  confirmLabel: 'Schedule cancellation',
                  tone: 'danger',
                  run: cancelSubscription,
                })}
              >
                Schedule cancellation
              </Button>
            </>
          ) : (
            <>
              <Alert tone="warn" title={`Subscription is ${sub.status}`}>
                This subscription is not active, so there is nothing to cancel. Choose a plan to reactivate your workspace.
              </Alert>
              <Link to="/org/billing/plan" className={LINK_BUTTON_PRIMARY}>Compare plans</Link>
            </>
          )}
        </Surface>
      )}

      <Dialog
        open={Boolean(confirmAction)}
        onClose={() => { if (!confirmBusy) setConfirmAction(null); }}
        title={confirmAction?.title || ''}
        description={confirmAction?.description}
        footer={
          <>
            <Button variant="ghost" disabled={confirmBusy} onClick={() => setConfirmAction(null)}>Cancel</Button>
            <Button
              variant={confirmAction?.tone === 'danger' ? 'danger' : 'primary'}
              loading={confirmBusy}
              onClick={() => void runConfirmed()}
            >
              {confirmAction?.confirmLabel || 'Confirm'}
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-ink-muted">
          Confirm to continue. This action is sent to the billing service and the result will be shown as a notification.
        </p>
      </Dialog>
    </div>
  );
}
