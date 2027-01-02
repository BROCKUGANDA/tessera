import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronUp,
  Clock,
  ExternalLink,
  FlaskConical,
  Lock,
  Mail,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import clsx from 'clsx';
import { apiJson } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { founderContactEmail } from '../../seo/site';
import {
  REFUND_POLICY_ACK_REQUIRED_MESSAGE,
  REFUND_POLICY_PATH,
} from '../../domain/refundPolicy';
import {
  formatCurrencyMinor,
  type BillingCycle,
  type BillingQuote,
  type CurrencyCode,
  type PaystackChannel,
  type PlanKey,
} from '../../domain/billingAndTools';
import { Dialog, useToast } from '../../components/ui';
import { TesseraMark } from '../../components/brand/TesseraMark';
import { CheckoutDetailsStep } from '../../components/billing/CheckoutDetailsStep';
import { CheckoutOrderSummary } from '../../components/billing/CheckoutOrderSummary';
import { CheckoutPlanStep } from '../../components/billing/CheckoutPlanStep';
import {
  CHECKOUT_STEPS,
  CHANNEL_LABELS,
  type BillingOverview,
  type CheckoutStep,
  type DetailsErrors,
  type DetailsValues,
  type LiveSessionState,
  type ReceiptState,
  type SettlementInfo,
} from '../../components/billing/CheckoutTypes';
import { CheckoutReceipt } from '../../components/billing/CheckoutReceipt';
import { CheckoutReviewStep } from '../../components/billing/CheckoutReviewStep';
import { CheckoutStepper } from '../../components/billing/CheckoutStepper';
import {
  buildConfigKey,
  clearSavedLiveSession,
  customerFacingPaymentError,
  readOnboardingReference,
  readSavedLiveSession,
  PAYSTACK_HANDOFF_DELAY_MS,
  safePaystackCheckoutUrl,
  saveLiveSession,
  type SavedLiveSession,
} from '../../components/billing/CheckoutSession';
import { CheckoutField, QuoteRecovery, Spinner } from '../../components/billing/CheckoutPrimitives';
import '../../components/billing/checkout.css';

function hasDetailsErrors(errors: DetailsErrors): boolean {
  return Boolean(errors.legalName || errors.billingEmail);
}

function LoadingSkeleton() {
  return (
    <div className="co-step-panel" aria-busy="true">
      <div className="co-skeleton" aria-hidden="true">
        <div className="co-skel-head">
          <span className="co-skel co-skel--eyebrow" />
          <span className="co-skel co-skel--title" />
          <span className="co-skel co-skel--lede" />
        </div>
        <div className="co-skel-cycle">
          <span className="co-skel co-skel--pill" />
          <span className="co-skel co-skel--pill" />
        </div>
        <div className="co-skel-plans">
          {[0, 1, 2].map((card) => (
            <div key={card} className="co-skel-plan">
              <span className="co-skel co-skel--plan-name" />
              <span className="co-skel co-skel--plan-line" />
              <span className="co-skel co-skel--plan-price" />
              <span className="co-skel co-skel--plan-line co-skel--short" />
              <span className="co-skel co-skel--plan-line" />
              <span className="co-skel co-skel--plan-line co-skel--short" />
            </div>
          ))}
        </div>
        <div className="co-skel-row">
          <span className="co-skel co-skel--field" />
          <span className="co-skel co-skel--field" />
        </div>
        <div className="co-skel-lines">
          <span className="co-skel co-skel--line" />
          <span className="co-skel co-skel--line" />
          <span className="co-skel co-skel--line co-skel--short" />
        </div>
        <div className="co-skel-actions">
          <span className="co-skel co-skel--button" />
        </div>
      </div>
      <p className="sr-only" role="status">
        Loading checkout...
      </p>
    </div>
  );
}

