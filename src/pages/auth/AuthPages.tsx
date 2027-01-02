import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, MailCheck, ShieldCheck } from 'lucide-react';
import { TesseraMark } from '../../components/brand/TesseraMark';
import { demoSandboxEnabled } from '../../lib/sandboxFlag';
import { ASSETS, EditorialImage } from '../../lib/assets.tsx';
import { Alert, Button, Field, Input } from '../../components/ui';
import { useAuth, type SignupIntentPayload } from '../../lib/auth';
import { apiJson } from '../../lib/firebase';
import { dashboardPathForRole } from '../../lib/dashboard';
import { evaluatePasswordStrength, formatCurrencyMinor, type BillingCycle, type CurrencyCode } from '../../domain/billingAndTools';
import { SIGNUP_ROLES, type SignupRole } from '../../domain/signupRoles';
import {
  buildSignupCheckoutNext,
  isCheckoutNext,
  isSelectableSignupCurrency,
  isSelectableSignupPlan,
  isSafeInternalNext,
  normalizeSignupIntent,
  type SignupIntent,
  type SignupSelfServePlanKey,
} from '../../domain/signupIntent';

type AuthVariant = 'sign-in' | 'sign-up' | 'verify' | 'recover' | 'reset' | 'invitation';

interface InvitationPreview {
  organizationName: string;
  roleKey: string;
  invitedByName: string;
  status: string;
  expiresAt: string;
  isDemo: boolean;
}

interface SignupPlanEntitlement {
  key?: string;
  label?: string;
  value?: string;
  kind?: string;
  included?: boolean;
  shared?: boolean;
}

interface SignupPlanOption {
  key: string;
  name: string;
  tagline?: string;
  description?: string;
  monthlyUsd: number | null;
  includedSeats?: number;
  annualDiscountPercent?: number;
  highlights?: string[];
  entitlements?: SignupPlanEntitlement[];
}

interface SignupCurrencyOption {
  code: string;
  label?: string;
  rateFromUsd: number;
  minorFactor: number;
}

interface SignupPlansResponse {
  plans?: SignupPlanOption[];
  currencies?: SignupCurrencyOption[];
}

const COPY: Record<AuthVariant, { eyebrow: string; heading: string; subtitle: string }> = {
  'sign-in': {
    eyebrow: 'Private Workspace',
    heading: 'Enter your private workspace.',
    subtitle: 'Sign in with your email and password to reach your role-specific dashboard.',
  },
  'sign-up': {
    eyebrow: 'Create Workspace',
    heading: 'Create your Tessera account.',
    subtitle:
      'Choose a plan, create your account and confirm your email with a 6-digit code. Free accounts continue to onboarding; paid plans continue to secure checkout after verification, where the final price is confirmed server-side. The 2-day Pro trial starts when your workspace is provisioned.',
  },
  verify: {
    eyebrow: 'Email Verification',
    heading: 'Confirm your email address.',
    subtitle: 'Verification links are confirmed only when you choose to verify. After confirmation, sign in to continue — including any checkout or invitation you started.',
  },
  recover: {
    eyebrow: 'Password Recovery',
    heading: 'Reset your password.',
    subtitle: 'Enter the email address associated with your account and we will send a secure reset link.',
  },
  reset: {
    eyebrow: 'Choose New Password',
    heading: 'Set a new password.',
    subtitle: 'Choose a strong password for your Tessera account. The reset link expires after one hour.',
  },
  invitation: {
    eyebrow: 'Workspace Invitation',
    heading: 'You have been invited to Tessera.',
    subtitle: 'Review the workspace invitation details and sign in or create an account to accept membership.',
  },
};

function sanitizeNext(raw: string | null): string | null {
  if (!isSafeInternalNext(raw)) return null;
  return raw;
}

/** Exact auth-area path match: '/auth' or a '/auth/<segment>' path, never a
 * prefix look-alike such as /auth-evil. */
function isAuthPath(p: string | null | undefined): boolean {
  return Boolean(p && (p === '/auth' || p.startsWith('/auth/')));
}

/** Exact invitation continuation match: the invitation page or its query form,
 * never a prefix look-alike such as /auth/invitation-evil. */
function isInvitationPath(p: string | null | undefined): boolean {
  return Boolean(p && (p === '/auth/invitation' || p.startsWith('/auth/invitation?')));
}

function signupIntentFromNext(next: string | null): { plan: string | null; cycle: string | null; currency: string | null } {
  if (!isCheckoutNext(next)) return { plan: null, cycle: null, currency: null };
  try {
    const parsed = new URL(next, 'https://tessera.invalid');
    return {
      plan: parsed.searchParams.get('plan'),
      cycle: parsed.searchParams.get('cycle'),
      currency: parsed.searchParams.get('currency'),
    };
  } catch {
    return { plan: null, cycle: null, currency: null };
  }
}

function signInHrefWithNext(next: string | null): string {
  return next && isSafeInternalNext(next) ? `/auth/sign-in?next=${encodeURIComponent(next)}` : '/auth/sign-in';
}

function formatPlanPrice(monthlyUsd: number, currency: SignupCurrencyOption | undefined): string {
  if (!currency) return `$${monthlyUsd}`;
  return formatCurrencyMinor(Math.round(monthlyUsd * Number(currency.rateFromUsd) * Number(currency.minorFactor)), currency.code);
}

/** Up to three concise, enforced entitlement lines for a plan card. */
function planEntitlementBullets(plan: SignupPlanOption): string[] {
  const entitlements = Array.isArray(plan.entitlements) ? plan.entitlements : [];
  const describe = (entry: SignupPlanEntitlement): string => `${entry.label}: ${entry.value}`;
  const differentiating = entitlements.filter(
    (entry) => entry && entry.included !== false && entry.kind !== 'baseline' && entry.label && entry.value,
  );
  const baseline = entitlements.filter((entry) => entry && entry.kind === 'baseline' && entry.label && entry.value);
  const bullets = [...differentiating, ...baseline].slice(0, 3).map(describe);
  if (bullets.length > 0) return bullets;
  // Fallback for a stale cached response that predates normalized entitlements.
  const fallback: string[] = [];
  if (typeof plan.includedSeats === 'number') {
    fallback.push(`${plan.includedSeats} ${plan.includedSeats === 1 ? 'seat' : 'seats'} included`);
  }
  for (const highlight of plan.highlights ?? []) {
    if (fallback.length >= 3) break;
    fallback.push(highlight);
  }
  return fallback.slice(0, 3);
}

const PLAN_KEY_ORDER: SignupSelfServePlanKey[] = ['free', 'professional', 'team', 'network'];

