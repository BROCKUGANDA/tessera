import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, MailCheck, ShieldCheck } from 'lucide-react';
import { TesseraMark } from '../../components/brand/TesseraMark';
import { ASSETS, EditorialImage } from '../../lib/assets.tsx';
import { Alert, Button, Field, Input } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { apiJson, auth } from '../../lib/firebase';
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

const COPY: Record<AuthVariant, { heading: string; subtitle: string }> = {
  'sign-in': {
    heading: 'Enter your private workspace.',
    subtitle: 'Sign in securely with Auth0, or explore the isolated demonstration sandbox.',
  },
  'sign-up': {
    heading: 'Create your Tessera account.',
    subtitle: 'Create an Auth0 account to provision a private Tessera workspace.',
  },
  verify: {
    heading: 'Verify your email address',
    subtitle: 'Confirm your inbox to complete account verification. Google-authenticated accounts verify automatically.',
  },
  recover: {
    heading: 'Reset your password',
    subtitle: 'Enter the email address associated with your account and we will send a secure password reset link.',
  },
  reset: {
    heading: 'Password reset link',
    subtitle: 'Open the secure reset link dispatched to your email inbox, or request a fresh link below.',
  },
  invitation: {
    heading: 'You have been invited to Tessera.',
    subtitle: 'Review the workspace invitation details below and sign in to accept membership.',
  },
};

export function AuthPage({ variant }: { variant: AuthVariant }) {
  if (variant === 'invitation') return <LegacyAuthPage variant={variant} />;
  return <Auth0EntryPage variant={variant} />;
}

function Auth0EntryPage({ variant }: { variant: Exclude<AuthVariant, 'invitation'> }) {
  const { startSandbox, authenticating, error } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const rawNext = params.get('next') || '/app/home';
  const nextPath = rawNext.startsWith('/') && !rawNext.startsWith('//') && !rawNext.includes('\\') ? rawNext : '/app/home';
  const loginParams = new URLSearchParams({ returnTo: nextPath });
  if (variant === 'sign-up') loginParams.set('screen_hint', 'signup');
  const loginUrl = `/auth/login?${loginParams.toString()}`;

  const handleSandbox = async () => {
    const loaded = await startSandbox('org_admin');
    if (loaded) navigate(nextPath);
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-salon-ivory p-6">
      <div className="w-full max-w-md space-y-5 rounded-[6px] border border-[#DFD2C5] bg-white p-6 text-center sm:p-8">
        <TesseraMark tone="dark" size="md" className="justify-center" />
        <div className="space-y-2">
          <h1 className="font-display text-3xl font-normal leading-tight text-[#211B1D]">{COPY[variant].heading}</h1>
          <p className="text-sm leading-relaxed text-[#4E3D41]">{COPY[variant].subtitle}</p>
        </div>
        {error && <Alert tone="danger">{error}</Alert>}
        <a
          href={loginUrl}
          className="inline-flex w-full items-center justify-center gap-2 rounded-[4px] bg-[#4B303B] px-4 py-3 text-sm font-medium text-white hover:bg-[#38242D]"
        >
          Continue with Auth0
          <ArrowRight className="h-4 w-4" />
        </a>
        {variant === 'sign-in' && (
          <Button variant="secondary" className="w-full" loading={authenticating} onClick={handleSandbox}>
            Explore Sandbox
          </Button>
        )}
        {variant === 'sign-in' ? (
          <a
            href={`/auth/login?${new URLSearchParams({ returnTo: nextPath, screen_hint: 'signup' }).toString()}`}
            className="block text-sm text-[#4B303B] underline"
          >
            Create a Tessera account
          </a>
        ) : variant === 'sign-up' ? (
          <Link to={`/auth/sign-in${params.get('next') ? `?next=${encodeURIComponent(nextPath)}` : ''}`} className="block text-sm text-[#4B303B] underline">
            Already have an account? Sign in
          </Link>
        ) : (
          <p className="text-xs leading-relaxed text-[#614E53]">
            Auth0 manages password recovery and email verification. Continue to the hosted sign-in page and choose the relevant option there.
          </p>
        )}
        <Link to="/" className="block text-xs text-[#614E53] underline">
          Back to Tessera
        </Link>
      </div>
    </div>
  );
}

