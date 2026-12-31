import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, MailCheck, ShieldCheck } from 'lucide-react';
import { TesseraMark } from '../../components/brand/TesseraMark';
import { demoSandboxEnabled } from '../../lib/sandboxFlag';
import { ASSETS, EditorialImage } from '../../lib/assets.tsx';
import { Alert, Button, Field, Input } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { apiJson } from '../../lib/firebase';
import { dashboardPathForRole } from '../../lib/dashboard';
import { evaluatePasswordStrength } from '../../domain/billingAndTools';

type AuthVariant = 'sign-in' | 'sign-up' | 'verify' | 'recover' | 'reset' | 'invitation';

interface InvitationPreview {
  organizationName: string;
  roleKey: string;
  invitedByName: string;
  status: string;
  expiresAt: string;
  isDemo: boolean;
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
    subtitle: 'Create your account, verify your email, then sign in to your private workspace. The 2-day trial starts when your workspace is provisioned.',
  },
  verify: {
    eyebrow: 'Email Verified',
    heading: 'Your email is ready.',
    subtitle: 'Email verification is required before sign-in. Confirm your address, then sign in to continue to your dashboard.',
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
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  return raw;
}

export function AuthPage({ variant }: { variant: AuthVariant }) {
  const {
    me,
    signInEmail,
    signUpEmail,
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
  const nextPath = explicitNext || '/app/home';
  const inviteToken = params.get('token') || '';
  const resetToken = params.get('token') || '';
  const refCode = params.get('ref') || '';
  const copy = COPY[variant];
  const verifyToken = params.get('token') || '';
  const [verifyState, setVerifyState] = useState<'idle' | 'checking' | 'done' | 'error'>('idle');
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifyPromoted, setVerifyPromoted] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [mfaCode, setMfaCode] = useState('');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [accountType, setAccountType] = useState<'organization' | 'individual'>(
    explicitNext?.startsWith('/auth/invitation') ? 'individual' : 'organization',
  );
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

  const strength = evaluatePasswordStrength(password);
  const strengthColors = ['bg-line', 'bg-tone-danger', 'bg-tone-warn', 'bg-warm', 'bg-tone-ok'];

  useEffect(() => {
    clearError();
    setNotice(null);
    setPassword('');
    setResetDone(false);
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

  const landingFor = (loaded: { actor: { role: string; platformRole?: string | null; isSandbox?: boolean } }) =>
    explicitNext || (loaded.actor.isSandbox ? '/app/home' : dashboardPathForRole(loaded.actor.role, loaded.actor.platformRole));

  useEffect(() => {
    if (me && (variant === 'sign-in' || variant === 'sign-up')) {
      if (me.user && !me.user.onboardingCompleted && !me.actor.isSandbox) {
        navigate('/auth/complete-profile', { replace: true });
      } else {
        navigate(explicitNext || dashboardPathForRole(me.actor.role, me.actor.platformRole), { replace: true });
      }
    }
  }, [me, variant, navigate, explicitNext]);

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
        const loaded = await signUpEmail(fullName, email, password, refCode || undefined, accountType);
        if (loaded === 'verification_sent') {
          setNotice('Check your inbox to verify your email, then sign in to continue.');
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

  useEffect(() => {
    if (variant !== 'verify' || !verifyToken || verifyState !== 'idle') return;
    const controller = new AbortController();
    setVerifyState('checking');
    apiJson<{ ok: boolean; promoted?: boolean }>('/api/public/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token: verifyToken }),
      signal: controller.signal,
    })
      .then((d) => {
        if (controller.signal.aborted) return;
        setVerifyPromoted(Boolean(d.promoted));
        setVerifyState('done');
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setVerifyError(e instanceof Error ? e.message : 'Unable to verify your email.');
        setVerifyState('error');
      });
    return () => controller.abort();
  }, [variant, verifyToken, verifyState]);

  const handleAcceptInvitation = async () => {
    if (!inviteToken) return;
    setAcceptingInvite(true);
    setInviteError(null);
    try {
      await apiJson(`/api/v1/invitations/${encodeURIComponent(inviteToken)}/accept`, { method: 'POST' });
      const updated = await refreshMe();
      const next = explicitNext && !explicitNext.startsWith('/auth/') ? explicitNext : dashboardPathForRole(updated?.actor.role, updated?.actor.platformRole);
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
      if (loaded) navigate(explicitNext || '/app/home');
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
              <form onSubmit={handleEmailSubmit} className="space-y-3.5 rounded-[10px] border border-[#DFD2C5] bg-white p-5 shadow-[0_22px_55px_-42px_rgba(37,22,31,0.55)] sm:p-6">
                {variant === 'sign-up' && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-[#433438]">How will you use Tessera?</p>
                    <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Account type">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={accountType === 'organization'}
                        onClick={() => setAccountType('organization')}
                        className={`rounded-[8px] border p-3 text-left transition-colors cursor-pointer ${
                          accountType === 'organization'
                            ? 'border-[#4B303B] bg-[#F7F1EA] ring-1 ring-[#4B303B]/20'
                            : 'border-[#DFD2C5] bg-white hover:border-[#C5B3A2]'
                        }`}
                      >
                        <span className="flex items-center gap-2 text-xs font-semibold text-[#211B1D]">
                          <span className={`flex h-4 w-4 items-center justify-center rounded-full border ${accountType === 'organization' ? 'border-[#4B303B] bg-[#4B303B]' : 'border-[#C5B3A2]'}`}>
                            {accountType === 'organization' && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                          </span>
                          Organization workspace
                        </span>
                        <span className="mt-1.5 block text-[11px] leading-relaxed text-[#614E53]">
                          Create a workspace for your team as <strong>Organization Admin</strong>. Lands in Org Overview.
                        </span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={accountType === 'individual'}
                        onClick={() => setAccountType('individual')}
                        className={`rounded-[8px] border p-3 text-left transition-colors cursor-pointer ${
                          accountType === 'individual'
                            ? 'border-[#4B303B] bg-[#F7F1EA] ring-1 ring-[#4B303B]/20'
                            : 'border-[#DFD2C5] bg-white hover:border-[#C5B3A2]'
                        }`}
                      >
                        <span className="flex items-center gap-2 text-xs font-semibold text-[#211B1D]">
                          <span className={`flex h-4 w-4 items-center justify-center rounded-full border ${accountType === 'individual' ? 'border-[#4B303B] bg-[#4B303B]' : 'border-[#C5B3A2]'}`}>
                            {accountType === 'individual' && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                          </span>
                          Individual member
                        </span>
                        <span className="mt-1.5 block text-[11px] leading-relaxed text-[#614E53]">
                          Get a private personal workspace as <strong>Member</strong>. Lands in Command Center.
                        </span>
                      </button>
                    </div>
                    <p className="text-[11px] leading-relaxed text-[#614E53]">
                      {explicitNext?.startsWith('/auth/invitation')
                        ? 'You are accepting a workspace invitation: your role in that workspace is set by the invitation.'
                        : 'Joining an existing team? Use your invitation link — your role is set by the workspace invitation.'}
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
                  <span>{variant === 'sign-up' ? 'Start free trial - 2 days' : 'Sign in to workspace'}</span>
                  <ArrowRight className="h-4 w-4" />
                </Button>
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
                  <Link to="/auth/sign-in">
                    <Button variant="primary" className="w-full">Continue to sign in</Button>
                  </Link>
                </>
              ) : verifyState === 'error' ? (
                <>
                  <p className="text-sm leading-relaxed text-[#433438]">{verifyError || 'This verification link is invalid or has expired.'}</p>
                  <Link to="/auth/sign-in">
                    <Button variant="secondary" className="w-full">Return to sign in</Button>
                  </Link>
                </>
              ) : (
                <>
                  <p className="text-sm leading-relaxed text-[#433438]">
                    Check your inbox for the verification link we sent when you created your account.
                  </p>
                  {me ? (
                    <button
                      type="button"
                      className="text-xs font-medium text-[#4B303B] underline disabled:opacity-50"
                      disabled={verifyBusy}
                      onClick={handleResendVerify}
                    >
                      Resend verification email
                    </button>
                  ) : null}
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
              <Link to={authLinkWithNext('/auth/sign-up')} className="font-medium text-[#4B303B] underline">Start free trial - 2 days</Link>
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