export function AuthPage({ variant }: { variant: AuthVariant }) {
  const {
    me,
    signInEmail,
    signUpEmail,
    verifySignupCode,
    resendVerificationEmail,
    sendResetEmail,
    resetPassword,
    startSandbox,
    refreshMe,
    authenticating,
    error,
    clearError,
    mfaPending,
    submitMfaCode,
    clearMfaPending,
  } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const explicitNext = sanitizeNext(params.get('next'));
  const inviteToken = params.get('token') || '';
  const resetToken = params.get('token') || '';
  const refCode = params.get('ref') || '';
  const copy = COPY[variant];
  const verifyToken = params.get('token') || '';
  const nextIntent = signupIntentFromNext(explicitNext);
  const initialIntent = normalizeSignupIntent({
    plan: params.get('plan') ?? nextIntent.plan,
    cycle: params.get('cycle') ?? nextIntent.cycle,
    currency: params.get('currency') ?? nextIntent.currency,
  });
  const [verifyState, setVerifyState] = useState<'idle' | 'checking' | 'done' | 'error'>('idle');
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifyPromoted, setVerifyPromoted] = useState(false);
  const [verifyNext, setVerifyNext] = useState<string | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [mfaCode, setMfaCode] = useState('');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signupRole, setSignupRole] = useState<SignupRole>('member');
  const [showPw, setShowPw] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [pendingAction, setPendingAction] = useState<'email' | 'sandbox' | null>(null);
  const [resetDone, setResetDone] = useState(false);
  const [sandboxDemo, setSandboxDemo] = useState(false);
  const [referralBanner, setReferralBanner] = useState<string | null>(null);
  const [invitePreview, setInvitePreview] = useState<InvitationPreview | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [acceptingInvite, setAcceptingInvite] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<SignupSelfServePlanKey>(initialIntent.plan);
  const [selectedCycle, setSelectedCycle] = useState<BillingCycle>(initialIntent.cycle);
  const [selectedCurrency, setSelectedCurrency] = useState<CurrencyCode>(initialIntent.currency);
  const [catalog, setCatalog] = useState<SignupPlansResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogReload, setCatalogReload] = useState(0);
  const [signupStage, setSignupStage] = useState<'form' | 'verify'>('form');
  const [otpCode, setOtpCode] = useState('');
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpVerified, setOtpVerified] = useState(false);
  const [otpNeedsSignIn, setOtpNeedsSignIn] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);

  const invitationFlow = variant === 'sign-up' && isInvitationPath(explicitNext);
  const selectedIntent: SignupIntent = normalizeSignupIntent(
    invitationFlow ? {} : { plan: selectedPlan, cycle: selectedCycle, currency: selectedCurrency },
  );
  const checkoutNextFromUrl = isCheckoutNext(explicitNext) ? explicitNext : null;
  // An invitation continuation must never be lost to the onboarding redirect:
  // once the invitation is accepted the invitee can finish onboarding from the
  // workspace, but a dropped invitation token cannot be recovered.
  const invitationNextFromUrl = isInvitationPath(explicitNext) ? explicitNext : null;
  // Paid continuation wins over the onboarding redirect; Free sign-ups keep
  // the existing onboarding/dashboard path.
  const paidNext =
    variant === 'sign-up' && !invitationFlow
      ? buildSignupCheckoutNext(selectedIntent)
      : variant === 'sign-in'
        ? checkoutNextFromUrl
        : null;
  const signupIntentPayload: SignupIntentPayload | undefined =
    variant === 'sign-up' && !invitationFlow
      ? { plan: selectedIntent.plan, cycle: selectedIntent.cycle, currency: selectedIntent.currency }
      : undefined;
  const signupPlans = (catalog?.plans ?? [])
    .filter((plan): plan is SignupPlanOption => isSelectableSignupPlan(plan))
    .sort((a, b) => {
      const ai = PLAN_KEY_ORDER.indexOf(a.key as SignupSelfServePlanKey);
      const bi = PLAN_KEY_ORDER.indexOf(b.key as SignupSelfServePlanKey);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
  const signupCurrencies = (catalog?.currencies ?? []).filter(
    (currency): currency is SignupCurrencyOption => isSelectableSignupCurrency(currency),
  );
  const activeCurrency = signupCurrencies.find((currency) => currency.code === selectedCurrency);
  const annualDiscount =
    signupPlans.find((plan) => plan.key === 'professional')?.annualDiscountPercent ??
    signupPlans.find((plan) => (plan.monthlyUsd ?? 0) > 0)?.annualDiscountPercent ??
    20;
  const selectedPlanLabel =
    signupPlans.find((plan) => plan.key === selectedPlan)?.name ??
    (selectedPlan === 'professional' ? 'Pro' : selectedPlan === 'team' ? 'Business' : selectedPlan === 'network' ? 'Network' : 'Free');
  const signupCtaLabel = invitationFlow
    ? 'Start free trial - 2 days'
    : selectedPlan === 'free'
      ? 'Create free account'
      : 'Verify email & continue to payment';
  const verifyDoneHref = signInHrefWithNext(verifyNext);

  const strength = evaluatePasswordStrength(password);
  const strengthColors = ['bg-line', 'bg-tone-danger', 'bg-tone-warn', 'bg-warm', 'bg-tone-ok'];

  useEffect(() => {
    clearError();
    setNotice(null);
    setPassword('');
    setResetDone(false);
    setSignupStage('form');
    setOtpCode('');
    setOtpError(null);
    setOtpVerified(false);
    setOtpNeedsSignIn(false);
    setResendCooldown(0);
    setVerifyState('idle');
    setVerifyError(null);
    setVerifyPromoted(false);
    setVerifyNext(null);
  }, [variant, clearError]);

  useEffect(() => {
    let live = true;
    demoSandboxEnabled().then((on) => {
      if (live) setSandboxDemo(on);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [resendCooldown]);

  // Re-seed the plan selection from the URL whenever the sign-up route/next
  // changes (e.g. switching from a paid pricing CTA to an invitation link).
  useEffect(() => {
    if (variant !== 'sign-up') return;
    const fromUrl = normalizeSignupIntent({
      plan: params.get('plan') ?? nextIntent.plan,
      cycle: params.get('cycle') ?? nextIntent.cycle,
      currency: params.get('currency') ?? nextIntent.currency,
    });
    setSelectedPlan(fromUrl.plan);
    setSelectedCycle(fromUrl.cycle);
    setSelectedCurrency(fromUrl.currency);
    // `params` is intentionally read at the moment the route/next changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variant, explicitNext]);

  // Live plan pricing and enforced entitlements come from the public catalog;
  // nothing is hard-coded in the picker.
  useEffect(() => {
    if (variant !== 'sign-up' || invitationFlow) return;
    let live = true;
    const controller = new AbortController();
    setCatalogLoading(true);
    setCatalogError(null);
    fetch('/api/public/plans', { signal: controller.signal })
      .then(async (r) => {
        const body = (await r.json().catch(() => ({}))) as SignupPlansResponse & { error?: string };
        if (!r.ok) throw new Error(body.error || 'Unable to load live plan pricing.');
        return body;
      })
      .then((data) => {
        if (live) setCatalog(data);
      })
      .catch((e) => {
        if (!live || (e as { name?: string }).name === 'AbortError') return;
        setCatalogError(e instanceof Error ? e.message : 'Unable to load live plan pricing.');
      })
      .finally(() => {
        if (live) setCatalogLoading(false);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [variant, invitationFlow, catalogReload]);

  useEffect(() => {
    if (!refCode) return;
    const controller = new AbortController();
    fetch(`/api/public/referral/${encodeURIComponent(refCode)}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { valid?: boolean; label?: string; code?: string } | null) => {
        if (d?.valid) setReferralBanner(`Referred via ${d.label} (${d.code})`);
      })
      .catch((e) => {
        if ((e as { name?: string }).name !== 'AbortError') console.error('[Tessera] referral check failed:', e);
      });
    return () => controller.abort();
  }, [refCode]);

  useEffect(() => {
    if (variant !== 'invitation' || !inviteToken) return;
    const controller = new AbortController();
    setInviteError(null);
    fetch(`/api/public/invitations/${encodeURIComponent(inviteToken)}`, { signal: controller.signal })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || 'Invitation not found.');
        return body as InvitationPreview;
      })
      .then(setInvitePreview)
      .catch((e) => {
        if ((e as { name?: string }).name !== 'AbortError') {
          setInviteError(e instanceof Error ? e.message : 'Unable to load invitation.');
        }
      });
    return () => controller.abort();
  }, [variant, inviteToken]);

  const landingFor = (loaded: {
    actor: { role: string; platformRole?: string | null; isSandbox?: boolean };
    user?: { onboardingCompleted?: boolean } | null;
  }) => {
    // Validated paid checkout and invitation continuations take precedence over
    // onboarding; every other flow keeps the existing onboarding-first behaviour.
    // Free sign-ups never include a checkout next.
    if (paidNext) return paidNext;
    if (invitationNextFromUrl) return invitationNextFromUrl;
    // Onboarding-first applies to normal users only: platform operators skip the
    // 5-step flow (platform ops dashboard), guests are confined to their
    // proposal room and never loop /auth/complete-profile.
    const onboardingUser =
      loaded.user &&
      !loaded.user.onboardingCompleted &&
      !loaded.actor.isSandbox &&
      loaded.actor.platformRole !== 'platform_admin' &&
      loaded.actor.role !== 'external_participant';
    if (onboardingUser) return '/auth/complete-profile';
    return explicitNext || (loaded.actor.isSandbox ? '/app/home' : dashboardPathForRole(loaded.actor.role, loaded.actor.platformRole));
  };

  useEffect(() => {
    if (me && (variant === 'sign-in' || variant === 'sign-up')) {
      const continuationNext = paidNext || invitationNextFromUrl;
      if (continuationNext) {
        navigate(continuationNext, { replace: true });
      } else if (
        me.user &&
        !me.user.onboardingCompleted &&
        !me.actor.isSandbox &&
        me.actor.platformRole !== 'platform_admin' &&
        me.actor.role !== 'external_participant'
      ) {
        navigate('/auth/complete-profile', { replace: true });
      } else {
        navigate(explicitNext || dashboardPathForRole(me.actor.role, me.actor.platformRole), { replace: true });
      }
    }
  }, [me, variant, navigate, explicitNext, paidNext, invitationNextFromUrl]);

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pendingAction) return;
    setNotice(null);
    if (variant === 'sign-up') {
      if (!acceptedTerms) {
        setNotice('Please accept the Terms of Service and Privacy Notice to continue.');
        return;
      }
      if (strength.score < 2) {
        setNotice('Please choose a stronger password (at least 8 characters with mixed character types).');
        return;
      }
      setPendingAction('email');
      try {
        // F4: an invitation-flow sign-up never posts a picked workspace role -
        // the invitation sets the workspace role, so the personal workspace
        // provision falls back to member.
        const postedRole = invitationFlow ? 'member' : signupRole;
        const loaded = await signUpEmail(fullName, email, password, refCode || undefined, postedRole, signupIntentPayload);
        if (loaded === 'verification_sent') {
          // The same verification-code step is shown for every outcome (new
          // address, unverified existing account, verified existing account).
          setSignupStage('verify');
          setOtpCode('');
          setOtpError(null);
          setOtpVerified(false);
          setOtpNeedsSignIn(false);
          setResendCooldown(30);
          setNotice(null);
          return;
        }
        if (loaded) navigate(landingFor(loaded));
      } finally {
        setPendingAction(null);
      }
      return;
    }
    setPendingAction('email');
    try {
      const loaded = mfaPending ? await submitMfaCode(mfaCode || '') : await signInEmail(email, password, refCode || undefined);
      if (loaded) navigate(landingFor(loaded));
    } finally {
      setPendingAction(null);
    }
  };

  const handleForgotSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pendingAction) return;
    setPendingAction('email');
    try {
      const ok = await sendResetEmail(email);
      if (ok) {
        setNotice('If an account exists for that email, a password reset link has been dispatched. Check your inbox.');
        setCooldown(30);
      }
    } finally {
      setPendingAction(null);
    }
  };

  const handleResetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pendingAction) return;
    setNotice(null);
    if (strength.score < 2) {
      setNotice('Please choose a stronger password (at least 8 characters with mixed character types).');
      return;
    }
    setPendingAction('email');
    try {
      const ok = await resetPassword(resetToken, password);
      if (ok) {
        setResetDone(true);
        setPassword('');
      }
    } finally {
      setPendingAction(null);
    }
  };

  const handleResendVerify = async () => {
    if (verifyBusy || !me) return;
    setVerifyBusy(true);
    setVerifyError(null);
    try {
      await apiJson('/api/v1/me/verify-email/resend', { method: 'POST' });
      setNotice('Verification email resent. Check your inbox.');
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : 'Unable to resend the verification email.');
    } finally {
      setVerifyBusy(false);
    }
  };

  // Link verification is an explicit user action: email scanners and link
  // prefetchers that GET /auth/verify must never consume/verify the token.
  const handleVerifyLink = async () => {
    if (!verifyToken || verifyState === 'checking') return;
    setVerifyError(null);
    setVerifyState('checking');
    try {
      const d = await apiJson<{ ok: boolean; promoted?: boolean; next?: string }>('/api/public/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: verifyToken }),
      });
      setVerifyPromoted(Boolean(d.promoted));
      // The server returns the continuation embedded in the signed token; it is
      // re-validated here before being carried into the sign-in link.
      setVerifyNext(isSafeInternalNext(d.next) ? d.next : null);
      setVerifyState('done');
    } catch (e) {
      setVerifyError(e instanceof Error ? e.message : 'Unable to verify your email.');
      setVerifyState('error');
    }
  };

  const handleVerifyCode = async (e: FormEvent) => {
    e.preventDefault();
    if (otpBusy || pendingAction) return;
    setOtpError(null);
    const code = otpCode.replace(/\D/g, '');
    if (code.length !== 6) {
      setOtpError('Enter the 6-digit code from your email.');
      return;
    }
    setOtpBusy(true);
    try {
      const verified = await verifySignupCode(email, code);
      if (!verified) return;
      setOtpVerified(true);
      // Auto sign-in uses the email/password held only in component state for
      // this flow — never localStorage, sessionStorage, URLs or logs.
      const loaded = await signInEmail(email, password, refCode || undefined);
      if (loaded) {
        navigate(landingFor(loaded), { replace: true });
        return;
      }
      // Auto sign-in failed (e.g. MFA step-up, transient failure): the email is
      // verified, so fall back to sign-in with the validated continuation kept.
      setOtpNeedsSignIn(true);
    } finally {
      setOtpBusy(false);
    }
  };

  const handleResendCode = async () => {
    if (otpBusy || resendCooldown > 0) return;
    setOtpError(null);
    setOtpBusy(true);
    try {
      const ok = await resendVerificationEmail(email, signupIntentPayload);
      if (ok) {
        setResendCooldown(30);
        setOtpVerified(false);
        setOtpNeedsSignIn(false);
        setNotice('If that account still needs email verification, a fresh 6-digit code and fallback link are on their way. Check your inbox.');
      }
    } finally {
      setOtpBusy(false);
    }
  };

  const handleAcceptInvitation = async () => {
    if (!inviteToken) return;
    setAcceptingInvite(true);
    setInviteError(null);
    try {
      await apiJson(`/api/v1/invitations/${encodeURIComponent(inviteToken)}/accept`, { method: 'POST' });
      const updated = await refreshMe();
      // F6b: invitation accept honors onboarding-first like landingFor, so an
      // invitee lands /auth/complete-profile before the dashboard instead of
      // skipping the 5-step onboarding entirely. Platform operators skip the
      // flow; guests go straight to their proposal room.
      const actor = updated?.actor;
      if (
        updated?.user &&
        !updated.user.onboardingCompleted &&
        !actor?.isSandbox &&
        actor?.platformRole !== 'platform_admin' &&
        actor?.role !== 'external_participant'
      ) {
        navigate('/auth/complete-profile', { replace: true });
        return;
      }
      const next = explicitNext && !isAuthPath(explicitNext) ? explicitNext : dashboardPathForRole(updated?.actor.role, updated?.actor.platformRole);
      navigate(next);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Unable to accept invitation.');
    } finally {
      setAcceptingInvite(false);
    }
  };

  const handleSandbox = async () => {
    if (pendingAction) return;
    setPendingAction('sandbox');
    try {
      const loaded = await startSandbox('org_admin');
      if (loaded) navigate(explicitNext || dashboardPathForRole(loaded.actor.role, loaded.actor.platformRole));
    } finally {
      setPendingAction(null);
    }
  };

  const authLinkWithNext = (path: string) => {
    const q = new URLSearchParams();
    if (explicitNext) q.set('next', explicitNext);
    if (refCode) q.set('ref', refCode);
    const qs = q.toString();
    return `${path}${qs ? `?${qs}` : ''}`;
  };

  const invitationNext = `/auth/invitation?token=${encodeURIComponent(inviteToken)}`;

  return (
    <div className="grid min-h-screen bg-salon-aubergine text-salon-ivory lg:grid-cols-12">
      {/* Left architectural corridor image */}
      <div className="relative hidden overflow-hidden lg:col-span-6 lg:flex lg:flex-col lg:justify-between lg:p-12">
        <EditorialImage
          src={ASSETS.twoDoors}
          alt="Two recessed plum-limestone arched doorways framing a warm private passage"
          priority
          className="absolute inset-0 h-full w-full"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-b from-[#1A0E15]/72 via-[#1A0E15]/42 to-[#1A0E15]/88"
        />
        <div className="relative z-10 flex items-center justify-between">
          <Link to="/" aria-label="Tessera home">
            <TesseraMark tone="light" size="md" />
          </Link>
          <span className="rounded-full border border-salon-ivory/20 bg-[#1A0E15]/35 px-3 py-1 text-[10px] font-medium uppercase tracking-[0.16em] text-salon-gold backdrop-blur">
            Private by design
          </span>
        </div>

        <div className="relative z-10 max-w-md space-y-4">
          <p className="font-display text-3xl font-normal leading-snug text-salon-ivory xl:text-4xl">
            “Discover privately. Evaluate intelligently. Request permission. Connect mutually.”
          </p>
          <p className="text-[11px] text-salon-blush/65">Tessera · An independent venture by AI Azimara</p>
        </div>
      </div>

      {/* Right auth panel */}
      <div className="force-light flex flex-col justify-between bg-salon-ivory px-5 py-7 text-[#211B1D] sm:px-10 lg:col-span-6 lg:px-12 lg:py-10">
        <div className="flex items-center justify-between">
          <Link to="/" className="inline-flex min-h-10 items-center gap-1.5 text-xs font-medium text-[#5A474C] hover:text-[#211B1D]">
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Tessera</span>
          </Link>
          <div className="lg:hidden">
            <TesseraMark tone="dark" size="sm" />
          </div>
        </div>

        <div className="mx-auto my-7 w-full max-w-md space-y-5">
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8E623B]">{copy.eyebrow}</p>
            <h1 className="font-display text-3xl font-normal leading-tight text-[#211B1D] sm:text-4xl">{copy.heading}</h1>
            <p className="text-sm leading-relaxed text-[#4E3D41]">{copy.subtitle}</p>
          </div>

          {referralBanner && <Alert tone="ok">{referralBanner}</Alert>}
          {error && <Alert tone="danger">{error}</Alert>}
          {notice && <Alert tone="info">{notice}</Alert>}

          {variant === 'invitation' && (
            <div className="space-y-3">
              {inviteError && <Alert tone="danger">{inviteError}</Alert>}
              {invitePreview && (
                <div className="space-y-2 rounded-[8px] border border-[#DFD2C5] bg-white p-5 text-xs shadow-[0_18px_45px_-38px_rgba(37,22,31,0.5)]">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E623B]">Workspace invitation</p>
                  <p className="text-lg font-semibold text-[#211B1D]">{invitePreview.organizationName}</p>
                  <p className="text-[#4E3D41]">
                    Invited by <strong>{invitePreview.invitedByName}</strong> · Role:{' '}
                    <span className="capitalize">{invitePreview.roleKey.replace(/_/g, ' ')}</span>
                  </p>
                  <p className="text-[#614E53]">
                    Status: <strong className="capitalize">{invitePreview.status}</strong> · Expires{' '}
                    {new Date(invitePreview.expiresAt).toLocaleDateString()}
                  </p>
                  {me && !me.actor.isSandbox && invitePreview.status === 'pending' && (
                    <div className="pt-2">
                      <Button variant="primary" className="w-full" disabled={acceptingInvite} onClick={handleAcceptInvitation}>
                        Accept &amp; join {invitePreview.organizationName}
                      </Button>
                    </div>
                  )}
                  {me?.actor.isSandbox && (
                    <Alert tone="warn">Sign out of the demonstration sandbox before accepting a live workspace invitation.</Alert>
                  )}
                </div>
              )}
              {!inviteToken && (
                <Alert tone="warn">No invitation token was found in the URL. Open the full invitation link shared by your workspace administrator.</Alert>
              )}
              {!me && inviteToken && (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <Link to={`/auth/sign-in?${new URLSearchParams({ next: invitationNext }).toString()}`}>
                    <Button variant="primary" className="w-full">Sign in to accept</Button>
                  </Link>
                  <Link to={`/auth/sign-up?${new URLSearchParams({ next: invitationNext }).toString()}`}>
                    <Button variant="secondary" className="w-full">Create account</Button>
                  </Link>
                </div>
              )}
            </div>
          )}

          {(variant === 'sign-in' || variant === 'sign-up') && (
            <div className="space-y-4">
              {variant === 'sign-up' && signupStage === 'verify' ? (
                <div className="space-y-4 rounded-[10px] border border-[#DFD2C5] bg-white p-5 shadow-[0_22px_55px_-42px_rgba(37,22,31,0.55)] sm:p-6">
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E623B]">Email verification</p>
                    <h2 className="font-display text-2xl font-normal text-[#211B1D]">Enter your 6-digit code.</h2>
                    <p className="text-xs leading-relaxed text-[#4E3D41]">
                      We sent a verification code to <strong>{email}</strong>. It expires in 10 minutes. A one-hour fallback link is in the same email.
                    </p>
                    {paidNext && (
                      <p className="text-[11px] leading-relaxed text-[#614E53]">
                        Selected plan: <strong>{selectedPlanLabel}</strong> · {selectedCycle === 'annual' ? 'annual billing' : 'monthly billing'} · {selectedCurrency}. After verification you continue to secure checkout to confirm the final price.
                      </p>
                    )}
                  </div>
                  {otpNeedsSignIn ? (
                    <div className="space-y-3">
                      <Alert tone="ok">Your email is verified. Sign in to continue{paidNext ? ' to secure checkout' : ' to your workspace'}.</Alert>
                      <Link to={signInHrefWithNext(paidNext || explicitNext)} className="block">
                        <Button variant="primary" size="lg" className="w-full">
                          <span>Continue to sign in</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </Link>
                      <p className="text-[11px] leading-relaxed text-[#614E53]">
                        Use the email and password you just created. Your plan selection is preserved through sign-in.
                      </p>
                    </div>
                  ) : otpVerified ? (
                    <div className="space-y-2 py-2 text-center">
                      <MailCheck className="mx-auto h-6 w-6 text-[#265C44]" />
                      <p className="text-sm leading-relaxed text-[#433438]">Your email is verified. Signing you in…</p>
                    </div>
                  ) : (
                    <>
                      {otpError && <Alert tone="danger">{otpError}</Alert>}
                      <form onSubmit={handleVerifyCode} className="space-y-3.5">
                        <Field label="6-digit verification code" required>
                          <Input
                            required
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            autoFocus
                            value={otpCode}
                            onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="000000"
                            className="text-center font-mono text-lg tracking-[0.35em]"
                          />
                        </Field>
                        <Button
                          type="submit"
                          variant="primary"
                          size="lg"
                          className="w-full"
                          disabled={otpBusy || authenticating}
                          aria-busy={otpBusy || authenticating}
                        >
                          <span>
                            {otpBusy
                              ? 'Verifying your email…'
                              : paidNext
                                ? 'Verify email & continue to payment'
                                : 'Verify email & continue'}
                          </span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </form>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <button
                          type="button"
                          onClick={handleResendCode}
                          disabled={otpBusy || resendCooldown > 0}
                          className="font-medium text-[#4B303B] underline disabled:opacity-50 cursor-pointer"
                        >
                          {resendCooldown > 0 ? `Resend code in ${resendCooldown}s` : 'Resend code & link'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSignupStage('form');
                            setOtpCode('');
                            setOtpError(null);
                            setOtpVerified(false);
                            setOtpNeedsSignIn(false);
                            setNotice(null);
                            setResendCooldown(0);
                            clearError();
                          }}
                          disabled={otpBusy}
                          className="text-[#614E53] underline disabled:opacity-50 cursor-pointer"
                        >
                          Use a different email
                        </button>
                      </div>
                      <p className="text-[11px] leading-relaxed text-[#614E53]">
                        Didn&apos;t get a code? If this address already has a verified account, we sent a sign-in reminder and no code.{' '}
                        <Link to={signInHrefWithNext(paidNext || explicitNext)} className="font-medium text-[#4B303B] underline">
                          Sign in instead
                        </Link>
                        .
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <>
              <form onSubmit={handleEmailSubmit} className="space-y-3.5 rounded-[10px] border border-[#DFD2C5] bg-white p-5 shadow-[0_22px_55px_-42px_rgba(37,22,31,0.55)] sm:p-6">
                {variant === 'sign-up' && !invitationFlow && (
                  <div className="space-y-2.5 rounded-[8px] border border-[#E5D9CD] bg-[#FBF8F4] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[#433438]">Choose your plan</p>
                      <div
                        className="inline-flex rounded-[4px] border border-[#DFD2C5] bg-[#F5EFE8] p-0.5 text-[10px]"
                        role="group"
                        aria-label="Billing cycle"
                      >
                        <button
                          type="button"
                          aria-pressed={selectedCycle === 'monthly'}
                          onClick={() => setSelectedCycle('monthly')}
                          className={`rounded-[3px] px-2 py-1 font-medium transition-colors cursor-pointer ${
                            selectedCycle === 'monthly' ? 'bg-white text-[#211B1D] shadow-xs' : 'text-[#614E53]'
                          }`}
                        >
                          Monthly
                        </button>
                        <button
                          type="button"
                          aria-pressed={selectedCycle === 'annual'}
                          onClick={() => setSelectedCycle('annual')}
                          className={`rounded-[3px] px-2 py-1 font-medium transition-colors cursor-pointer ${
                            selectedCycle === 'annual' ? 'bg-white text-[#211B1D] shadow-xs' : 'text-[#614E53]'
                          }`}
                        >
                          Annual{annualDiscount > 0 ? ` · save ${annualDiscount}%` : ''}
                        </button>
                      </div>
                    </div>
                    {catalogLoading && signupPlans.length === 0 && (
                      <p className="text-[11px] text-[#614E53]">Loading live plan pricing…</p>
                    )}
                    {catalogError && (
                      <div className="space-y-1 text-[11px] leading-relaxed text-[#614E53]" role="alert">
                        <p>
                          Live plan pricing is temporarily unavailable.{' '}
                          {selectedPlan === 'free' ? 'You can still create a Free account.' : 'Retry to confirm your plan price before continuing.'}
                        </p>
                        <button
                          type="button"
                          onClick={() => setCatalogReload((n) => n + 1)}
                          className="font-medium text-[#4B303B] underline cursor-pointer"
                        >
                          Retry pricing
                        </button>
                      </div>
                    )}
                    {signupPlans.length > 0 && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Plan">
                        {signupPlans.map((plan) => {
                          const selected = selectedPlan === plan.key;
                          const isFree = plan.monthlyUsd === 0;
                          const monthlyUsd = plan.monthlyUsd ?? 0;
                          const discountPercent = Math.max(0, Math.min(100, Number(plan.annualDiscountPercent ?? 0)));
                          const annualUsd = Math.round(monthlyUsd * (1 - discountPercent / 100));
                          const effectiveUsd = isFree ? 0 : selectedCycle === 'annual' ? annualUsd : monthlyUsd;
                          const bullets = planEntitlementBullets(plan);
                          return (
                            <button
                              key={plan.key}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              onClick={() => setSelectedPlan(plan.key as SignupSelfServePlanKey)}
                              className={`rounded-[8px] border p-2.5 text-left transition-colors cursor-pointer ${
                                selected
                                  ? 'border-[#4B303B] bg-white ring-1 ring-[#4B303B]/20'
                                  : 'border-[#DFD2C5] bg-white hover:border-[#C5B3A2]'
                              }`}
                            >
                              <span className="flex items-center justify-between gap-1">
                                <span className="flex items-center gap-1.5 text-xs font-semibold text-[#211B1D]">
                                  <span
                                    className={`flex h-3.5 w-3.5 items-center justify-center rounded-full border ${
                                      selected ? 'border-[#4B303B] bg-[#4B303B]' : 'border-[#C5B3A2]'
                                    }`}
                                  >
                                    {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                                  </span>
                                  {plan.name}
                                </span>
                                {typeof plan.includedSeats === 'number' && (
                                  <span className="text-[9px] font-medium uppercase tracking-[0.06em] text-[#8E623B]">
                                    {plan.includedSeats} {plan.includedSeats === 1 ? 'seat' : 'seats'}
                                  </span>
                                )}
                              </span>
                              <span className="mt-1.5 flex items-baseline gap-1 font-mono text-base font-semibold tabular-nums text-[#211B1D]">
                                {isFree ? 'Free' : formatPlanPrice(effectiveUsd, activeCurrency)}
                                {!isFree && <span className="font-sans text-[10px] font-normal text-[#614E53]">/ mo</span>}
                              </span>
                              <span className="block text-[10px] leading-snug text-[#614E53]">
                                {isFree
                                  ? 'No card required'
                                  : selectedCycle === 'annual'
                                    ? `Billed annually · ${discountPercent}% off`
                                    : 'Billed monthly'}
                              </span>
                              {!isFree && (
                                <span className="mt-0.5 block text-[9px] leading-snug text-[#8E623B]">
                                  Monthly {formatPlanPrice(monthlyUsd, activeCurrency)} · Annual {formatPlanPrice(annualUsd, activeCurrency)}/mo
                                </span>
                              )}
                              <ul className="mt-1.5 space-y-0.5 text-[10px] leading-snug text-[#4E3D41]">
                                {bullets.map((bullet) => (
                                  <li key={bullet} className="flex items-start gap-1">
                                    <Check className="mt-0.5 h-2.5 w-2.5 shrink-0 text-[#8E623B]" />
                                    <span>{bullet}</span>
                                  </li>
                                ))}
                              </ul>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] leading-relaxed text-[#614E53]">
                      <span>
                        {selectedPlan === 'free'
                          ? 'Free: no card required. Every new workspace starts with the 2-day Pro trial.'
                          : 'Paid: verify your email, then continue to secure payment. The final price is confirmed at checkout.'}
                      </span>
                      {signupCurrencies.length > 1 && (
                        <label className="inline-flex items-center gap-1.5">
                          Currency
                          <select
                            aria-label="Display currency"
                            value={selectedCurrency}
                            onChange={(e) => setSelectedCurrency(e.target.value as CurrencyCode)}
                            className="h-7 rounded-[4px] border border-[#C5B3A2] bg-white px-1.5 text-[10px] text-[#211B1D]"
                          >
                            {signupCurrencies.map((currency) => (
                              <option key={currency.code} value={currency.code}>
                                {currency.code}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                    <p className="text-[10px] leading-relaxed text-[#614E53]">
                      Enterprise SSO, SCIM and custom terms?{' '}
                      <Link to="/request-demo" className="font-medium text-[#4B303B] underline">
                        Request a demo
                      </Link>
                      .
                    </p>
                  </div>
                )}
                {variant === 'sign-up' && !invitationFlow && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-[#433438]">How will you enter the room?</p>
                    <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Workspace role">
                      {SIGNUP_ROLES.map((role) => {
                        const selected = signupRole === role.key;
                        return (
                          <button
                            key={role.key}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => setSignupRole(role.key)}
                            className={`rounded-[8px] border p-3 text-left transition-colors cursor-pointer ${
                              selected
                                ? 'border-[#4B303B] bg-[#F7F1EA] ring-1 ring-[#4B303B]/20'
                                : 'border-[#DFD2C5] bg-white hover:border-[#C5B3A2]'
                            }`}
                          >
                            <span className="flex items-center gap-2 text-xs font-semibold text-[#211B1D]">
                              <span className={`flex h-4 w-4 items-center justify-center rounded-full border ${selected ? 'border-[#4B303B] bg-[#4B303B]' : 'border-[#C5B3A2]'}`}>
                                {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                              </span>
                              {role.label}
                            </span>
                            <span className="mt-1.5 block text-[11px] font-medium leading-relaxed text-[#4B303B]">
                              {role.tagline}
                            </span>
                            <span className="mt-1 block text-[11px] leading-relaxed text-[#614E53]">
                              {role.description}
                            </span>
                            <span className="mt-1.5 block text-[10px] leading-relaxed text-[#8E623B]">
                              {role.planNote}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-[11px] leading-relaxed text-[#614E53]">
                      {isInvitationPath(explicitNext)
                        ? 'You are accepting a workspace invitation: your role in that workspace is set by the invitation.'
                        : 'Joining an existing team? Use your invitation link — your role is set by the workspace invitation.'}
                    </p>
                    <p className="text-[11px] leading-relaxed text-[#614E53]">
                      Invited guests open their invitation link instead of signing up. AI agents do not create human accounts; they connect through organization API keys or the A2A gateway.
                    </p>
                  </div>
                )}
                {variant === 'sign-up' && (
                  <Field label="Full name" required>
                    <Input
                      required
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Adaeze Okonkwo"
                    />
                  </Field>
                )}
                <Field label="Work email" required>
                  <Input
                    required
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@organization.com"
                  />
                </Field>
                <Field label="Password" required>
                  <div className="relative">
                    <Input
                      required
                      type={showPw ? 'text' : 'password'}
                      autoComplete={variant === 'sign-up' ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={variant === 'sign-up' ? 'Minimum 8 characters' : 'Enter password'}
                      className="pr-11"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw((v) => !v)}
                      aria-label={showPw ? 'Hide password' : 'Show password'}
                      className="absolute right-1.5 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-[4px] text-[#614E53] hover:bg-[#F3ECE4] hover:text-[#211B1D] cursor-pointer"
                    >
                      {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </Field>

                {mfaPending && variant === 'sign-in' && (
                  <Field label="Authenticator code" required>
                    <Input
                      required
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      placeholder="000000"
                    />
                  </Field>
                )}

                {variant === 'sign-up' && password.length > 0 && (
                  <div className="space-y-1.5 rounded-[6px] border border-[#DFD2C5] bg-[#F7F1EA] p-3 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[#614E53]">Password strength</span>
                      <span className="font-medium text-[#211B1D]">{strength.label}</span>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {[1, 2, 3, 4].map((bar) => (
                        <div key={bar} className={`h-1 rounded-full ${strength.score >= bar ? strengthColors[strength.score] : 'bg-[#E5D9CD]'}`} />
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[#614E53]">
                      {[
                        ['8+ chars', strength.checks.length],
                        ['Uppercase', strength.checks.upper],
                        ['Number', strength.checks.number],
                        ['Symbol', strength.checks.symbol],
                      ].map(([lbl, ok]) => (
                        <span key={lbl as string} className={`inline-flex items-center gap-1 ${ok ? 'text-[#265C44]' : ''}`}>
                          <Check className="h-3 w-3" /> {lbl as string}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {variant === 'sign-up' && (
                  <label className="flex cursor-pointer items-start gap-2 text-xs text-[#4E3D41]">
                    <input
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                      className="mt-0.5 accent-[#4B303B]"
                    />
                    <span>
                      I agree to the <Link to="/terms" className="underline">Terms of Service</Link> and{' '}
                      <Link to="/privacy" className="underline">Privacy Notice</Link>.
                    </span>
                  </label>
                )}

                {variant === 'sign-in' && (
                  <div className="flex items-center justify-end gap-2 text-xs">
                    <Link to="/auth/recover" className="shrink-0 font-medium text-[#4B303B] hover:underline">
                      Forgot password?
                    </Link>
                  </div>
                )}

                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  className="w-full"
                  disabled={pendingAction !== null || authenticating}
                  aria-busy={pendingAction !== null || authenticating}
                >
                  <span>{variant === 'sign-up' ? signupCtaLabel : 'Sign in to workspace'}</span>
                  <ArrowRight className="h-4 w-4" />
                </Button>
                {variant === 'sign-up' && (
                  <p className="text-[10px] leading-relaxed text-[#614E53]">
                    {invitationFlow
                      ? 'Your invitation sets your role in the workspace. Verify your email with the 6-digit code, then sign in to accept.'
                      : selectedPlan === 'free'
                        ? 'No card required. New workspaces include the 2-day Pro trial; Free accounts continue to onboarding after email verification.'
                        : 'No payment is taken now. After email verification you continue to secure checkout to confirm the final price.'}
                  </p>
                )}
              </form>

              {variant === 'sign-in' && sandboxDemo && (
                <>
                  <div className="relative py-0.5 text-center">
                    <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-[#DFD2C5]" />
                    <span className="relative bg-salon-ivory px-3 text-[11px] uppercase tracking-[0.12em] text-[#614E53]">
                      Or explore first
                    </span>
                  </div>
                  <Button
                    variant="secondary"
                    size="lg"
                    className="w-full"
                    disabled={pendingAction !== null || authenticating}
                    onClick={handleSandbox}
                  >
                    Explore Live Sandbox
                  </Button>
                  <p className="text-center text-[11px] leading-relaxed text-[#614E53]">
                    Synthetic demonstration workspace · isolated from live tenants · no sign-up required.
                  </p>
                </>
              )}
                </>
              )}
            </div>
          )}

          {variant === 'recover' && (
            <form onSubmit={handleForgotSubmit} className="space-y-4 rounded-[10px] border border-[#DFD2C5] bg-white p-5 shadow-[0_22px_55px_-42px_rgba(37,22,31,0.55)] sm:p-6">
              <Field label="Account email" required>
                <Input
                  required
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@organization.com"
                />
              </Field>
              <Button type="submit" variant="primary" className="w-full" disabled={pendingAction !== null || cooldown > 0}>
                {cooldown > 0 ? `Resend available in ${cooldown}s` : 'Send password reset email'}
              </Button>
              <Link to="/auth/sign-in" className="block text-center text-xs font-medium text-[#4B303B] underline">
                Return to sign in
              </Link>
            </form>
          )}

          {variant === 'reset' && (
            <>
              {!resetToken && (
                <Alert tone="warn" title="Reset link missing">
                  Open the full reset link from your email, or{' '}
                  <Link to="/auth/recover" className="font-medium underline">request a new one</Link>.
                </Alert>
              )}
              {resetToken && resetDone && (
                <div className="space-y-4 rounded-[10px] border border-[#DFD2C5] bg-white p-6 text-center">
                  <MailCheck className="mx-auto h-6 w-6 text-[#265C44]" />
                  <p className="text-sm text-[#433438]">Your password has been updated. You can now sign in with your new password.</p>
                  <Link to="/auth/sign-in">
                    <Button variant="primary" className="w-full">Continue to sign in</Button>
                  </Link>
                </div>
              )}
              {resetToken && !resetDone && (
                <form onSubmit={handleResetSubmit} className="space-y-4 rounded-[10px] border border-[#DFD2C5] bg-white p-5 shadow-[0_22px_55px_-42px_rgba(37,22,31,0.55)] sm:p-6">
                  <Field label="New password" required hint="At least 8 characters with mixed letters, numbers and a symbol.">
                    <div className="relative">
                      <Input
                        required
                        type={showPw ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Minimum 8 characters"
                        className="pr-11"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPw((v) => !v)}
                        aria-label={showPw ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-[4px] text-[#614E53] hover:bg-[#F3ECE4] hover:text-[#211B1D] cursor-pointer"
                      >
                        {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </Field>
                  {password.length > 0 && (
                    <div className="space-y-1.5 rounded-[6px] border border-[#DFD2C5] bg-[#F7F1EA] p-3 text-[11px]">
                      <div className="flex items-center justify-between">
                        <span className="text-[#614E53]">Password strength</span>
                        <span className="font-medium text-[#211B1D]">{strength.label}</span>
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        {[1, 2, 3, 4].map((bar) => (
                          <div key={bar} className={`h-1 rounded-full ${strength.score >= bar ? strengthColors[strength.score] : 'bg-[#E5D9CD]'}`} />
                        ))}
                      </div>
                    </div>
                  )}
                  <Button type="submit" variant="primary" className="w-full" disabled={pendingAction !== null || authenticating}>
                    Update password
                  </Button>
                  <Link to="/auth/sign-in" className="block text-center text-xs font-medium text-[#4B303B] underline">
                    Return to sign in
                  </Link>
                </form>
              )}
            </>
          )}

          {variant === 'verify' && (
            <div className="space-y-4 rounded-[10px] border border-[#DFD2C5] bg-white p-6 text-center">
              <MailCheck className="mx-auto h-6 w-6 text-[#265C44]" />
              {verifyState === 'checking' ? (
                <p className="text-sm leading-relaxed text-[#433438]">Verifying your email address…</p>
              ) : verifyState === 'done' ? (
                <>
                  <p className="text-sm leading-relaxed text-[#433438]">
                    {verifyPromoted
                      ? 'Your email is verified and your platform administrator access is active. Sign in to continue.'
                      : 'Your email is verified. Sign in to continue.'}
                  </p>
                  {isCheckoutNext(verifyNext) && (
                    <p className="text-xs leading-relaxed text-[#614E53]">
                      Your selected plan is preserved. Sign in to continue to secure checkout and confirm the final price.
                    </p>
                  )}
                  <Link to={verifyDoneHref}>
                    <Button variant="primary" className="w-full">Continue to sign in</Button>
                  </Link>
                </>
              ) : verifyState === 'error' ? (
                <>
                  <p className="text-sm leading-relaxed text-[#433438]">{verifyError || 'This verification link is invalid or has expired.'}</p>
                  <Link to="/auth/sign-in">
                    <Button variant="secondary" className="w-full">Return to sign in</Button>
                  </Link>
                  <Link to="/auth/sign-up" className="block text-xs font-medium text-[#4B303B] underline">
                    Request a new verification email
                  </Link>
                </>
              ) : (
                <>
                  {!verifyToken ? (
                    <Alert tone="warn">
                      This verification link is incomplete. Open the full link from your email, or request a new verification email.
                    </Alert>
                  ) : (
                    <p className="text-sm leading-relaxed text-[#433438]">
                      Confirm your email address to activate your account. We only verify when you choose to — opening this page does not use up the link.
                    </p>
                  )}
                  {verifyToken && (
                    <Button type="button" variant="primary" className="w-full" onClick={handleVerifyLink}>
                      Verify email address
                    </Button>
                  )}
                  {me ? (
                    <button
                      type="button"
                      className="text-xs font-medium text-[#4B303B] underline disabled:opacity-50"
                      disabled={verifyBusy}
                      onClick={handleResendVerify}
                    >
                      Resend verification email
                    </button>
                  ) : (
                    <Link to="/auth/sign-up" className="block text-xs font-medium text-[#4B303B] underline">
                      Request a new verification email
                    </Link>
                  )}
                  <Link to="/auth/sign-in">
                    <Button variant="secondary" className="w-full">Return to sign in</Button>
                  </Link>
                </>
              )}
            </div>
          )}

          <div className="flex items-start gap-2.5 border-t border-[#DFD2C5] pt-4 text-xs text-[#614E53]">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#8E623B]" />
            <span>
              Passwords are salted and hashed server-side. Sessions are signed and role gates are enforced on every request. Review our{' '}
              <Link to="/privacy" className="underline hover:text-[#211B1D]">Privacy Notice</Link> and{' '}
              <Link to="/terms" className="underline hover:text-[#211B1D]">Terms</Link>.
            </span>
          </div>
        </div>

        <div className="space-y-1 text-center text-xs text-[#614E53]">
          {variant === 'sign-in' ? (
            <p>
              New to Tessera?{' '}
              <Link to={authLinkWithNext('/auth/sign-up')} className="font-medium text-[#4B303B] underline">Create an account</Link>
            </p>
          ) : variant === 'sign-up' ? (
            <p>
              Already have access?{' '}
              <Link to={authLinkWithNext('/auth/sign-in')} className="font-medium text-[#4B303B] underline">Sign in</Link>
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Legacy route kept for old links; first-party auth has no separate MFA page. */
export function MfaChallengePage() {
  return <Navigate to="/auth/sign-in" replace />;
}

/** Legacy route kept for old links; first-party auth has no SSO callback page. */
export function SsoCompletePage() {
  return <Navigate to="/auth/sign-in" replace />;
}