function LegacyAuthPage({ variant }: { variant: AuthVariant }) {
  const {
    me,
    signInGoogle,
    signInEmail,
    signUpEmail,
    sendResetEmail,
    resendVerification,
    startSandbox,
    refreshMe,
    mfaChallenge,
    verifyMfaCode,
    cancelMfa,
    authenticating,
    error,
    clearError,
  } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const rawNext = params.get('next') || '/app/home';
  const nextPath = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/app/home';
  const inviteToken = params.get('token') || '';
  const invitationReturnTo = `${window.location.pathname}${window.location.search}`;
  const invitationLoginUrl = `/auth/login?${new URLSearchParams({ returnTo: invitationReturnTo }).toString()}`;
  const refCode = params.get('ref') || '';
  const copy = COPY[variant];
  const [ssoOpen, setSsoOpen] = useState(false);
  const [ssoOrg, setSsoOrg] = useState('');
  const [ssoError, setSsoError] = useState<string | null>(null);
  const [ssoLoading, setSsoLoading] = useState(false);
  const ssoFailure = params.get('sso');

  const handleSso = async () => {
    setSsoLoading(true);
    setSsoError(null);
    try {
      const query = new URLSearchParams();
      const value = ssoOrg.trim();
      if (value.startsWith('connection_')) query.set('connection', value);
      else if (value.startsWith('org_')) query.set('organization', value);
      else if (value) query.set('organization', value);
      else query.set('provider', 'GoogleOAuth');
      // Carry the return path as the OAuth state so the callback restores it
      // (server allowlists the value before echoing it into the redirect).
      query.set('state', nextPath);
      const data = await apiJson<{ url: string }>(`/api/v1/auth/workos/authorize?${query.toString()}`);
      window.location.assign(data.url);
    } catch (err) {
      setSsoError(err instanceof Error ? err.message : 'Enterprise SSO could not be started.');
      setSsoLoading(false);
    }
  };

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [referralBanner, setReferralBanner] = useState<string | null>(null);
  const [invitePreview, setInvitePreview] = useState<InvitationPreview | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [acceptingInvite, setAcceptingInvite] = useState(false);

  const strength = evaluatePasswordStrength(password);

  useEffect(() => {
    clearError();
    setNotice(null);
  }, [variant, clearError]);

  useEffect(() => {
    setMfaCode('');
  }, [mfaChallenge]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  useEffect(() => {
    if (!refCode) return;
    fetch(`/api/public/referral/${encodeURIComponent(refCode)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { valid?: boolean; label?: string; code?: string } | null) => {
        if (d?.valid) setReferralBanner(`Referred via ${d.label} (${d.code})`);
      })
      .catch((e) => console.error('[Tessera] referral check failed:', e));
  }, [refCode]);

  useEffect(() => {
    if (variant !== 'invitation' || !inviteToken) return;
    setInviteError(null);
    fetch(`/api/public/invitations/${encodeURIComponent(inviteToken)}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || 'Invitation not found.');
        return body as InvitationPreview;
      })
      .then(setInvitePreview)
      .catch((e) => setInviteError(e instanceof Error ? e.message : 'Unable to load invitation.'));
  }, [variant, inviteToken]);

  useEffect(() => {
    if (me && (variant === 'sign-in' || variant === 'sign-up')) {
      if (me.user && !me.user.onboardingCompleted && !me.actor.isSandbox) {
        navigate('/auth/complete-profile', { replace: true });
      } else {
        navigate(nextPath, { replace: true });
      }
    }
  }, [me, variant, navigate, nextPath]);

  const routeAfterAuth = (loaded: Awaited<ReturnType<typeof signInGoogle>>) => {
    if (!loaded) return;
    if (variant === 'invitation' && inviteToken) return;
    if (loaded.user && !loaded.user.onboardingCompleted && !loaded.actor.isSandbox) {
      navigate('/auth/complete-profile');
    } else {
      navigate(nextPath);
    }
  };

  // Only the control the person actually used shows a loading spinner.
  const [pendingAction, setPendingAction] = useState<'email' | 'google' | 'sandbox' | null>(null);

  // Google goes through WorkOS (OAuth connection), never Firebase, so a
  // disabled Firebase provider can no longer surface auth/operation-not-allowed.
  const handleGoogle = async () => {
    if (pendingAction) return;
    setPendingAction('google');
    try {
      const data = await apiJson<{ url: string }>('/api/v1/auth/workos/authorize?provider=GoogleOAuth');
      window.location.assign(data.url);
    } catch (err) {
      setSsoError(err instanceof Error ? err.message : 'Google sign-in could not be started.');
      setPendingAction(null);
    }
  };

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
        const loaded = await signUpEmail(fullName, email, password, refCode || undefined);
        routeAfterAuth(loaded);
      } finally {
        setPendingAction(null);
      }
      return;
    }
    setPendingAction('email');
    try {
      const loaded = await signInEmail(email, password, refCode || undefined);
      routeAfterAuth(loaded);
    } finally {
      setPendingAction(null);
    }
  };

  const handleMfaSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pendingAction || mfaCode.length !== 6) return;
    setPendingAction('email');
    try {
      const loaded = await verifyMfaCode(mfaCode);
      if (loaded) routeAfterAuth(loaded);
    } finally {
      setPendingAction(null);
    }
  };

  const handleResetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pendingAction) return;
    setPendingAction('email');
    try {
      const ok = await sendResetEmail(email);
      if (ok) {
        setNotice('If an account exists for that email, a password reset link has been dispatched.');
        setCooldown(30);
      }
    } finally {
      setPendingAction(null);
    }
  };

  const handleResendVerify = async () => {
    if (pendingAction) return;
    setPendingAction('email');
    try {
      const ok = await resendVerification();
      if (ok) {
        setNotice('Verification email sent. Check your inbox and spam folder.');
        setCooldown(30);
      }
    } finally {
      setPendingAction(null);
    }
  };

  const handleReloadVerify = async () => {
    if (pendingAction) return;
    setPendingAction('email');
    try {
      if (auth.currentUser) {
        await auth.currentUser.reload().catch((e) => console.error('[Tessera] reload failed:', e));
      }
      const updated = await refreshMe();
      if (updated?.user?.emailVerified || updated?.actor.isSandbox) {
        navigate('/app/home');
      } else if (!auth.currentUser) {
        setNotice('No email verification is pending for this session. Sign in again if your session expired.');
      } else {
        setNotice('Email is not yet marked verified. Click the link in your inbox and retry.');
      }
    } finally {
      setPendingAction(null);
    }
  };

  const handleAcceptInvitation = async () => {
    if (!inviteToken) return;
    setAcceptingInvite(true);
    setInviteError(null);
    try {
      await apiJson(`/api/v1/invitations/${encodeURIComponent(inviteToken)}/accept`, { method: 'POST' });
      await refreshMe();
      const next = nextPath.startsWith('/auth/') ? '/app/home' : nextPath;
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
      if (loaded) navigate(nextPath);
    } finally {
      setPendingAction(null);
    }
  };

  const strengthColors = ['bg-line', 'bg-tone-danger', 'bg-tone-warn', 'bg-warm', 'bg-tone-ok'];

  return (
    <div className="grid min-h-screen bg-salon-aubergine text-salon-ivory lg:grid-cols-12">
      {/* Left architectural column */}
      <div className="relative hidden overflow-hidden lg:col-span-6 lg:flex lg:flex-col lg:justify-between lg:p-12">
        <EditorialImage
          src={ASSETS.twoDoors}
          alt="Two recessed plum-limestone arched doorways"
          priority
          className="absolute inset-0 h-full w-full"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-b from-[#1A0E15]/68 via-[#1A0E15]/48 to-[#1A0E15]/80"
        />
        <div className="relative z-10">
          <Link to="/">
            <TesseraMark tone="light" size="md" />
          </Link>
        </div>
        <div className="relative z-10 max-w-md space-y-4">
          <p className="font-display text-3xl font-normal leading-snug text-salon-ivory">
            “Discover privately. Evaluate intelligently. Request permission. Connect mutually.”
          </p>
          <p className="text-xs text-salon-blush/80">
            Tessera · An independent venture by AI Azimara
          </p>
        </div>
      </div>

      {/* Right auth panel */}
      <div className="force-light flex flex-col justify-between bg-salon-ivory px-6 py-8 text-[#211B1D] sm:px-12 lg:col-span-6 lg:py-10">
        <div className="flex items-center justify-between">
          <Link to="/" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5A474C] hover:text-[#211B1D]">
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Tessera</span>
          </Link>
          <div className="lg:hidden">
            <TesseraMark tone="dark" size="sm" />
          </div>
        </div>

        <div className="mx-auto my-8 w-full max-w-md space-y-5">
          <div className="space-y-2">
            <h1 className="font-display text-3xl font-normal leading-tight text-[#211B1D]">
              {copy.heading}
            </h1>
            <p className="text-sm leading-relaxed text-[#4E3D41]">{copy.subtitle}</p>
          </div>

          {referralBanner && <Alert tone="ok">{referralBanner}</Alert>}
          {error && <Alert tone="danger">{error}</Alert>}
          {notice && <Alert tone="info">{notice}</Alert>}

          {variant === 'invitation' && (
            <div className="space-y-3">
              {inviteError && <Alert tone="danger">{inviteError}</Alert>}
              {invitePreview && (
                <div className="rounded-[6px] border border-[#DFD2C5] bg-white p-5 space-y-2 text-xs">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E623B]">
                    Workspace invitation
                  </p>
                  <p className="text-base font-semibold text-[#211B1D]">{invitePreview.organizationName}</p>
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
                      <Button variant="primary" className="w-full" loading={acceptingInvite} onClick={handleAcceptInvitation}>
                        Accept & join {invitePreview.organizationName}
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {!me && inviteToken && (
                <a
                  href={invitationLoginUrl}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-[4px] bg-[#4B303B] px-4 py-3 text-sm font-medium text-white hover:bg-[#38242D]"
                >
                  Sign in with Auth0 to accept invitation
                  <ArrowRight className="h-4 w-4" />
                </a>
              )}
              {!inviteToken && (
                <Alert tone="warn">
                  No invitation token was found in the URL. Open the full invitation link shared by your workspace administrator.
                </Alert>
              )}
            </div>
          )}

          {variant === 'sign-in' && mfaChallenge && (
            <form onSubmit={handleMfaSubmit} className="space-y-4 rounded-[6px] border border-[#DFD2C5] bg-white p-5">
              <p className="text-sm leading-relaxed text-[#433438]">
                Two-factor authentication is enabled for this account. Enter the 6-digit code from your authenticator app.
              </p>
              <Field label="Authenticator code" required>
                <Input
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  pattern="[0-9]*"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                />
              </Field>
              <Button type="submit" variant="primary" className="w-full" loading={pendingAction === 'email'} disabled={mfaCode.length !== 6}>
                Verify &amp; continue
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                onClick={() => {
                  cancelMfa();
                  setMfaCode('');
                }}
              >
                Use a different account
              </Button>
            </form>
          )}

          {(variant === 'sign-up' || (variant === 'sign-in' && !mfaChallenge)) && (
            <div className="space-y-4">
              <form onSubmit={handleEmailSubmit} className="space-y-3.5">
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
                      className="pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw((v) => !v)}
                      aria-label={showPw ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#614E53] hover:text-[#211B1D] cursor-pointer"
                    >
                      {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </Field>

                {variant === 'sign-up' && password.length > 0 && (
                  <div className="space-y-1.5 rounded-[4px] border border-[#DFD2C5] bg-white p-3 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[#614E53]">Password strength</span>
                      <span className="font-medium text-[#211B1D]">{strength.label}</span>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {[1, 2, 3, 4].map((bar) => (
                        <div
                          key={bar}
                          className={`h-1 rounded-full ${strength.score >= bar ? strengthColors[strength.score] : 'bg-[#E5D9CD]'}`}
                        />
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
                  <label className="flex items-start gap-2 text-xs text-[#4E3D41] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                      className="mt-0.5 accent-[#4B303B]"
                    />
                    <span>
                      I agree to the{' '}
                      <Link to="/terms" className="underline">Terms of Service</Link> and{' '}
                      <Link to="/privacy" className="underline">Privacy Notice</Link>.
                    </span>
                  </label>
                )}

                {variant === 'sign-in' && (
                  <div className="text-right">
                    <Link to="/auth/recover" className="text-xs text-[#4B303B] hover:underline">
                      Forgot password?
                    </Link>
                  </div>
                )}

                <Button type="submit" variant="primary" size="lg" className="w-full" loading={pendingAction === 'email'}>
                  <span>{variant === 'sign-up' ? 'Create account with Email' : 'Sign in with Email'}</span>
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </form>

              <div className="relative py-1 text-center">
                <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-[#DFD2C5]" />
                <span className="relative bg-salon-ivory px-3 text-[11px] uppercase tracking-[0.12em] text-[#614E53]">
                  Or continue with
                </span>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <Button variant="secondary" size="md" loading={pendingAction === 'google'} onClick={handleGoogle}>
                  Google Sign-In
                </Button>
                <Button variant="secondary" size="md" loading={pendingAction === 'sandbox'} onClick={handleSandbox}>
                  Explore Sandbox
                </Button>
              </div>

              <div className="space-y-2.5">
                <Button
                  variant="secondary"
                  size="md"
                  className="w-full"
                  aria-expanded={ssoOpen}
                  onClick={() => setSsoOpen((v) => !v)}
                >
                  <ShieldCheck className="h-4 w-4" />
                  Enterprise SSO
                </Button>
                {ssoOpen && (
                  <div className="space-y-2.5 rounded-[5px] border border-[#DFD2C5] bg-white p-4">
                    <Field
                      label="Organization or connection ID"
                      hint="WorkOS organization (org_…) or connection (connection_…). Leave blank to continue with Google OAuth."
                      error={ssoError}
                    >
                      <Input
                        value={ssoOrg}
                        onChange={(e) => setSsoOrg(e.target.value)}
                        placeholder="org_…"
                        autoComplete="off"
                      />
                    </Field>
                    {ssoFailure && !ssoError && (
                      <p role="alert" className="text-xs text-[#8A2937]">
                        Single sign-on could not be completed ({ssoFailure}). Please try again.
                      </p>
                    )}
                    <Button size="sm" variant="primary" loading={ssoLoading} onClick={handleSso}>
                      Continue with SSO
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>

              <p className="text-[11px] leading-relaxed text-[#614E53]">
                Explore the platform instantly with the synthetic demonstration workspace — no sign-up required.
                Your data stays private and isolated to your session.
              </p>
            </div>
          )}

          {(variant === 'recover' || variant === 'reset') && (
            <form onSubmit={handleResetSubmit} className="space-y-4 rounded-[6px] border border-[#DFD2C5] bg-white p-5">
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
              <Button type="submit" variant="primary" className="w-full" loading={pendingAction === 'email'} disabled={cooldown > 0}>
                {cooldown > 0 ? `Resend available in ${cooldown}s` : 'Send password reset email'}
              </Button>
              <Link to="/auth/sign-in" className="block text-center text-xs text-[#4B303B] underline">
                Return to Sign In
              </Link>
            </form>
          )}

          {variant === 'verify' && (
            <div className="space-y-4 rounded-[6px] border border-[#DFD2C5] bg-white p-5 text-xs text-[#4E3D41]">
              <div className="flex items-center gap-2 text-[#211B1D] font-medium">
                <MailCheck className="h-4 w-4 text-[#8E623B]" />
                <span>{me?.user?.email || auth.currentUser?.email || me?.actor.email || 'Signed-out session'}</span>
              </div>
              <p>
                {auth.currentUser?.emailVerified || me?.user?.emailVerified
                  ? 'Your email address is verified.'
                  : 'Click the verification link in your inbox, then refresh your status below.'}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" onClick={handleReloadVerify} loading={pendingAction === 'email'}>
                  I have verified
                </Button>
                {!auth.currentUser && me ? (
                  <Button size="sm" variant="secondary" onClick={() => navigate('/app/home')}>
                    Return to workspace
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" onClick={handleResendVerify} disabled={cooldown > 0 || pendingAction !== null}>
                    {cooldown > 0 ? `Wait ${cooldown}s` : 'Resend email'}
                  </Button>
                )}
              </div>
            </div>
          )}

          <div className="flex items-start gap-2.5 border-t border-[#DFD2C5] pt-4 text-xs text-[#614E53]">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#8E623B]" />
            <span>
              No mandatory email inbox connection during onboarding. Review our{' '}
              <Link to="/privacy" className="underline hover:text-[#211B1D]">Privacy Notice</Link> and{' '}
              <Link to="/terms" className="underline hover:text-[#211B1D]">Terms</Link>.
            </span>
          </div>
        </div>

        <p className="text-xs text-[#614E53]">
          {variant === 'sign-in' ? (
            <>
              New to Tessera?{' '}
              <Link to="/auth/sign-up" className="font-medium text-[#4B303B] underline">Create workspace</Link>
            </>
          ) : (
            <>
              Already have access?{' '}
              <Link to="/auth/sign-in" className="font-medium text-[#4B303B] underline">Sign in</Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

// Completes the WorkOS SSO redirect: reads the short-lived session token from
// the URL fragment (never sent to servers), activates it, then enters the app.
export function MfaChallengePage() {
  const { verifyMfaCode, authenticating, error, clearError } = useAuth();
  const navigate = useNavigate();
  const [challenge] = useState(() => new URLSearchParams(window.location.hash.replace(/^#/, '')).get('challenge') || '');
  const [next] = useState(() => {
    const raw = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('next') || '/app/home';
    return raw.startsWith('/') && !raw.startsWith('//') ? raw : '/app/home';
  });
  const [code, setCode] = useState('');
  const [localError, setLocalError] = useState<string | null>(challenge ? null : 'Verification link is missing or invalid.');

  useEffect(() => {
    clearError();
    if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, [clearError]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) return;
    const loaded = await verifyMfaCode(code, challenge);
    if (loaded) {
      if (loaded.user && !loaded.user.onboardingCompleted && !loaded.actor.isSandbox) {
        navigate('/auth/complete-profile', { replace: true });
      } else {
        navigate(next, { replace: true });
      }
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-salon-ivory p-6">
      <div className="w-full max-w-sm space-y-4 rounded-[6px] border border-[#DFD2C5] bg-white p-6 text-center">
        <TesseraMark tone="dark" size="md" className="justify-center" />
        <h1 className="font-display text-2xl font-normal text-[#211B1D]">Two-factor verification</h1>
        <p className="text-sm leading-relaxed text-[#433438]">
          Enter the 6-digit code from your authenticator app to finish signing in.
        </p>
        {(localError || error) && <Alert tone="danger">{localError || error}</Alert>}
        {challenge && (
          <form onSubmit={handleSubmit} className="space-y-3 text-left">
            <Field label="Authenticator code" required>
              <Input
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                pattern="[0-9]*"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
              />
            </Field>
            <Button type="submit" variant="primary" className="w-full" loading={authenticating} disabled={code.length !== 6}>
              Verify &amp; continue
            </Button>
          </form>
        )}
        <Link to="/auth/sign-in" className="block text-sm font-medium text-[#4B303B] underline">
          Return to sign in
        </Link>
      </div>
    </div>
  );
}

export function SsoCompletePage() {
  const { completeSso } = useAuth();
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const token = hash.get('token') || '';
    const rawNext = hash.get('next') || '/app/home';
    const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/app/home';
    // Strip the fragment immediately so the token is not kept in history.
    window.history.replaceState(null, '', window.location.pathname);
    if (!token) {
      setFailed(true);
      return;
    }
    void completeSso(token).then((me) => {
      if (me) navigate(next, { replace: true });
      else setFailed(true);
    });
  }, [completeSso, navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-salon-ivory p-6">
      <div className="w-full max-w-sm space-y-4 rounded-[6px] border border-[#DFD2C5] bg-white p-6 text-center">
        <TesseraMark tone="dark" size="md" className="justify-center" />
        {failed ? (
          <>
            <p className="text-sm text-[#433438]">Your single sign-on session could not be verified.</p>
            <Link to="/auth/sign-in" className="text-sm font-medium text-[#4B303B] underline">
              Return to sign in
            </Link>
          </>
        ) : (
          <p className="text-sm text-[#433438]">Completing secure sign-in…</p>
        )}
      </div>
    </div>
  );
}