export function CheckoutPage() {
  const [params] = useSearchParams();
  const { pushToast } = useToast();
  const { refreshMe, me } = useAuth();
  const supportEmail = founderContactEmail();

  const returnRef = params.get('reference') || params.get('trxref') || '';
  const urlPlanParam = params.get('plan')?.trim() || null;
  const urlCycleParam = params.get('cycle');
  const urlCurrencyParam = params.get('currency')?.toUpperCase() || null;
  const onboardingParam = params.get('onboarding') === '1';

  // On the hosted-page return, the callback only carries ?reference=. Restore
  // the pending session/selection saved for that reference so the fallback
  // Paystack link, the correct plan summary, and onboarding=1 survive the trip.
  const [restoredSession] = useState<SavedLiveSession | null>(() =>
    returnRef ? readSavedLiveSession(returnRef) : null,
  );
  const restoredConfig = restoredSession?.config ?? null;

  const initialPlan = (urlPlanParam || restoredConfig?.planKey || 'professional') as PlanKey;
  const initialCycle: BillingCycle =
    urlCycleParam === 'annual'
      ? 'annual'
      : urlCycleParam === 'monthly'
        ? 'monthly'
        : restoredConfig?.billingCycle ?? 'monthly';
  const initialCurrency = (urlCurrencyParam || restoredConfig?.currency || 'USD') as CurrencyCode;

  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState<CheckoutStep>(1);
  const [planKey, setPlanKey] = useState<PlanKey>(initialPlan);
  const [billingCycle, setBillingCycle] = useState<BillingCycle>(initialCycle);
  const [currency, setCurrency] = useState<CurrencyCode>(initialCurrency);
  const [extraSeats, setExtraSeats] = useState(restoredConfig?.extraSeats ?? 0);
  const [addonKeys, setAddonKeys] = useState<string[]>(restoredConfig?.addonKeys ?? []);
  const [channel, setChannel] = useState<PaystackChannel>(restoredConfig?.channel ?? 'card');
  const [promoInput, setPromoInput] = useState(restoredConfig?.appliedPromo ?? '');
  const [appliedPromo, setAppliedPromo] = useState<string | null>(
    restoredConfig?.appliedPromo ?? null,
  );
  const [promoError, setPromoError] = useState<string | null>(null);

  const [quote, setQuote] = useState<BillingQuote | null>(null);
  const [settlementInfo, setSettlementInfo] = useState<SettlementInfo | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const [details, setDetails] = useState<DetailsValues>({
    legalName: '',
    billingEmail: '',
    addressLine: '',
    city: '',
    country: 'Nigeria',
    taxId: '',
  });
  const [detailsErrors, setDetailsErrors] = useState<DetailsErrors>({});
  const [detailsErrorFocusKey, setDetailsErrorFocusKey] = useState(0);

  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  // Point-of-payment consent: never pre-checked, and kept checked across plan
  // and quote updates while the buyer is still on this checkout.
  const [refundPolicyAcknowledged, setRefundPolicyAcknowledged] = useState(false);
  const [sandboxModal, setSandboxModal] = useState<{
    reference: string;
    amountMinor: number;
    currency: string;
  } | null>(null);
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const [sandboxCardBrand, setSandboxCardBrand] = useState('Visa');
  const [sandboxCardLast4, setSandboxCardLast4] = useState('4081');
  const [completingSandbox, setCompletingSandbox] = useState(false);

  const [liveSession, setLiveSession] = useState<LiveSessionState | null>(
    restoredSession
      ? {
          reference: restoredSession.reference,
          authorizationUrl: restoredSession.authorizationUrl,
          configKey: restoredSession.configKey,
          onboarding: restoredSession.onboarding,
        }
      : null,
  );
  const [redirecting, setRedirecting] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ReceiptState | null>(null);
  const [onboardingFlow, setOnboardingFlow] = useState<boolean>(
    onboardingParam ||
      Boolean(restoredSession?.onboarding) ||
      (Boolean(returnRef) && readOnboardingReference() === returnRef),
  );
  const [mobileSummaryOpen, setMobileSummaryOpen] = useState(false);

  // Reuse one idempotency key for retries of the same checkout configuration so
  // a lost response or double submit cannot create a second Paystack charge.
  const idempotencyKeyRef = useRef<string | null>(null);
  const quoteRequestSeq = useRef(0);
  const submittingRef = useRef(false);
  const verifyingRef = useRef(false);
  const completingSandboxRef = useRef(false);
  const detailsHydratedRef = useRef(false);
  const autoVerifiedRef = useRef<string | null>(null);
  const meRef = useRef(me);
  meRef.current = me;

  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousStepRef = useRef<CheckoutStep>(step);
  const detailsErrorsRef = useRef(detailsErrors);
  detailsErrorsRef.current = detailsErrors;
  const quoteErrorRef = useRef(quoteError);
  quoteErrorRef.current = quoteError;
  const errorRef = useRef<HTMLDivElement>(null);
  const dockButtonRef = useRef<HTMLButtonElement>(null);

  const stepMeta = CHECKOUT_STEPS.find((item) => item.id === step) ?? CHECKOUT_STEPS[0];
  const configKey = buildConfigKey({
    planKey,
    billingCycle,
    currency,
    extraSeats,
    addonKeys,
    appliedPromo,
    channel,
  });
  const staleSession = Boolean(liveSession && liveSession.configKey !== configKey);
  const paystackUnavailable = Boolean(
    overview &&
      !overview.isSandbox &&
      (!overview.paystackConfigured || overview.paystackMode === 'unconfigured'),
  );
  const paystackAvailable = Boolean(
    overview && (overview.isSandbox || (!paystackUnavailable && overview.paystackConfigured)),
  );
  const sessionUrl = liveSession ? safePaystackCheckoutUrl(liveSession.authorizationUrl) : null;
  const visibleReference = liveSession?.reference || returnRef || '';
  const supportSubject = visibleReference
    ? `Tessera checkout support - ${visibleReference}`
    : 'Tessera checkout support';
  const supportMailto = `mailto:${supportEmail}?subject=${encodeURIComponent(supportSubject)}`;

  /* ----------------------------------------------------------------------
     Overview + quote loading (server is the source of truth for all prices)
     ---------------------------------------------------------------------- */

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiJson<BillingOverview>('/api/v1/billing/overview');
      const selfServe = data.plans.filter((p) => p.monthlyUsd != null && p.monthlyUsd > 0);
      setOverview(data);

      setPlanKey((prev) => {
        if (selfServe.some((p) => p.key === prev)) return prev;
        const preferred = selfServe.find((p) => p.key === 'professional') ?? selfServe[0];
        return preferred?.key ?? prev;
      });

      const restoredCurrency = restoredSession?.config?.currency;
      const restoredCurrencyValid = Boolean(
        restoredCurrency && data.currencies.some((c) => c.code === restoredCurrency),
      );
      setCurrency((prev) => {
        if (data.currencies.some((c) => c.code === prev)) return prev;
        if (restoredCurrencyValid && restoredCurrency) return restoredCurrency;
        if (data.currencies.some((c) => c.code === 'USD')) return 'USD';
        return data.currencies[0]?.code ?? prev;
      });

      // No explicit URL currency: prefer the saved billing profile currency if
      // the catalog supports it, otherwise USD. On a hosted-page return the
      // restored session currency wins so the summary matches what was paid.
      const profileCurrency = data.billingProfile?.preferredCurrency;
      if (
        !urlCurrencyParam &&
        !restoredCurrencyValid &&
        profileCurrency &&
        data.currencies.some((c) => c.code === profileCurrency)
      ) {
        setCurrency(profileCurrency as CurrencyCode);
      }

      setAddonKeys((prev) => {
        if (prev.length === 0) return prev;
        const next = prev.filter((key) => data.addons.some((addon) => addon.key === key));
        return next.length === prev.length ? prev : next;
      });

      // Hydrate the billing form once: saved profile first, then the
      // authenticated account email/display name for any blank field.
      if (!detailsHydratedRef.current) {
        const profile = data.billingProfile;
        const currentMe = meRef.current;
        const fallbackName =
          currentMe?.profile?.fullName?.trim() ||
          currentMe?.user?.displayName?.trim() ||
          currentMe?.actor?.displayName?.trim() ||
          '';
        const fallbackEmail = currentMe?.user?.email?.trim() || currentMe?.actor?.email?.trim() || '';
        setDetails({
          legalName: profile?.legalName?.trim() ? profile.legalName : fallbackName,
          billingEmail: profile?.billingEmail?.trim() ? profile.billingEmail : fallbackEmail,
          addressLine: profile?.addressLine ?? '',
          city: profile?.city ?? '',
          country: profile?.country?.trim() ? profile.country : 'Nigeria',
          taxId: profile?.taxId ?? '',
        });
        detailsHydratedRef.current = true;
      }
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Unable to load billing configuration.');
    } finally {
      setLoading(false);
    }
  }, [restoredSession, urlCurrencyParam]);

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
      // pay against a stale total: payment is disabled while quoteError is set.
      setQuoteError(err instanceof Error ? err.message : 'Unable to calculate the order total.');
    } finally {
      if (seq === quoteRequestSeq.current) setQuoting(false);
    }
  }, [planKey, billingCycle, currency, extraSeats, addonKeys, appliedPromo]);

  useEffect(() => {
    if (!loading && overview) void fetchQuote();
  }, [loading, overview, fetchQuote]);

  useEffect(() => {
    idempotencyKeyRef.current = null;
  }, [planKey, billingCycle, currency, extraSeats, addonKeys, appliedPromo, channel]);

  useEffect(() => {
    if (onboardingParam) setOnboardingFlow(true);
    else if (!returnRef) setOnboardingFlow(false);
  }, [onboardingParam, returnRef]);

  /* ----------------------------------------------------------------------
     Verification + receipt (server-verified; browser return is never proof)
     ---------------------------------------------------------------------- */

  const verifyReference = useCallback(
    async (reference: string) => {
      if (!reference) return;
      // C4: in-flight guard so a double submit (or click during the auto-verify
      // effect) cannot POST verify twice concurrently.
      if (verifyingRef.current) return;
      verifyingRef.current = true;
      setRedirecting(false);
      setVerifying(true);
      setCheckoutError(null);
      setPaymentNotice(null);
      try {
        const res = await apiJson<{
          verified: boolean;
          message?: string;
          error?: string;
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
          setRefundPolicyAcknowledged(false);
          setLiveSession(null);
          setRedirecting(false);
          setMobileSummaryOpen(false);
          clearSavedLiveSession();
          idempotencyKeyRef.current = null;
          pushToast('Payment verified.', 'ok');
          await loadOverview();
          // G-02: refresh the auth `/me` snapshot so the locked-out banner and
          // upgrade gate clear without a full page reload.
          await refreshMe().catch(() => null);
        } else if (res.verified) {
          const message =
            'Payment verified. Your invoice is still being finalised - check billing history shortly, or contact support with your reference.';
          setPaymentNotice(message);
          pushToast(message, 'info');
        } else {
          const message =
            res.message ||
            res.error ||
            'Payment is not settled yet. If you just paid, wait a moment and verify again.';
          setPaymentNotice(message);
          pushToast(message, 'info');
        }
      } catch (err) {
        setCheckoutError(customerFacingPaymentError(err, supportEmail, 'verify'));
      } finally {
        verifyingRef.current = false;
        setVerifying(false);
      }
    },
    [loadOverview, pushToast, refreshMe, supportEmail],
  );

  useEffect(() => {
    if (!returnRef || loading) return;
    if (autoVerifiedRef.current === returnRef) return;
    autoVerifiedRef.current = returnRef;
    void verifyReference(returnRef);
  }, [returnRef, loading, verifyReference]);

  /* ----------------------------------------------------------------------
     Handoff redirect: validated URL only, same tab, visible fallback
     ---------------------------------------------------------------------- */

  useEffect(() => {
    if (!redirecting || !liveSession || verifying || paymentNotice || receipt) return;
    // Never auto-redirect after the selection changed under a pending session;
    // Review asks the buyer to verify first or deliberately start over.
    if (staleSession) {
      setRedirecting(false);
      return;
    }
    const safeUrl = safePaystackCheckoutUrl(liveSession.authorizationUrl);
    if (!safeUrl) {
      setRedirecting(false);
      return;
    }
    const timer = window.setTimeout(() => {
      window.location.assign(safeUrl);
    }, PAYSTACK_HANDOFF_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [redirecting, liveSession, staleSession, verifying, paymentNotice, receipt]);

  // If the browser blocks or delays the Paystack navigation, switch the
  // handoff copy from "Opening..." to the ready/fallback state with the link.
  useEffect(() => {
    if (!redirecting) return;
    const fallback = window.setTimeout(() => setRedirecting(false), 5000);
    return () => window.clearTimeout(fallback);
  }, [redirecting]);

  // Back/forward cache: returning from Paystack must not leave the handoff
  // stuck in "Opening..." copy. The fallback link and Verify now stay usable.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setRedirecting(false);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  /* ----------------------------------------------------------------------
     Details validation + focus management
     ---------------------------------------------------------------------- */

  const validateDetails = useCallback((): DetailsErrors => {
    const name = details.legalName.trim();
    const email = details.billingEmail.trim();
    const address = details.addressLine.trim();
    const cityValue = details.city.trim();
    const tax = details.taxId.trim();
    const hasProfileInput = Boolean(name || email || address || cityValue || tax);
    const errors: DetailsErrors = {};
    if (hasProfileInput) {
      if (name.length < 2) {
        errors.legalName =
          'Enter the legal entity name (at least 2 characters), or clear the billing details.';
      }
      if (!/^\S+@\S+\.\S+$/.test(email)) {
        errors.billingEmail = 'Enter a valid billing email address, or clear the billing details.';
      }
    }
    return errors;
  }, [details]);

  const handleDetailChange = (field: keyof DetailsValues, value: string) => {
    setDetails((prev) => ({ ...prev, [field]: value }));
    if (field === 'legalName' || field === 'billingEmail') {
      setDetailsErrors((prev) => {
        if (!prev[field]) return prev;
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const goToStep = (next: CheckoutStep) => {
    setCheckoutError(null);
    if (next !== 2) setDetailsErrors({});
    setStep(next);
  };

  const handleDetailsContinue = () => {
    const errors = validateDetails();
    setDetailsErrors(errors);
    if (hasDetailsErrors(errors)) {
      setDetailsErrorFocusKey((key) => key + 1);
      return;
    }
    goToStep(3);
  };

  useEffect(() => {
    if (previousStepRef.current === step) return;
    previousStepRef.current = step;
    // Details with validation errors focus their own error summary instead.
    if (step === 2 && hasDetailsErrors(detailsErrorsRef.current)) return;
    // The review total's inline recovery focuses itself when a quote failed.
    if (step === 3 && quoteErrorRef.current) return;
    const raf = window.requestAnimationFrame(() => stepHeadingRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [step]);

  useEffect(() => {
    if (checkoutError) errorRef.current?.focus();
  }, [checkoutError]);

  useEffect(() => {
    if (!mobileSummaryOpen) return;
    const timer = window.setTimeout(() => {
      const dialog = document.querySelector<HTMLElement>(
        '[role="dialog"][aria-label="Order summary"]',
      );
      const closeButton = dialog?.querySelector<HTMLElement>('button[aria-label="Close dialog"]');
      closeButton?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [mobileSummaryOpen]);

  useEffect(() => {
    // A quote failure must surface its focused recovery, never behind an open
    // mobile summary sheet.
    if (quoteError) setMobileSummaryOpen(false);
  }, [quoteError]);

  const closeMobileSummary = useCallback(() => {
    setMobileSummaryOpen(false);
    window.setTimeout(() => dockButtonRef.current?.focus(), 0);
  }, []);

  /* ----------------------------------------------------------------------
     Plan controls + promo
     ---------------------------------------------------------------------- */

  const handleApplyPromo = (code?: string) => {
    const val = (code ?? promoInput).trim().toUpperCase();
    setPromoInput(val);
    setAppliedPromo(val || null);
  };

  const handleToggleAddon = (key: string) => {
    setAddonKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const handleSelectPlan = (key: PlanKey) => {
    const nextPlan = overview?.plans.find((p) => p.key === key);
    setPlanKey(key);
    setExtraSeats((seats) => Math.min(seats, nextPlan?.maxExtraSeats ?? seats));
  };

  /* ----------------------------------------------------------------------
     Initialize checkout (profile save + idempotent initialize; URL guarded)
     ---------------------------------------------------------------------- */

  const handleInitialize = async () => {
    if (submittingRef.current) return;
    // Defense in depth: the Pay button is disabled until the buyer ticks the
    // acknowledgement, and no live or sandbox initialization may start without it.
    if (!refundPolicyAcknowledged) {
      setCheckoutError(REFUND_POLICY_ACK_REQUIRED_MESSAGE);
      return;
    }
    setCheckoutError(null);
    setPaymentNotice(null);

    const errors = validateDetails();
    if (hasDetailsErrors(errors)) {
      setDetailsErrors(errors);
      setDetailsErrorFocusKey((key) => key + 1);
      setStep(2);
      return;
    }
    if (
      !overview ||
      !quote ||
      quoting ||
      quoteError ||
      promoError ||
      verifying ||
      !paystackAvailable
    ) {
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const name = details.legalName.trim();
      const email = details.billingEmail.trim();
      const address = details.addressLine.trim();
      const cityValue = details.city.trim();
      const tax = details.taxId.trim();
      const countryValue = details.country.trim();
      const hasProfileInput = Boolean(name || email || address || cityValue || tax);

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
          refundPolicyAcknowledged: true,
        }),
      });

      if (res.mode === 'sandbox') {
        setSandboxError(null);
        setSandboxModal({
          reference: res.reference,
          amountMinor: res.settlementAmountMinor,
          currency: res.settlementCurrency,
        });
      } else if (res.authorizationUrl) {
        const safeUrl = safePaystackCheckoutUrl(res.authorizationUrl);
        if (!safeUrl) {
          // Never navigate to an unexpected host. This is treated as a failed
          // handoff, not a payment; the reference is shown for support.
          setCheckoutError(
            `Paystack did not return a valid secure payment link, so no payment page was opened. If you were already charged, contact support at ${supportEmail} with reference ${res.reference}.`,
          );
          return;
        }
        const session: SavedLiveSession = {
          reference: res.reference,
          authorizationUrl: safeUrl,
          configKey,
          config: {
            planKey,
            billingCycle,
            currency,
            extraSeats,
            addonKeys: [...addonKeys],
            appliedPromo,
            channel,
          },
          onboarding: onboardingFlow,
        };
        setLiveSession({
          reference: session.reference,
          authorizationUrl: session.authorizationUrl,
          configKey: session.configKey,
          onboarding: session.onboarding,
        });
        setRedirecting(true);
        saveLiveSession(session);
        pushToast(
          'Paystack secure checkout is opening. Use the fallback link if you are not redirected.',
          'info',
        );
      } else {
        setCheckoutError('Paystack did not return a payment link, so no payment was started.');
      }
    } catch (err) {
      setRedirecting(false);
      setCheckoutError(customerFacingPaymentError(err, supportEmail, 'initialize'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleStartOver = () => {
    setRedirecting(false);
    setLiveSession(null);
    clearSavedLiveSession();
    idempotencyKeyRef.current = null;
    setCheckoutError(null);
    setPaymentNotice(null);
  };

  /* ----------------------------------------------------------------------
     Sandbox completion (explicit synthetic demo only)
     ---------------------------------------------------------------------- */

  const handleCompleteSandbox = async () => {
    if (!sandboxModal || completingSandboxRef.current) return;
    completingSandboxRef.current = true;
    setCompletingSandbox(true);
    setSandboxError(null);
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
      setSandboxError(null);
      idempotencyKeyRef.current = null;
      setPaymentNotice(null);
      setRedirecting(false);
      setMobileSummaryOpen(false);
      setReceipt({
        ...res.invoice,
        reference: res.transaction.reference,
        mode: res.transaction.mode,
      });
      setRefundPolicyAcknowledged(false);
      clearSavedLiveSession();
      pushToast(`Sandbox invoice ${res.invoice.invoiceNumber} settled.`, 'ok');
      await loadOverview();
      // G-02: same auth refresh after sandbox settlement.
      await refreshMe().catch(() => null);
    } catch (err) {
      setSandboxError(customerFacingPaymentError(err, supportEmail, 'initialize'));
    } finally {
      completingSandboxRef.current = false;
      setCompletingSandbox(false);
    }
  };

  const closeSandboxModal = () => {
    if (completingSandbox) return;
    setSandboxModal(null);
    setSandboxError(null);
  };

  /* ----------------------------------------------------------------------
     Derived payment availability + announcements
     ---------------------------------------------------------------------- */

  let payDisabledReason: string | null = null;
  if (!paystackUnavailable) {
    if (!refundPolicyAcknowledged) {
      payDisabledReason = REFUND_POLICY_ACK_REQUIRED_MESSAGE;
    } else if (quoteError) {
      payDisabledReason =
        'Payment is disabled until the order total is recalculated. Retry the total before paying.';
    } else if (promoError) {
      payDisabledReason =
        "Your promo code couldn't be applied. Edit or remove it on the Plan step before paying.";
    } else if (quoting || !quote) {
      payDisabledReason = 'Payment is disabled while your order total is updating.';
    } else if (verifying) {
      payDisabledReason =
        'A payment is being verified. Wait for the result before starting another payment.';
    }
  }
  const canPay = Boolean(
    overview &&
      quote &&
      !quoting &&
      !quoteError &&
      !promoError &&
      paystackAvailable &&
      !verifying &&
      refundPolicyAcknowledged,
  );

  const totalAnnouncement = quote
    ? `Order total: ${formatCurrencyMinor(quote.totalMinor, quote.currency)}${
        quoteError ? '. Total needs refresh before payment.' : ''
      }`
    : quoteError
      ? 'Order total is unavailable. Retry the total before paying.'
      : loading || quoting
        ? 'Calculating order total.'
        : '';
  const stepAnnouncement = receipt
    ? `Payment confirmed. Invoice ${receipt.invoiceNumber}.`
    : `Step ${step} of 3: ${stepMeta.label}. ${stepMeta.heading}.`;
  const paymentAnnouncement = verifying
    ? 'Verifying your payment with the billing service.'
    : paymentNotice
      ? `Payment not confirmed yet. ${paymentNotice}`
      : liveSession
        ? redirecting
          ? "Opening Paystack's secure payment page."
          : 'Paystack payment page is ready.'
        : receipt
          ? 'Payment confirmed. Your receipt is ready.'
          : '';

  const showDock = !receipt && (loading || Boolean(overview));
  const sandbox = Boolean(overview?.isSandbox);
  const hasNotices = Boolean(
    sandbox ||
      paystackUnavailable ||
      checkoutError ||
      verifying ||
      paymentNotice ||
      (quoteError && step !== 3),
  );

  /* ----------------------------------------------------------------------
     Shared notice pieces
     ---------------------------------------------------------------------- */

  const errorNotice = checkoutError ? (
    <div
      ref={errorRef}
      tabIndex={-1}
      role="alert"
      className="co-notice co-notice--danger co-notice--focusable"
      aria-labelledby="co-checkout-error-title"
    >
      <span className="co-notice-icon" aria-hidden="true">
        <AlertCircle />
      </span>
      <div className="co-notice-body">
        <p id="co-checkout-error-title" className="co-notice-title">
          Checkout needs your attention
        </p>
        <p className="co-notice-text">{checkoutError}</p>
        {visibleReference ? (
          <p className="co-notice-ref">
            <span>Reference</span>
            <code>{visibleReference}</code>
          </p>
        ) : null}
        {returnRef || visibleReference ? (
          <div className="co-notice-actions">
            {returnRef ? (
              <button
                type="button"
                className="co-btn co-btn--secondary co-btn--sm"
                onClick={() => void verifyReference(returnRef)}
                disabled={verifying}
              >
                {verifying ? <Spinner /> : <RefreshCw aria-hidden="true" />}
                <span>{verifying ? 'Verifying...' : 'Verify payment again'}</span>
              </button>
            ) : null}
            <a href={supportMailto} className="co-notice-link">
              Contact support
            </a>
          </div>
        ) : null}
      </div>
    </div>
  ) : null;

  const verifyingNotice = verifying ? (
    <div className="co-notice co-notice--info" role="status" aria-live="polite">
      <span className="co-notice-icon" aria-hidden="true">
        <Spinner />
      </span>
      <div className="co-notice-body">
        <p className="co-notice-title">Verifying your payment</p>
        <p className="co-notice-text">
          Confirming reference <span className="co-mono">{visibleReference || '...'}</span> with the
          billing service. This can take a few seconds - keep this page open.
        </p>
        <p className="co-notice-text">
          Payment is confirmed by our server, not by the browser returning to this page.
        </p>
      </div>
    </div>
  ) : null;

  const pendingNotice = paymentNotice ? (
    <div className="co-notice co-notice--warn" role="status" aria-live="polite">
      <span className="co-notice-icon" aria-hidden="true">
        <Clock />
      </span>
      <div className="co-notice-body">
        <p className="co-notice-title">Payment not confirmed yet</p>
        <p className="co-notice-text">{paymentNotice}</p>
        <p className="co-notice-text">
          If you have already been debited, do not pay again - verify first or contact support with
          your reference.
        </p>
        {visibleReference ? (
          <p className="co-notice-ref">
            <span>Reference</span>
            <code>{visibleReference}</code>
          </p>
        ) : null}
        <div className="co-notice-actions">
          {visibleReference ? (
            <button
              type="button"
              className="co-btn co-btn--secondary co-btn--sm"
              onClick={() => void verifyReference(visibleReference)}
              disabled={verifying}
            >
              {verifying ? <Spinner /> : <RefreshCw aria-hidden="true" />}
              <span>{verifying ? 'Verifying...' : 'Verify again'}</span>
            </button>
          ) : null}
          <a href={supportMailto} className="co-notice-link">
            Contact support
          </a>
        </div>
      </div>
    </div>
  ) : null;

  const sessionBar =
    liveSession && step !== 3 ? (
      <section className="co-session-bar no-print" aria-labelledby="co-session-bar-title">
        <span className="co-session-bar-icon" aria-hidden="true">
          <Lock />
        </span>
        <div className="co-session-bar-body">
          <p className="co-eyebrow">Paystack secure checkout</p>
          <h2 id="co-session-bar-title" className="co-session-bar-title">
            {redirecting ? "Taking you to Paystack's secure page..." : 'Your Paystack payment page is ready.'}
          </h2>
          <p className="co-session-bar-text">
            {redirecting
              ? 'Opening Paystack in this tab. If nothing happens, use the secure link below.'
              : 'Continue to Paystack in this tab to finish paying. If you already paid, verify now.'}
          </p>
          <p className="co-notice-ref">
            <span>Reference</span>
            <code>{liveSession.reference}</code>
          </p>
        </div>
        <div className="co-session-bar-actions">
          {sessionUrl ? (
            <a
              href={sessionUrl}
              className="co-btn co-btn--primary co-btn--md"
              rel="noopener noreferrer"
            >
              <span>Continue to Paystack</span>
              <ExternalLink aria-hidden="true" />
            </a>
          ) : null}
          <button
            type="button"
            className="co-btn co-btn--secondary co-btn--md"
            onClick={() => void verifyReference(liveSession.reference)}
            disabled={verifying}
          >
            {verifying ? <Spinner /> : <RefreshCw aria-hidden="true" />}
            <span>{verifying ? 'Verifying...' : 'Verify now'}</span>
          </button>
        </div>
      </section>
    ) : null;

  const receiveEmptyError = !overview && !loading ? checkoutError : null;

  /* ----------------------------------------------------------------------
     Render
     ---------------------------------------------------------------------- */

  return (
    <div
      className={clsx('checkout-root force-light', showDock && 'checkout-root--with-dock')}
    >
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {totalAnnouncement}
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {stepAnnouncement}
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {paymentAnnouncement}
      </div>

      <header className="checkout-masthead">
        <div className="co-container co-masthead-inner">
          <div className="co-topbar">
            <div className="co-topbar-left">
              <Link to="/" className="co-brand" aria-label="Tessera home">
                <TesseraMark tone="light" size="md" />
              </Link>
              <span className="co-brand-divider" aria-hidden="true" />
              <span className="co-secure-label">
                <Lock aria-hidden="true" />
                <span>Secure checkout</span>
              </span>
            </div>
            <div className="co-topbar-right">
              <a href={supportMailto} className="co-toplink co-toplink--support">
                <Mail aria-hidden="true" />
                <span>Support</span>
              </a>
              <Link to="/org/billing" className="co-toplink">
                <ArrowLeft aria-hidden="true" />
                <span>Back to billing</span>
              </Link>
            </div>
          </div>

          <div className="co-hero">
            <div className="co-hero-copy">
              <p className="co-hero-eyebrow">Tessera Secure Checkout</p>
              <h1 className="co-hero-title">
                {receipt ? (
                  <>
                    Payment confirmed, <em>with care</em>.
                  </>
                ) : (
                  <>
                    Complete your subscription, <em>securely</em>.
                  </>
                )}
              </h1>
              <p className="co-hero-lede">
                {receipt
                  ? 'Your payment was verified by our server and your receipt is below. A record is also kept in your workspace billing history.'
                  : "Choose your plan, confirm your billing details, and pay on Paystack's secure hosted page. Card and bank credentials never touch Tessera."}
              </p>
              {!receipt ? (
                <ul className="co-hero-facts">
                  <li>
                    <ShieldCheck aria-hidden="true" />
                    <span>Payments processed by Paystack</span>
                  </li>
                  <li>
                    <CheckCircle2 aria-hidden="true" />
                    <span>Server-calculated totals</span>
                  </li>
                  <li>
                    <Lock aria-hidden="true" />
                    <span>No card credentials stored by Tessera</span>
                  </li>
                </ul>
              ) : null}
            </div>
            <div className="co-hero-ornament" aria-hidden="true">
              <span />
              <span />
            </div>
          </div>

          {receipt ? (
            <div className="co-complete-banner">
              <CheckCircle2 aria-hidden="true" />
              <span>Payment complete - your receipt is below.</span>
            </div>
          ) : (
            <CheckoutStepper step={step} onNavigate={goToStep} />
          )}
        </div>
      </header>

      <main className="checkout-main" id="checkout-main">
        <div className="co-container">
          {receipt ? (
            <>
              {errorNotice ? <div className="co-notices no-print">{errorNotice}</div> : null}
              <CheckoutReceipt
                receipt={receipt}
                overview={overview}
                legalName={details.legalName}
                onboardingFlow={onboardingFlow}
                supportEmail={supportEmail}
              />
            </>
          ) : !overview && !loading ? (
            <div
              ref={errorRef}
              tabIndex={-1}
              role="alert"
              aria-labelledby="co-load-error-title"
              className="co-load-error"
            >
              <span className="co-load-error-icon" aria-hidden="true">
                <AlertCircle />
              </span>
              <p className="co-eyebrow">Checkout unavailable</p>
              <h2 id="co-load-error-title" className="co-load-error-title">
                We couldn't load your checkout.
              </h2>
              <p className="co-load-error-text">
                {receiveEmptyError ||
                  'Something went wrong while loading your billing details. No charge was made. Try again, or contact support if it continues.'}
              </p>
              <div className="co-load-error-actions">
                <button
                  type="button"
                  className="co-btn co-btn--primary co-btn--md"
                  onClick={() => {
                    setCheckoutError(null);
                    void loadOverview();
                  }}
                >
                  <RefreshCw aria-hidden="true" />
                  <span>Try again</span>
                </button>
                <Link to="/org/billing" className="co-btn co-btn--secondary co-btn--md">
                  <ArrowLeft aria-hidden="true" />
                  <span>Back to billing</span>
                </Link>
                <a href={supportMailto} className="co-notice-link">
                  Contact support at {supportEmail}
                </a>
              </div>
            </div>
          ) : (
            <>
              {hasNotices ? (
                <div className="co-notices no-print">
                  {sandbox ? (
                    <div className="co-notice co-notice--demo" role="status">
                      <span className="co-notice-icon" aria-hidden="true">
                        <FlaskConical />
                      </span>
                      <div className="co-notice-body">
                        <p className="co-notice-title">Demonstration sandbox checkout</p>
                        <p className="co-notice-text">
                          You're evaluating inside Meridian Capital's isolated sandbox. Completing
                          checkout generates a synthetic Paystack transaction and invoice without
                          contacting live card networks. No real charge is made.
                        </p>
                      </div>
                    </div>
                  ) : null}

                  {paystackUnavailable ? (
                    <div className="co-notice co-notice--warn" role="status" aria-live="polite">
                      <span className="co-notice-icon" aria-hidden="true">
                        <AlertCircle />
                      </span>
                      <div className="co-notice-body">
                        <p className="co-notice-title">Payments temporarily unavailable</p>
                        <p className="co-notice-text">
                          Secure payments are temporarily unavailable. No charge was made.
                          Contact support at{' '}
                          <a href={supportMailto} className="co-inline-link">
                            {supportEmail}
                          </a>
                          and we'll help you complete your subscription.
                        </p>
                      </div>
                    </div>
                  ) : null}

                  {errorNotice}
                  {verifyingNotice}
                  {pendingNotice}

                  {quoteError && step !== 3 ? (
                    <QuoteRecovery
                      message={quoteError}
                      quoting={quoting}
                      onRetry={() => void fetchQuote()}
                    />
                  ) : null}
                </div>
              ) : null}

              {sessionBar}

              <div className="co-layout">
                <div className="co-main-col">
                  {loading && !overview ? (
                    <LoadingSkeleton />
                  ) : overview ? (
                    <section className="co-step-panel" aria-labelledby="checkout-step-heading">
                      <div key={step} className="co-step-enter">
                        <p className="co-eyebrow">
                          Step {step} of 3 - {stepMeta.label}
                        </p>
                        <h2
                          id="checkout-step-heading"
                          ref={stepHeadingRef}
                          tabIndex={-1}
                          className="co-step-heading"
                        >
                          {stepMeta.heading}
                        </h2>
                        <p className="co-step-lede">{stepMeta.description}</p>

                        {step === 1 ? (
                          <CheckoutPlanStep
                            overview={overview}
                            planKey={planKey}
                            billingCycle={billingCycle}
                            currency={currency}
                            extraSeats={extraSeats}
                            addonKeys={addonKeys}
                            promoInput={promoInput}
                            appliedPromo={appliedPromo}
                            promoError={promoError}
                            curDef={
                              overview.currencies.find((c) => c.code === currency) ??
                              overview.currencies[0]
                            }
                            onSelectPlan={handleSelectPlan}
                            onSelectCycle={setBillingCycle}
                            onSelectCurrency={setCurrency}
                            onExtraSeatsChange={setExtraSeats}
                            onToggleAddon={handleToggleAddon}
                            onPromoInputChange={setPromoInput}
                            onApplyPromo={handleApplyPromo}
                            onContinue={() => goToStep(2)}
                          />
                        ) : null}

                        {step === 2 ? (
                          <CheckoutDetailsStep
                            values={details}
                            errors={detailsErrors}
                            errorFocusKey={detailsErrorFocusKey}
                            channel={channel}
                            onFieldChange={handleDetailChange}
                            onChannelChange={setChannel}
                            onBack={() => goToStep(1)}
                            onContinue={handleDetailsContinue}
                          />
                        ) : null}

                        {step === 3 ? (
                          <CheckoutReviewStep
                            overview={overview}
                            quote={quote}
                            quoting={quoting}
                            quoteError={quoteError}
                            promoError={promoError}
                            onRetryQuote={() => void fetchQuote()}
                            planKey={planKey}
                            billingCycle={billingCycle}
                            extraSeats={extraSeats}
                            addonKeys={addonKeys}
                            appliedPromo={appliedPromo}
                            channel={channel}
                            details={details}
                            settlementInfo={settlementInfo}
                            liveSession={liveSession}
                            redirecting={redirecting}
                            staleSession={staleSession}
                            submitting={submitting}
                            verifying={verifying}
                            canPay={canPay}
                            payDisabledReason={payDisabledReason}
                            refundPolicyAcknowledged={refundPolicyAcknowledged}
                            onRefundPolicyAcknowledgedChange={setRefundPolicyAcknowledged}
                            paystackUnavailable={paystackUnavailable}
                            supportEmail={supportEmail}
                            onEditPlan={() => goToStep(1)}
                            onEditDetails={() => goToStep(2)}
                            onInitialize={handleInitialize}
                            onVerify={(reference) => void verifyReference(reference)}
                            onStartOver={handleStartOver}
                          />
                        ) : null}
                      </div>
                    </section>
                  ) : null}
                </div>

                <aside className="co-summary-col" aria-label="Order summary">
                  <CheckoutOrderSummary
                    quote={quote}
                    quoting={quoting}
                    quoteError={quoteError}
                    overview={overview}
                    settlementInfo={settlementInfo}
                  />
                </aside>
              </div>
            </>
          )}
        </div>
      </main>

      <footer className="checkout-footer no-print">
        <div className="co-container co-footer-inner">
          <p className="co-footer-brand">
            <TesseraMark tone="dark" size="sm" />
            <span>An independent venture by AI Azimara</span>
          </p>
          <nav className="co-footer-links" aria-label="Checkout legal and support">
            <Link to="/privacy">Privacy Notice</Link>
            <Link to="/terms">Terms of Service</Link>
            <Link to={REFUND_POLICY_PATH}>No-Refund Policy</Link>
            <a href={supportMailto}>Support</a>
          </nav>
          <p className="co-footer-note">
            Payments are processed by Paystack, a PCI DSS Level 1 Service Provider. Tessera never
            receives or stores full card or bank credentials. (c) {new Date().getFullYear()} Tessera
            by AI Azimara.
          </p>
        </div>
      </footer>

      {showDock ? (
        <div className="co-mobile-dock no-print">
          <div className="co-mobile-dock-inner">
            <div className="co-mobile-dock-total">
              <span className="co-mobile-dock-label">
                Total due
                {quoteError ? ' - needs refresh' : ''}
              </span>
              {quote ? (
                <span
                  key={`${quote.currency}-${quote.totalMinor}`}
                  className="co-mobile-dock-amount co-quote-change"
                >
                  {formatCurrencyMinor(quote.totalMinor, quote.currency)}
                </span>
              ) : (
                <span className="co-mobile-dock-amount is-muted">
                  {quoteError ? 'Unavailable' : loading || quoting ? 'Calculating...' : '-'}
                </span>
              )}
            </div>
            <button
              ref={dockButtonRef}
              type="button"
              className="co-btn co-btn--champagne co-btn--sm co-mobile-dock-btn"
              onClick={() => setMobileSummaryOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={mobileSummaryOpen}
              aria-label="Open order summary and totals"
            >
              <ReceiptText aria-hidden="true" />
              <span>Summary</span>
              <ChevronUp aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Mobile order summary sheet (same server quote as the desktop column) */}
      <Dialog
        open={mobileSummaryOpen}
        onClose={closeMobileSummary}
        title="Order summary"
        description="Server-calculated total, plan composition, and renewal terms."
        maxWidth="max-w-md"
      >
        <div className="co-summary-dialog">
          <CheckoutOrderSummary
            quote={quote}
            quoting={quoting}
            quoteError={quoteError}
            overview={overview}
            settlementInfo={settlementInfo}
            variant="sheet"
          />
        </div>
      </Dialog>

      {/* Sandbox completion modal - the only place a synthetic card can be chosen */}
      <Dialog
        open={Boolean(sandboxModal)}
        onClose={closeSandboxModal}
        title="Paystack Sandbox Authorization"
        description="Isolated synthetic checkout. Select a simulated payment instrument to record a paid sandbox invoice. No real card network is contacted."
        footer={
          <>
            <button
              type="button"
              className="co-btn co-btn--secondary co-btn--md"
              onClick={closeSandboxModal}
              disabled={completingSandbox}
            >
              Cancel
            </button>
            <button
              type="button"
              className="co-btn co-btn--primary co-btn--md"
              onClick={() => void handleCompleteSandbox()}
              disabled={completingSandbox}
            >
              {completingSandbox ? <Spinner /> : null}
              <span>{completingSandbox ? 'Recording sandbox payment...' : 'Authorize sandbox payment'}</span>
            </button>
          </>
        }
      >
        {sandboxModal ? (
          <div className="co-sandbox-dialog">
            <div className="co-sandbox-summary">
              <div className="co-sandbox-row">
                <span>Reference</span>
                <code>{sandboxModal.reference}</code>
              </div>
              <div className="co-sandbox-row">
                <span>Amount</span>
                <strong>{formatCurrencyMinor(sandboxModal.amountMinor, sandboxModal.currency)}</strong>
              </div>
              <div className="co-sandbox-row">
                <span>Channel</span>
                <span>{CHANNEL_LABELS[channel] ?? channel.replace(/_/g, ' ')}</span>
              </div>
            </div>
            <p className="co-sandbox-note">
              <FlaskConical aria-hidden="true" />
              <span>
                Synthetic sandbox authorization: no live card network is contacted and no real
                charge is made. This demo invoice is isolated to the demonstration workspace.
              </span>
            </p>
            {sandboxError ? (
              <p className="co-sandbox-error" role="alert">
                <AlertCircle aria-hidden="true" />
                <span>{sandboxError}</span>
              </p>
            ) : null}
            {channel === 'card' ? (
              <div className="co-form-grid">
                <CheckoutField id="checkout-sandbox-brand" label="Test card brand">
                  {(aria) => (
                    <select
                      id="checkout-sandbox-brand"
                      className="co-input co-select"
                      value={sandboxCardBrand}
                      onChange={(event) => setSandboxCardBrand(event.target.value)}
                      {...aria}
                    >
                      <option value="Visa">Visa (Paystack test)</option>
                      <option value="Mastercard">Mastercard (Paystack test)</option>
                      <option value="Verve">Verve (Paystack test)</option>
                    </select>
                  )}
                </CheckoutField>
                <CheckoutField id="checkout-sandbox-last4" label="Last 4 digits">
                  {(aria) => (
                    <select
                      id="checkout-sandbox-last4"
                      className="co-input co-select"
                      value={sandboxCardLast4}
                      onChange={(event) => setSandboxCardLast4(event.target.value)}
                      {...aria}
                    >
                      <option value="4081">**** 4081 (Success)</option>
                      <option value="5100">**** 5100 (Success)</option>
                      <option value="5061">**** 5061 (Success)</option>
                    </select>
                  )}
                </CheckoutField>
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
