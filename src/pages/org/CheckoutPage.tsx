import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Landmark,
  Lock,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Tag,
} from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { founderContactEmail } from '../../seo/site';
import {
  formatCurrencyMinor,
  type BillingAddonDef,
  type BillingCycle,
  type BillingPlanDef,
  type BillingQuote,
  type CurrencyCode,
  type CurrencyDef,
  type PaystackChannel,
  type PlanKey,
} from '../../domain/billingAndTools';
import {
  Alert,
  Button,
  Dialog,
  Field,
  Input,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  StatusLine,
  Surface,
  useToast,
} from '../../components/ui';

interface BillingOverview {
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

const CHANNELS: Array<{ key: PaystackChannel; label: string; desc: string; icon: typeof CreditCard }> = [
  { key: 'card', label: 'Card', desc: 'Visa, Mastercard, Verve', icon: CreditCard },
  { key: 'bank_transfer', label: 'Bank Transfer', desc: 'Instant virtual account', icon: Landmark },
  { key: 'ussd', label: 'USSD', desc: 'Nigerian bank codes', icon: Smartphone },
  { key: 'mobile_money', label: 'Mobile Money', desc: 'MTN, Vodafone, M-Pesa', icon: Smartphone },
  { key: 'bank', label: 'Direct Bank', desc: 'Pay with bank account', icon: Landmark },
];

const LINK_BUTTON_SECONDARY =
  'inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[4px] border border-line-strong bg-surface px-3 text-xs font-medium text-ink transition-colors hover:bg-surface-hover';
const LINK_BUTTON_PRIMARY =
  'inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[4px] bg-accent px-3 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-hover';

export function CheckoutPage() {
  const [params] = useSearchParams();
  const { pushToast } = useToast();
  const { refreshMe } = useAuth();

  // Self-serve checkout tiers come from the database catalog; Free has no
  // checkout and Enterprise is custom-quote only.
  const initialPlan = (params.get('plan') || 'team') as PlanKey;
  const initialCycle = (params.get('cycle') === 'monthly' ? 'monthly' : 'annual') as BillingCycle;
  const initialCurrency = (params.get('currency')?.toUpperCase() || 'NGN') as CurrencyCode;
  const returnRef = params.get('reference') || params.get('trxref') || '';

  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [planKey, setPlanKey] = useState<PlanKey>(initialPlan);
  const [billingCycle, setBillingCycle] = useState<BillingCycle>(initialCycle);
  const [currency, setCurrency] = useState<CurrencyCode>(initialCurrency);
  const [extraSeats, setExtraSeats] = useState(0);
  const [addonKeys, setAddonKeys] = useState<string[]>([]);
  const [channel, setChannel] = useState<PaystackChannel>('card');
  const [promoInput, setPromoInput] = useState('');
  const [appliedPromo, setAppliedPromo] = useState<string | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);

  const [quote, setQuote] = useState<BillingQuote | null>(null);
  const [settlementInfo, setSettlementInfo] = useState<{ currency: string; amountMinor: number; converted: boolean } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const [legalName, setLegalName] = useState('');
  const [billingEmail, setBillingEmail] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('Nigeria');
  const [taxId, setTaxId] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [sandboxModal, setSandboxModal] = useState<{ reference: string; amountMinor: number; currency: string } | null>(null);
  const [sandboxCardBrand, setSandboxCardBrand] = useState('Visa');
  const [sandboxCardLast4, setSandboxCardLast4] = useState('4081');
  const [completingSandbox, setCompletingSandbox] = useState(false);

  const [liveSession, setLiveSession] = useState<{ reference: string; authorizationUrl: string } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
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
  } | null>(null);

  // Reuse one idempotency key for retries of the same checkout configuration so
  // a lost response or double submit cannot create a second Paystack charge.
  const idempotencyKeyRef = useRef<string | null>(null);
  const quoteRequestSeq = useRef(0);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiJson<BillingOverview>('/api/v1/billing/overview');
      setOverview(data);
      const selfServe = data.plans.filter((p) => p.monthlyUsd != null && p.monthlyUsd > 0);
      if (!selfServe.some((p) => p.key === planKey) && selfServe[0]) setPlanKey(selfServe[0].key);
      if (!data.currencies.some((c) => c.code === currency) && data.currencies[0]) setCurrency(data.currencies[0].code);
      if (data.billingProfile) {
        setLegalName(data.billingProfile.legalName);
        setBillingEmail(data.billingProfile.billingEmail);
        setAddressLine(data.billingProfile.addressLine);
        setCity(data.billingProfile.city);
        setCountry(data.billingProfile.country);
        setTaxId(data.billingProfile.taxId);
        if (!params.get('currency') && data.billingProfile && data.currencies.some((c) => c.code === data.billingProfile!.preferredCurrency)) {
          setCurrency(data.billingProfile.preferredCurrency as CurrencyCode);
        }
      }
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Unable to load billing configuration.');
    } finally {
      setLoading(false);
    }
  }, [params]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const fetchQuote = useCallback(async () => {
    const seq = ++quoteRequestSeq.current;
    setQuoting(true);
    setQuoteError(null);
    setCheckoutError(null);
    try {
      const res = await apiJson<{
        quote: BillingQuote;
        promoError: string | null;
        settlementCurrency: string;
        settlementAmountMinor: number;
        convertedForSettlement: boolean;
      }>('/api/v1/billing/quote', {
        method: 'POST',
        body: JSON.stringify({
          planKey,
          billingCycle,
          currency,
          extraSeats,
          addonKeys,
          promoCode: appliedPromo,
        }),
      });
      if (seq !== quoteRequestSeq.current) return;
      setQuote(res.quote);
      setPromoError(res.promoError);
      setSettlementInfo({
        currency: res.settlementCurrency,
        amountMinor: res.settlementAmountMinor,
        converted: res.convertedForSettlement,
      });
    } catch (err) {
      if (seq !== quoteRequestSeq.current) return;
      // Keep the last good quote visible for reference, but never let the user
      // pay against a stale total: checkout is disabled while quoteError is set.
      setQuoteError(err instanceof Error ? err.message : 'Unable to calculate the order total.');
    } finally {
      if (seq === quoteRequestSeq.current) setQuoting(false);
    }
  }, [planKey, billingCycle, currency, extraSeats, addonKeys, appliedPromo]);

  useEffect(() => {
    if (!loading) void fetchQuote();
  }, [loading, fetchQuote]);

  useEffect(() => {
    idempotencyKeyRef.current = null;
  }, [planKey, billingCycle, currency, extraSeats, addonKeys, appliedPromo, channel]);

  const verifyReference = useCallback(
    async (reference: string) => {
      setVerifying(true);
      setCheckoutError(null);
      setPaymentNotice(null);
      try {
        const res = await apiJson<{
          verified: boolean;
          message?: string;
          transaction?: { reference: string; mode: string };
          invoice?: {
            invoiceNumber: string;
            planName: string;
            billingCycle: string;
            currency: string;
            amountMinor: number;
            amountUsd: number;
            periodLabel: string;
            issuedAt: string;
          };
        }>('/api/v1/billing/checkout/verify', {
          method: 'POST',
          body: JSON.stringify({ reference }),
        });
        if (res.verified && res.invoice) {
          setReceipt({
            ...res.invoice,
            reference: res.transaction?.reference || reference,
            mode: res.transaction?.mode || 'live',
          });
          setLiveSession(null);
          idempotencyKeyRef.current = null;
          pushToast('Payment verified.', 'ok');
          await loadOverview();
          // G-02: refresh the auth `/me` snapshot so the locked-out banner and
          // upgrade gate clear without a full page reload.
          await refreshMe().catch(() => null);
        } else {
          const message = res.message || 'Payment is not settled yet. If you just paid, wait a moment and verify again.';
          setPaymentNotice(message);
          pushToast(message, 'info');
        }
      } catch (err) {
        setCheckoutError(err instanceof Error ? err.message : 'Unable to verify payment.');
      } finally {
        setVerifying(false);
      }
    },
    [loadOverview, pushToast, refreshMe],
  );

  useEffect(() => {
    if (returnRef && !loading) {
      void verifyReference(returnRef);
    }
  }, [returnRef, loading, verifyReference]);

  const handleApplyPromo = (code?: string) => {
    const val = (code ?? promoInput).trim().toUpperCase();
    setPromoInput(val);
    setAppliedPromo(val || null);
  };

  const toggleAddon = (key: string) => {
    setAddonKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const handleInitialize = async () => {
    if (submitting) return;
    setSubmitting(true);
    setCheckoutError(null);
    setPaymentNotice(null);
    try {
      const name = legalName.trim();
      const email = billingEmail.trim();
      const address = addressLine.trim();
      const cityValue = city.trim();
      const tax = taxId.trim();
      const countryValue = country.trim();
      const hasProfileInput = Boolean(name || email || address || cityValue || tax);
      if (hasProfileInput) {
        if (name.length < 2) {
          setCheckoutError('Enter the legal entity name (at least 2 characters) or clear the billing details.');
          return;
        }
        if (!/^\S+@\S+\.\S+$/.test(email)) {
          setCheckoutError('Enter a valid billing email or clear the billing details.');
          return;
        }
      }
      if (hasProfileInput) {
        // The billing profile drives tax jurisdiction and invoice identity. If it
        // cannot be saved we must stop rather than charge against stale details.
        await apiJson('/api/v1/billing/profile', {
          method: 'PUT',
          body: JSON.stringify({
            legalName: name,
            billingEmail: email,
            addressLine: address,
            city: cityValue,
            country: countryValue || 'Nigeria',
            taxId: tax,
            preferredCurrency: currency,
          }),
        });
      }

      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current = `ui-checkout-${crypto.randomUUID()}`;
      }
      const idempotencyKey = idempotencyKeyRef.current;
      const res = await apiJson<{
        mode: 'sandbox' | 'live';
        reference: string;
        authorizationUrl?: string;
        settlementCurrency: string;
        settlementAmountMinor: number;
      }>('/api/v1/billing/checkout/initialize', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          planKey,
          billingCycle,
          currency,
          extraSeats,
          addonKeys,
          promoCode: appliedPromo,
          channel,
          billingEmail: email || undefined,
          legalName: name || undefined,
          idempotencyKey,
        }),
      });

      if (res.mode === 'sandbox') {
        setSandboxModal({
          reference: res.reference,
          amountMinor: res.settlementAmountMinor,
          currency: res.settlementCurrency,
        });
      } else if (res.authorizationUrl) {
        setLiveSession({ reference: res.reference, authorizationUrl: res.authorizationUrl });
        pushToast('Paystack checkout session initialized. Continue via the secure link below.', 'info');
      } else {
        setCheckoutError('Paystack did not return a payment link, so no payment was started.');
      }
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Unable to start checkout.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompleteSandbox = async () => {
    if (!sandboxModal) return;
    setCompletingSandbox(true);
    try {
      const res = await apiJson<{
        ok: boolean;
        transaction: { reference: string; mode: string };
        invoice: {
          invoiceNumber: string;
          planName: string;
          billingCycle: string;
          currency: string;
          amountMinor: number;
          amountUsd: number;
          periodLabel: string;
          issuedAt: string;
        };
      }>('/api/v1/billing/checkout/sandbox-complete', {
        method: 'POST',
        body: JSON.stringify({
          reference: sandboxModal.reference,
          channel,
          cardBrand: sandboxCardBrand,
          cardLast4: sandboxCardLast4,
        }),
      });
      setSandboxModal(null);
      idempotencyKeyRef.current = null;
      setPaymentNotice(null);
      setReceipt({
        ...res.invoice,
        reference: res.transaction.reference,
        mode: res.transaction.mode,
      });
      pushToast(`Sandbox invoice ${res.invoice.invoiceNumber} settled.`, 'ok');
      await loadOverview();
      // G-02: same auth refresh after sandbox settlement.
      await refreshMe().catch(() => null);
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Sandbox completion failed.');
    } finally {
      setCompletingSandbox(false);
    }
  };

  const plan = overview?.plans.find((p) => p.key === planKey) ?? overview?.plans[0];
  const currencies = overview?.currencies ?? [];
  const curDef = currencies.find((c) => c.code === currency) ?? currencies[0];

  return (
    <div className="space-y-6">
      <div className="no-print">
        <PageHeader
          eyebrow="Paystack Billing & Checkout"
          title="Custom Subscription Checkout"
          description="Configure your commercial tier, seats, add-ons, and billing currency. Totals are computed and verified strictly on the server before calling Paystack."
          actions={
            <Link to="/org/billing" className={LINK_BUTTON_SECONDARY}>
              <ArrowLeft className="h-3.5 w-3.5" /> Back to Billing
            </Link>
          }
        />
      </div>

      {overview?.isSandbox && (
        <Alert tone="info" title="Demonstration sandbox checkout">
          You are evaluating inside Meridian Capital’s isolated sandbox. Completing checkout generates
          a synthetic Paystack transaction and invoice without contacting live card networks.
        </Alert>
      )}

      {overview && !overview.isSandbox && !overview.paystackConfigured && (
        <Alert tone="warn" title="Paystack environment key required for live charges">
          You can configure plans, add-ons, and server-calculated quotes below. To initialize live
          Paystack transactions, configure the Paystack secret key and webhook secret in server environment secrets.
        </Alert>
      )}

      {checkoutError && <Alert tone="danger">{checkoutError}</Alert>}

      {verifying && (
        <Alert tone="info" title="Verifying payment">
          Confirming reference <span className="break-all font-mono">{returnRef || liveSession?.reference || '…'}</span> with the billing service. This can take a few seconds.
        </Alert>
      )}

      {paymentNotice && (
        <Alert tone="warn" title="Payment not confirmed yet">
          <p>{paymentNotice}</p>
          {returnRef && (
            <Button size="sm" variant="secondary" className="mt-2" loading={verifying} onClick={() => void verifyReference(returnRef)}>
              <RefreshCw className="h-3.5 w-3.5" /> Verify again
            </Button>
          )}
        </Alert>
      )}

      {receipt && (
        <Surface className="print-receipt space-y-5 border-tone-ok/40">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
            <div className="space-y-1">
              <StatusLine tone="ok" label={receipt.mode === 'sandbox' ? 'Paid (Sandbox Receipt)' : 'Paid via Paystack'} />
              <h2 className="font-display text-2xl text-ink">Invoice {receipt.invoiceNumber}</h2>
              <MetaLine mono items={[`Ref: ${receipt.reference}`, receipt.periodLabel, new Date(receipt.issuedAt).toLocaleDateString()]} />
            </div>
            <div className="no-print flex items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => window.print()}>
                <Printer className="h-3.5 w-3.5" /> Print receipt
              </Button>
              <Link to="/org/billing" className={LINK_BUTTON_PRIMARY}>
                View billing history
              </Link>
            </div>
          </div>
          <div className="grid gap-4 text-xs sm:grid-cols-3">
            <div>
              <p className="text-ink-muted">Plan & cycle</p>
              <p className="font-medium text-ink">{receipt.planName} · {receipt.billingCycle}</p>
            </div>
            <div>
              <p className="text-ink-muted">Billed entity</p>
              <p className="font-medium text-ink">{legalName || overview?.billingProfile?.legalName || 'Workspace Organization'}</p>
            </div>
            <div className="sm:text-right">
              <p className="text-ink-muted">Amount settled</p>
              <p className="font-mono text-lg font-semibold tabular-nums text-ink">
                {formatCurrencyMinor(receipt.amountMinor, receipt.currency)}
              </p>
              <p className="text-ink-muted">USD ${receipt.amountUsd.toLocaleString()} equiv.</p>
            </div>
          </div>
        </Surface>
      )}

      {loading ? (
        <Skeleton className="h-[520px] w-full" />
      ) : (
        <div className="no-print grid gap-6 lg:grid-cols-12 lg:items-start">
          {/* Left column: configuration */}
          <div className="space-y-6 lg:col-span-7">
            <Surface className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-ink">1. Select commercial tier</h2>
                <SegmentedControl
                  value={billingCycle}
                  onChange={(v) => setBillingCycle(v as BillingCycle)}
                  items={[
                    { value: 'annual', label: `Annual (Save ${plan?.annualDiscountPercent ?? 20}%)` },
                    { value: 'monthly', label: 'Monthly' },
                  ]}
                />
              </div>

              <div role="group" aria-label="Select commercial tier" className="grid gap-3 sm:grid-cols-2">
                {(overview?.plans ?? []).filter((p) => p.monthlyUsd != null && p.monthlyUsd > 0).map((p) => {
                  const selected = p.key === planKey;
                  const cur = curDef;
                  if (!cur) return null;
                  const discount = billingCycle === 'annual' ? 1 - p.annualDiscountPercent / 100 : 1;
                  const monthlyDisplay = Math.round(p.monthlyUsd! * discount * cur.rateFromUsd * cur.minorFactor);
                  return (
                    <button
                      key={p.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setPlanKey(p.key);
                        setExtraSeats((s) => Math.min(s, p.maxExtraSeats));
                      }}
                      className={`flex flex-col justify-between gap-3 rounded-[5px] border p-4 text-left transition-colors cursor-pointer ${
                        selected
                          ? 'border-accent bg-warm-soft/50'
                          : 'border-line bg-surface hover:bg-surface-hover'
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-semibold text-ink">{p.name}</span>
                          {selected && <CheckCircle2 className="h-4 w-4 text-accent" />}
                        </div>
                        <p className="text-xs text-ink-muted">{p.tagline}</p>
                      </div>
                      <div className="space-y-0.5 border-t border-line/70 pt-2.5">
                        <p className="font-mono text-base font-semibold tabular-nums text-ink">
                          {formatCurrencyMinor(monthlyDisplay, currency)}
                          <span className="text-[11px] font-normal text-ink-muted"> / mo</span>
                        </p>
                        <p className="text-[11px] text-warm">
                          {p.includedSeats} included seat{p.includedSeats > 1 ? 's' : ''} · {p.activeIntentsLimit}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 rounded-[5px] border border-line bg-surface p-4 text-left">
                <p className="text-xs font-semibold text-ink">Enterprise</p>
                <p className="text-xs text-ink-muted">Custom quote only — dedicated governance, SAML/SCIM readiness, and retention.</p>
                <a
                  href={`mailto:${founderContactEmail()}?subject=Enterprise%20custom%20quote%20%E2%80%94%20Tessera`}
                  className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-accent underline"
                >
                  Contact sales for a custom quote
                </a>
              </div>
            </Surface>

            <Surface className="space-y-4">
              <h2 className="text-sm font-semibold text-ink">2. Seats, currency & optional add-ons</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Billing currency" hint={curDef?.paystackSupported ? 'Settled directly via Paystack.' : 'Indicative estimate; settled in USD on Paystack.'}>
                  <Select value={currency} onChange={(e) => setCurrency(e.target.value as CurrencyCode)}>
                    {currencies.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.label} {c.paystackSupported ? '· Direct' : '· Est.'}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={`Extra seats (+$${plan?.extraSeatMonthlyUsd ?? 0}/seat/mo)`}
                  hint={`Total seats: ${(plan?.includedSeats ?? 0) + extraSeats} (max ${(plan?.includedSeats ?? 0) + (plan?.maxExtraSeats ?? 0)})`}
                >
                  <div className="flex h-10 items-center justify-between rounded-[4px] border border-line-strong bg-surface px-2">
                    <button
                      type="button"
                      aria-label="Decrease extra seats"
                      disabled={extraSeats <= 0}
                      onClick={() => setExtraSeats((s) => Math.max(0, s - 1))}
                      className="cursor-pointer rounded p-1.5 text-ink-secondary hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="font-mono text-sm font-semibold tabular-nums text-ink">{extraSeats}</span>
                    <button
                      type="button"
                      aria-label="Increase extra seats"
                      disabled={extraSeats >= (plan?.maxExtraSeats ?? 0)}
                      onClick={() => setExtraSeats((s) => Math.min(plan?.maxExtraSeats ?? 0, s + 1))}
                      className="cursor-pointer rounded p-1.5 text-ink-secondary hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </Field>
              </div>

              <div className="divide-y divide-line border-t border-line pt-2">
                {(overview?.addons ?? []).length === 0 && (
                  <p className="py-2 text-xs text-ink-muted">No add-ons are available for this workspace right now.</p>
                )}
                {(overview?.addons ?? []).map((addon) => {
                  const checked = addonKeys.includes(addon.key);
                  return (
                    <label key={addon.key} className="flex items-start justify-between gap-4 py-3 cursor-pointer">
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleAddon(addon.key)}
                          className="mt-1 accent-[#4B303B]"
                        />
                        <div>
                          <p className="text-xs font-medium text-ink">{addon.name}</p>
                          <p className="text-[11px] text-ink-muted">{addon.description}</p>
                        </div>
                      </div>
                      <span className="font-mono text-xs tabular-nums text-ink shrink-0">
                        {`+${billingCycle === 'annual' ? Math.round(addon.monthlyUsd * (1 - (plan?.annualDiscountPercent ?? 20) / 100)) : addon.monthlyUsd}/mo`}
                      </span>
                    </label>
                  );
                })}
              </div>
            </Surface>

            <Surface className="space-y-4">
              <h2 className="text-sm font-semibold text-ink">3. Paystack payment channel</h2>
              <div role="group" aria-label="Paystack payment channel" className="grid gap-2.5 sm:grid-cols-3">
                {CHANNELS.map((ch) => {
                  const Icon = ch.icon;
                  const active = channel === ch.key;
                  return (
                    <button
                      key={ch.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setChannel(ch.key)}
                      className={`flex items-start gap-2.5 rounded-[5px] border p-3 text-left transition-colors cursor-pointer ${
                        active ? 'border-accent bg-warm-soft/50' : 'border-line hover:bg-surface-hover'
                      }`}
                    >
                      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                      <div>
                        <p className="text-xs font-medium text-ink">{ch.label}</p>
                        <p className="text-[10px] text-ink-muted">{ch.desc}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </Surface>

            <Surface className="space-y-4">
              <h2 className="text-sm font-semibold text-ink">4. Billing entity & invoice details</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Legal entity name">
                  <Input value={legalName} onChange={(e) => setLegalName(e.target.value)} placeholder="Meridian Capital Partners LLP" />
                </Field>
                <Field label="Billing email">
                  <Input type="email" value={billingEmail} onChange={(e) => setBillingEmail(e.target.value)} placeholder="finance@company.com" />
                </Field>
                <Field label="Street address" className="sm:col-span-2">
                  <Input value={addressLine} onChange={(e) => setAddressLine(e.target.value)} placeholder="14 Adeola Odeku Street" />
                </Field>
                <Field label="City">
                  <Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="Lagos" />
                </Field>
                <Field label="Country">
                  <Input value={country} onChange={(e) => setCountry(e.target.value)} placeholder="Nigeria" />
                </Field>
                <Field label="Tax / VAT / TIN ID (optional)" className="sm:col-span-2">
                  <Input value={taxId} onChange={(e) => setTaxId(e.target.value)} placeholder="TIN / VAT number" />
                </Field>
              </div>
            </Surface>
          </div>

          {/* Right column: sticky order summary */}
          <div className="space-y-4 lg:sticky lg:top-20 lg:col-span-5">
            <Surface className="space-y-5">
              <div className="flex items-center justify-between border-b border-line pb-3">
                <h2 className="font-display text-xl text-ink">Order summary</h2>
                <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-warm">
                  {overview?.isSandbox ? 'Sandbox' : 'Paystack'}
                </span>
              </div>

              {quoteError && (
                <Alert tone="danger" title="Order total could not be recalculated">
                  <p>{quoteError}</p>
                  <Button size="sm" variant="secondary" className="mt-2" loading={quoting} onClick={() => void fetchQuote()}>
                    <RefreshCw className="h-3.5 w-3.5" /> Retry total
                  </Button>
                </Alert>
              )}

              {quote ? (
                <div className="space-y-2.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-ink-secondary">
                      {quote.planName} ({quote.monthsBilled} mo × ${quote.baseMonthlyUsd})
                    </span>
                    <span className="font-mono tabular-nums text-ink">
                      ${(quote.baseMonthlyUsd * quote.monthsBilled).toLocaleString()}
                    </span>
                  </div>
                  {quote.extraSeats > 0 && (
                    <div className="flex justify-between">
                      <span className="text-ink-secondary">{quote.extraSeats} extra seat(s)</span>
                      <span className="font-mono tabular-nums text-ink">
                        ${(quote.extraSeatsMonthlyUsd * quote.monthsBilled).toLocaleString()}
                      </span>
                    </div>
                  )}
                  {quote.addonsMonthlyUsd > 0 && (
                    <div className="flex justify-between">
                      <span className="text-ink-secondary">{quote.addonKeys.length} add-on(s)</span>
                      <span className="font-mono tabular-nums text-ink">
                        ${(quote.addonsMonthlyUsd * quote.monthsBilled).toLocaleString()}
                      </span>
                    </div>
                  )}
                  {quote.annualDiscountUsd > 0 && (
                    <div className="flex justify-between text-tone-ok">
                      <span>Annual discount ({plan?.annualDiscountPercent ?? 20}%)</span>
                      <span className="font-mono tabular-nums">−${quote.annualDiscountUsd.toLocaleString()}</span>
                    </div>
                  )}
                  {quote.promoDiscountUsd > 0 && (
                    <div className="flex justify-between text-tone-ok">
                      <span>Promo {quote.promoCode} ({quote.promoDiscountPercent}%)</span>
                      <span className="font-mono tabular-nums">−${quote.promoDiscountUsd.toLocaleString()}</span>
                    </div>
                  )}
                  {quote.taxMinor > 0 && (
                    <div className="flex justify-between">
                      <span className="text-ink-secondary">Tax ({quote.taxName} {quote.taxRatePercent}%)</span>
                      <span className="font-mono tabular-nums text-ink">+${quote.taxUsd.toLocaleString()}</span>
                    </div>
                  )}
                  {quote.prorationCreditUsd > 0 && (
                    <div className="flex justify-between text-tone-ok">
                      <span>Upgrade proration credit</span>
                      <span className="font-mono tabular-nums">−${quote.prorationCreditUsd.toLocaleString()}</span>
                    </div>
                  )}

                  <div className="border-t border-line pt-3 space-y-1">
                    <div className="flex items-baseline justify-between">
                      <span className="text-sm font-semibold text-ink">
                        Total due {quoting ? '…' : ''}
                      </span>
                      <span className="font-mono text-2xl font-semibold tabular-nums text-ink">
                        {formatCurrencyMinor(quote.totalMinor, quote.currency)}
                      </span>
                    </div>
                    <p className="text-right font-mono text-[11px] text-ink-muted">
                      USD ${quote.totalUsd.toLocaleString()} · ${quote.effectiveMonthlyUsd}/mo effective · {quote.totalSeats} seats
                    </p>
                    {settlementInfo?.converted && (
                      <p className="text-right text-[11px] text-warm">
                        Paystack settles in USD ({formatCurrencyMinor(settlementInfo.amountMinor, 'USD')})
                      </p>
                    )}
                  </div>
                </div>
              ) : !quoteError ? (
                <Skeleton className="h-32 w-full" />
              ) : null}

              {/* Promo code */}
              <div className="space-y-2 border-t border-line pt-4">
                <div className="flex gap-2">
                  <Input
                    value={promoInput}
                    onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                    placeholder="Promo code (e.g. TESSERA20)"
                    aria-label="Promo code"
                    aria-invalid={!!promoError}
                    aria-describedby={promoError ? 'promo-error' : undefined}
                  />
                  <Button variant="secondary" size="md" onClick={() => handleApplyPromo()}>
                    <Tag className="h-3.5 w-3.5" /> Apply
                  </Button>
                </div>
                {promoError && (
                  <p id="promo-error" role="alert" className="text-xs text-tone-danger">
                    {promoError}
                  </p>
                )}
                {appliedPromo && !promoError && (
                  <div className="flex items-center justify-between text-xs text-tone-ok">
                    <span className="inline-flex items-center gap-1"><Check className="h-3.5 w-3.5" /> Applied {appliedPromo}</span>
                    <button type="button" onClick={() => handleApplyPromo('')} className="underline text-ink-muted cursor-pointer">
                      Remove
                    </button>
                  </div>
                )}
                {overview && overview.availablePromos.length > 0 && !appliedPromo && (
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-muted">
                    <span>Try:</span>
                    {overview.availablePromos.slice(0, 3).map((p) => (
                      <button
                        key={p.code}
                        type="button"
                        onClick={() => handleApplyPromo(p.code)}
                        className="font-mono text-warm hover:underline cursor-pointer"
                      >
                        {p.code} ({p.discountPercent}% off)
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <Alert tone="warn" title="No-refund policy">
                All payments are final and non-refundable. Tessera does not offer cash refunds, partial-period refunds,
                or credits for unused time. Cancelling stops future renewals and paid access continues through the end
                of the billing period. By continuing, you agree to the{' '}
                <Link to="/terms" className="font-medium underline">Terms of Service</Link> and{' '}
                <Link to="/refund-policy" className="font-medium underline">no-refund policy</Link>.
              </Alert>

              {liveSession ? (
                <div className="space-y-2.5 rounded-[5px] border border-accent bg-warm-soft/50 p-4 text-xs">
                  <p className="font-semibold text-ink">Paystack session ready</p>
                  <p className="font-mono text-[11px] text-ink-muted">Ref: {liveSession.reference}</p>
                  <a
                    href={liveSession.authorizationUrl}
                    className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[4px] bg-accent px-5 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hover"
                  >
                    <span>Continue to Paystack</span>
                    <ExternalLink className="h-4 w-4" />
                  </a>
                  <Button variant="secondary" size="sm" className="w-full" loading={verifying} onClick={() => verifyReference(liveSession.reference)}>
                    I completed payment — Verify now
                  </Button>
                </div>
              ) : (
                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  loading={submitting}
                  disabled={!quote || quoting || Boolean(quoteError) || Boolean(promoError) || (!overview?.isSandbox && !overview?.paystackConfigured)}
                  onClick={handleInitialize}
                >
                  <Lock className="h-4 w-4" />
                  <span>
                    {overview?.isSandbox ? 'Proceed to Sandbox Payment' : 'Pay securely with Paystack'}
                  </span>
                </Button>
              )}

              <div className="flex items-start gap-2 text-[11px] leading-relaxed text-ink-muted">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-warm" />
                <span>
                  Card details are never stored on Tessera servers. Live payments are initialized
                  server-side with Paystack and confirmed via HMAC-SHA512 signed webhooks.
                </span>
              </div>
            </Surface>
          </div>
        </div>
      )}

      {/* Sandbox payment completion modal */}
      <Dialog
        open={Boolean(sandboxModal)}
        onClose={() => setSandboxModal(null)}
        title="Paystack Sandbox Authorization"
        description="Isolated synthetic checkout. Select a simulated payment instrument to record a paid sandbox invoice."
        footer={
          <>
            <Button variant="ghost" onClick={() => setSandboxModal(null)}>Cancel</Button>
            <Button variant="primary" loading={completingSandbox} onClick={handleCompleteSandbox}>
              Authorize sandbox payment
            </Button>
          </>
        }
      >
        {sandboxModal && (
          <div className="space-y-4 text-xs">
            <div className="rounded-[5px] border border-line bg-surface-muted p-4 space-y-1">
              <p className="text-ink-muted">Reference</p>
              <p className="font-mono font-semibold text-ink">{sandboxModal.reference}</p>
              <p className="pt-2 text-ink-muted">Amount</p>
              <p className="font-mono text-xl font-semibold text-ink">
                {formatCurrencyMinor(sandboxModal.amountMinor, sandboxModal.currency)}
              </p>
              <p className="text-ink-muted">Channel: {channel.replace(/_/g, ' ')}</p>
            </div>
            {channel === 'card' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Test card brand">
                  <Select value={sandboxCardBrand} onChange={(e) => setSandboxCardBrand(e.target.value)}>
                    <option value="Visa">Visa (Paystack test)</option>
                    <option value="Mastercard">Mastercard (Paystack test)</option>
                    <option value="Verve">Verve (Paystack test)</option>
                  </Select>
                </Field>
                <Field label="Last 4 digits">
                  <Select value={sandboxCardLast4} onChange={(e) => setSandboxCardLast4(e.target.value)}>
                    <option value="4081">•••• 4081 (Success)</option>
                    <option value="5100">•••• 5100 (Success)</option>
                    <option value="5061">•••• 5061 (Success)</option>
                  </Select>
                </Field>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
