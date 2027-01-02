import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { ThemeProvider } from './lib/theme';
import { AuthProvider, useAuth } from './lib/auth';
import { demoSandboxEnabled } from './lib/sandboxFlag';
import { Button, ErrorBoundary, Surface, ToastProvider } from './components/ui';
import { WorkspaceShell } from './components/layout/WorkspaceShell';
import { PlanGate } from './components/billing/PlanGate';
import { canManageBilling } from './domain/policyEngine';
import { PublicShell } from './components/layout/PublicShell';
import { SeoManager } from './components/layout/SeoManager';
import { CookieNotice } from './components/layout/CookieNotice';
import { HomePage } from './pages/public/HomePage';
import { PublicCatalogProvider, readInjectedPublicCatalog } from './lib/publicCatalog';
const AboutPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.AboutPage })));
const AudiencePage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.AudiencePage })));
const CookiePolicyPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.CookiePolicyPage })));
const HowItWorksPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.HowItWorksPage })));
const LegalPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.LegalPage })));
const PricingPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.PricingPage })));
const ProductPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.ProductPage })));
const PublicIntegrationsPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.PublicIntegrationsPage })));
const SecurityPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.SecurityPage })));
const SecurityWhitepaperPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.SecurityWhitepaperPage })));
const TrustPage = lazy(() => import('./pages/public/SubPages').then((m) => ({ default: m.TrustPage })));
const ContactPage = lazy(() => import('./pages/public/ContactPage').then((m) => ({ default: m.ContactPage })));
const ChangelogPage = lazy(() => import('./pages/public/PublicExtrasPage').then((m) => ({ default: m.ChangelogPage })));
const StatusPage = lazy(() => import('./pages/public/PublicExtrasPage').then((m) => ({ default: m.StatusPage })));
const AuthPage = lazy(() => import('./pages/auth/AuthPages').then((m) => ({ default: m.AuthPage })));
const SsoCompletePage = lazy(() => import('./pages/auth/AuthPages').then((m) => ({ default: m.SsoCompletePage })));
const MfaChallengePage = lazy(() => import('./pages/auth/AuthPages').then((m) => ({ default: m.MfaChallengePage })));
const OnboardingPage = lazy(() => import('./pages/auth/OnboardingPage').then((m) => ({ default: m.OnboardingPage })));
const HomeDashboard = lazy(() => import('./pages/app/HomeDashboard').then((m) => ({ default: m.HomeDashboard })));
const IntentionsPage = lazy(() => import('./pages/app/IntentionsPage').then((m) => ({ default: m.IntentionsPage })));
const DiscoverPage = lazy(() => import('./pages/app/DiscoverPage').then((m) => ({ default: m.DiscoverPage })));
const MatchesPage = lazy(() => import('./pages/app/MatchesPage').then((m) => ({ default: m.MatchesPage })));
const NetworkPage = lazy(() => import('./pages/app/NetworkPage').then((m) => ({ default: m.NetworkPage })));
const IntroductionsPage = lazy(() => import('./pages/app/IntroductionsPage').then((m) => ({ default: m.IntroductionsPage })));
const RelationshipsPage = lazy(() => import('./pages/app/RelationshipsPage').then((m) => ({ default: m.RelationshipsPage })));
const PortfoliosPage = lazy(() => import('./pages/app/PortfoliosPage').then((m) => ({ default: m.PortfoliosPage })));
const AgentControlPage = lazy(() => import('./pages/app/AgentControlPage').then((m) => ({ default: m.AgentControlPage })));
const IntegrationsPage = lazy(() => import('./pages/app/IntegrationsPage').then((m) => ({ default: m.IntegrationsPage })));
const AnalyticsPage = lazy(() => import('./pages/app/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })));
const ExtensionsPage = lazy(() => import('./pages/app/ExtensionsPage').then((m) => ({ default: m.ExtensionsPage })));
const ProfilePage = lazy(() => import('./pages/app/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const PrivacyPage = lazy(() => import('./pages/app/PrivacyPage').then((m) => ({ default: m.PrivacyPage })));
const NotificationsPage = lazy(() => import('./pages/app/NotificationsSettingsPage').then((m) => ({ default: m.NotificationsPage })));
const SettingsPage = lazy(() => import('./pages/app/NotificationsSettingsPage').then((m) => ({ default: m.SettingsPage })));
const EventsPage = lazy(() => import('./pages/app/WorkspaceHubsPage').then((m) => ({ default: m.EventsPage })));
const MeetingsPage = lazy(() => import('./pages/app/WorkspaceHubsPage').then((m) => ({ default: m.MeetingsPage })));
const ReferralsPage = lazy(() => import('./pages/app/WorkspaceHubsPage').then((m) => ({ default: m.ReferralsPage })));
const TasksPage = lazy(() => import('./pages/app/WorkspaceHubsPage').then((m) => ({ default: m.TasksPage })));
const TemplatesPage = lazy(() => import('./pages/app/WorkspaceHubsPage').then((m) => ({ default: m.TemplatesPage })));
const OrgWorkspacePage = lazy(() => import('./pages/org/OrgWorkspacePage').then((m) => ({ default: m.OrgWorkspacePage })));
const CheckoutPage = lazy(() => import('./pages/org/CheckoutPage').then((m) => ({ default: m.CheckoutPage })));
const BillingSettingsPage = lazy(() => import('./pages/org/BillingSettingsPage').then((m) => ({ default: m.BillingSettingsPage })));
const PlatformOpsPage = lazy(() => import('./pages/platform/PlatformOpsPage').then((m) => ({ default: m.PlatformOpsPage })));
const CommercialAdminPage = lazy(() => import('./pages/platform/CommercialAdminPage').then((m) => ({ default: m.CommercialAdminPage })));
import type { RoleKey } from './domain/policyEngine';
import { dashboardPathForRole } from './lib/dashboard';

function DashboardRedirect() {
  const { me, loading, authenticating } = useAuth();
  if (loading || authenticating) return <LoadingScreen />;
  if (!me) return <Navigate to="/auth/sign-in" replace />;
  return <Navigate to={dashboardPathForRole(me.actor.role, me.actor.platformRole)} replace />;
}

export function LoadingScreen({ label = 'Preparing workspace…' }: { label?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-6 text-ink">
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-accent border-t-transparent" />
        <p className="text-xs text-ink-muted">{label}</p>
      </div>
    </div>
  );
}

function AutostartHandler() {
  const { search, pathname } = useLocation();
  const navigate = useNavigate();
  const { me, loading, startSandbox } = useAuth();
  const triggered = useRef(false);

  useEffect(() => {
    const params = new URLSearchParams(search);
    if (params.get('autostart') !== '1' || loading || triggered.current) return;
    triggered.current = true;
    const cleaned = new URLSearchParams(search);
    cleaned.delete('autostart');
    cleaned.delete('persona');
    const qs = cleaned.toString();
    const explicitPath = pathname.startsWith('/app') || pathname.startsWith('/org') || pathname.startsWith('/platform') ? pathname : null;
    const withQs = (path: string) => path + (qs ? `?${qs}` : '');
    if (me) {
      navigate(withQs(explicitPath ?? dashboardPathForRole(me.actor.role, me.actor.platformRole)), { replace: true });
      return;
    }
    const persona = (params.get('persona') as RoleKey) || 'org_admin';
    void demoSandboxEnabled().then((on) => {
      if (!on) {
        navigate('/auth/sign-in', { replace: true });
        return;
      }
      void startSandbox(persona).then((loaded) => {
        if (loaded) navigate(withQs(explicitPath ?? dashboardPathForRole(loaded.actor.role, loaded.actor.platformRole)), { replace: true });
      });
    });
  }, [search, pathname, loading, me, startSandbox, navigate]);

  return null;
}

function CheckoutRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/org/checkout${search}`} replace />;
}

function RequireAuth({ children, skipShell = false }: { children: ReactNode; skipShell?: boolean }) {
  const { me, loading, authenticating, error, startSandbox } = useAuth();
  const { pathname, search } = useLocation();
  const [sandboxDemo, setSandboxDemo] = useState(false);
  useEffect(() => {
    let live = true;
    demoSandboxEnabled().then((on) => {
      if (live) setSandboxDemo(on);
    });
    return () => {
      live = false;
    };
  }, []);
  if (loading || authenticating) return <LoadingScreen />;
  if (!me) {
    const params = new URLSearchParams(search);
    if (params.get('autostart') === '1') {
      if (error) {
        const persona = (params.get('persona') as RoleKey) || 'org_admin';
        return (
          <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
            <Surface className="max-w-md space-y-4">
              <h1 className="font-display text-2xl text-ink">Unable to start the demonstration sandbox</h1>
              <p className="text-sm leading-relaxed text-ink-muted">{error}</p>
              <div className="flex flex-wrap gap-2">
                {sandboxDemo ? (
                  <Button onClick={() => void startSandbox(persona)}>Retry sandbox</Button>
                ) : null}
                <Link to="/auth/sign-in">
                  <Button variant="secondary">Sign in instead</Button>
                </Link>
              </div>
            </Surface>
          </div>
        );
      }
      return <LoadingScreen label="Starting synthetic demonstration sandbox…" />;
    }
    return <Navigate to={`/auth/sign-in?next=${encodeURIComponent(pathname + search)}`} replace />;
  }
  if (me.actor.role === 'external_participant') {
    const guestPath =
      pathname.startsWith('/app/introductions') ||
      pathname.startsWith('/app/privacy') ||
      pathname.startsWith('/auth/');
    if (!guestPath) return <Navigate to="/app/introductions" replace />;
  }
  const billing = me.billingAccess;
  const upgradeExempt =
    pathname.startsWith('/org/billing') ||
    pathname.startsWith('/org/checkout') ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/platform');
  if (billing?.upgradeRequired && !upgradeExempt && !me.actor.isSandbox) {
    return skipShell ? <UpgradeRequiredPage /> : <WorkspaceShell><UpgradeRequiredPage /></WorkspaceShell>;
  }
  return skipShell ? <>{children}</> : <WorkspaceShell>{children}</WorkspaceShell>;
}

function UpgradeRequiredPage() {
  const { me } = useAuth();
  const title = 'Subscription upgrade required';
  const message = 'Your subscription is no longer active. Update billing or choose a plan to restore workspace access.';
  const canBill = canManageBilling(me?.actor);
  const isGuest = me?.actor.role === 'external_participant';
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
      <Surface className="max-w-md space-y-4">
        <h1 className="font-display text-2xl text-ink">{title}</h1>
        <p className="text-sm leading-relaxed text-ink-muted">{message}</p>
        {!canBill && (
          <p className="text-sm leading-relaxed text-ink-muted">
            {isGuest
              ? 'Ask the host who invited you to restore the workspace subscription.'
              : 'Ask your workspace administrator to restore the subscription.'}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {canBill && (
            <Link to="/org/billing">
              <Button variant="primary">Upgrade to keep access</Button>
            </Link>
          )}
          <Link to="/">
            <Button variant="secondary">Return to Tessera</Button>
          </Link>
        </div>
      </Surface>
    </div>
  );
}

function RequireRole({
  roles,
  children,
}: {
  roles: RoleKey[];
  children: ReactNode;
}) {
  const { me } = useAuth();
  const { pathname } = useLocation();
  const role = me?.actor.role;
  const plat = me?.actor.platformRole;
  const isSandbox = Boolean(me?.actor.isSandbox);
  // Mirrors the server hasRoleAccess gate: platform privilege is
  // platformRole === 'platform_admin' only (a membership roleKey of
  // platform_admin never satisfies the platform_admin key), and a sandbox
  // persona platform_admin may preview /platform/* only.
  const wantsPlatform = roles.includes('platform_admin');
  const previewPath = pathname === '/platform' || pathname.startsWith('/platform/');
  const personaPreviewOk = Boolean(
    isSandbox && wantsPlatform && role === 'platform_admin' && previewPath,
  );
  const platformAdminOk = Boolean(wantsPlatform && plat === 'platform_admin' && !isSandbox);
  const roleOk = Boolean(role && roles.includes(role) && role !== 'platform_admin');
  const allowed = roleOk || platformAdminOk || personaPreviewOk;
  if (!allowed) {
    return (
      <Surface className="mx-auto my-12 max-w-md space-y-3">
        <h1 className="font-display text-2xl text-ink">Access restricted</h1>
        <p className="text-sm text-ink-muted">
          Your current workspace role does not include access to this administration console.
        </p>
        <Link to={dashboardPathForRole(role, plat)}>
          <Button size="sm" variant="primary">Return to your dashboard</Button>
        </Link>
      </Surface>
    );
  }
  return <>{children}</>;
}

function RequireBillingAccess({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  if (!canManageBilling(me?.actor)) {
    return (
      <Surface className="mx-auto my-12 max-w-md space-y-3">
        <h1 className="font-display text-2xl text-ink">Billing access restricted</h1>
        <p className="text-sm text-ink-muted">
          Only workspace administrators or personal workspace owners can manage billing.
        </p>
        <Link to={dashboardPathForRole(me?.actor.role, me?.actor.platformRole)}>
          <Button size="sm" variant="primary">Return to your dashboard</Button>
        </Link>
      </Surface>
    );
  }
  return <>{children}</>;
}

function NotFoundPage() {
  return (
    <PublicShell>
      <section className="bg-salon-ivory py-28 text-[#211B1D]">
        <div className="mx-auto max-w-xl space-y-4 px-6 text-center">
          <p className="font-mono text-xs text-[#8E623B]">404</p>
          <h1 className="font-display text-3xl font-normal">This room does not exist.</h1>
          <p className="text-sm text-[#4E3D41]">
            The page you requested may have moved or requires an active workspace session.
          </p>
          <div className="flex justify-center gap-3 pt-2">
            <Link to="/"><Button variant="primary" size="sm">Return home</Button></Link>
            <Link to="/auth/sign-in"><Button variant="secondary" size="sm">Sign in</Button></Link>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>{children}</AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export function AppRoutes() {
  return (
    <Routes>
                {/* Public editorial website (20 routes) */}
                <Route path="/" element={<HomePage />} />
                <Route path="/product" element={<ProductPage />} />
                <Route path="/how-it-works" element={<HowItWorksPage />} />
                <Route path="/for-investors" element={<AudiencePage slug="investors" />} />
                <Route path="/for-founders" element={<AudiencePage slug="founders" />} />
                <Route path="/for-enterprise" element={<AudiencePage slug="enterprise" />} />
                <Route path="/for-communities" element={<AudiencePage slug="communities" />} />
                <Route path="/for-talent" element={<AudiencePage slug="talent" />} />
                <Route path="/trust" element={<TrustPage />} />
                <Route path="/security" element={<SecurityPage />} />
                <Route path="/security/whitepaper" element={<SecurityWhitepaperPage />} />
                <Route path="/cookies" element={<CookiePolicyPage />} />
                <Route path="/integrations" element={<PublicIntegrationsPage />} />
                <Route path="/pricing" element={<PricingPage />} />
                <Route path="/about" element={<AboutPage />} />
                <Route path="/privacy" element={<LegalPage kind="privacy" />} />
                <Route path="/terms" element={<LegalPage kind="terms" />} />
                <Route path="/refund-policy" element={<LegalPage kind="refund" />} />
                <Route path="/contact" element={<ContactPage mode="contact" />} />
                <Route path="/request-demo" element={<ContactPage mode="demo" />} />
                <Route path="/status" element={<StatusPage />} />
                <Route path="/changelog" element={<ChangelogPage />} />
                <Route path="/checkout" element={<CheckoutRedirect />} />

                {/* Authentication & Onboarding (8 routes) */}
                <Route path="/auth/sign-in" element={<AuthPage variant="sign-in" />} />
                <Route path="/auth/sign-up" element={<AuthPage variant="sign-up" />} />
                <Route path="/auth/verify" element={<AuthPage variant="verify" />} />
                <Route path="/auth/recover" element={<AuthPage variant="recover" />} />
                <Route path="/auth/reset" element={<AuthPage variant="reset" />} />
                <Route path="/auth/invitation" element={<AuthPage variant="invitation" />} />
                <Route path="/auth/sso-complete" element={<SsoCompletePage />} />
                <Route path="/auth/mfa" element={<MfaChallengePage />} />
                <Route
                  path="/auth/complete-profile"
                  element={
                    <RequireAuth skipShell>
                      <OnboardingPage />
                    </RequireAuth>
                  }
                />

                {/* Role-aware dashboard entry */}
                <Route path="/dashboard" element={<DashboardRedirect />} />

                {/* Individual Workbench (/app/*) */}
                <Route path="/app" element={<Navigate to="/app/home" replace />} />
                <Route path="/app/home" element={<RequireAuth><HomeDashboard /></RequireAuth>} />
                <Route path="/app/intentions" element={<RequireAuth><IntentionsPage /></RequireAuth>} />
                <Route path="/app/intentions/new" element={<RequireAuth><IntentionsPage /></RequireAuth>} />
                <Route path="/app/intentions/:id" element={<RequireAuth><IntentionsPage /></RequireAuth>} />
                <Route path="/app/discover" element={<RequireAuth><DiscoverPage /></RequireAuth>} />
                <Route path="/app/discover/:id" element={<RequireAuth><DiscoverPage /></RequireAuth>} />
                <Route path="/app/matches" element={<RequireAuth><MatchesPage /></RequireAuth>} />
                <Route path="/app/matches/:id" element={<RequireAuth><MatchesPage /></RequireAuth>} />
                <Route path="/app/network" element={<RequireAuth><NetworkPage /></RequireAuth>} />
                <Route path="/app/network/:id" element={<RequireAuth><NetworkPage /></RequireAuth>} />
                <Route path="/app/introductions" element={<RequireAuth><IntroductionsPage /></RequireAuth>} />
                <Route path="/app/introductions/:id" element={<RequireAuth><IntroductionsPage /></RequireAuth>} />
                <Route path="/app/portfolios" element={<RequireAuth><PortfoliosPage /></RequireAuth>} />
                <Route path="/app/relationships" element={<RequireAuth><RelationshipsPage mode="relationships" /></RequireAuth>} />
                <Route path="/app/relationships/:id" element={<RequireAuth><RelationshipsPage mode="relationships" /></RequireAuth>} />
                <Route path="/app/opportunities" element={<RequireAuth><RelationshipsPage mode="opportunities" /></RequireAuth>} />
                <Route path="/app/opportunities/:id" element={<RequireAuth><RelationshipsPage mode="opportunities" /></RequireAuth>} />
                <Route path="/app/agent" element={<RequireAuth><AgentControlPage /></RequireAuth>} />
                <Route path="/app/agent/activity" element={<RequireAuth><AgentControlPage /></RequireAuth>} />
                <Route
                  path="/app/agent/permissions"
                  element={
                    <RequireAuth>
                      <RequireRole roles={['org_admin', 'platform_admin']}>
                        <AgentControlPage />
                      </RequireRole>
                    </RequireAuth>
                  }
                />
                <Route path="/app/integrations" element={<RequireAuth><IntegrationsPage /></RequireAuth>} />
                <Route path="/app/analytics" element={<RequireAuth><AnalyticsPage /></RequireAuth>} />
                <Route path="/app/extensions" element={<RequireAuth><ExtensionsPage /></RequireAuth>} />
                <Route path="/app/profile" element={<RequireAuth><ProfilePage /></RequireAuth>} />
                <Route path="/app/privacy" element={<RequireAuth><PrivacyPage /></RequireAuth>} />
                <Route path="/app/notifications" element={<RequireAuth><NotificationsPage /></RequireAuth>} />
                <Route path="/app/settings" element={<RequireAuth><SettingsPage /></RequireAuth>} />
                <Route path="/app/templates" element={<RequireAuth><TemplatesPage /></RequireAuth>} />
                <Route path="/app/meetings" element={<RequireAuth><MeetingsPage /></RequireAuth>} />
                <Route path="/app/tasks" element={<RequireAuth><TasksPage /></RequireAuth>} />
                <Route path="/app/events" element={<RequireAuth><PlanGate feature="curatedSalonsReferrals"><EventsPage /></PlanGate></RequireAuth>} />
                <Route path="/app/referrals" element={<RequireAuth><PlanGate feature="curatedSalonsReferrals"><ReferralsPage /></PlanGate></RequireAuth>} />

                {/* Enterprise Administration (/org/*) */}
                <Route path="/org" element={<Navigate to="/org/overview" replace />} />
                <Route
                  path="/org/checkout"
                  element={
                    <RequireAuth skipShell>
                      <RequireBillingAccess>
                        <CheckoutPage />
                      </RequireBillingAccess>
                    </RequireAuth>
                  }
                />
                <Route
                  path="/org/billing/:section?"
                  element={
                    <RequireAuth>
                      <RequireBillingAccess>
                        <BillingSettingsPage />
                      </RequireBillingAccess>
                    </RequireAuth>
                  }
                />
                <Route
                  path="/org/*"
                  element={
                    <RequireAuth>
                      <RequireRole roles={['org_admin', 'platform_admin']}>
                        <OrgWorkspacePage />
                      </RequireRole>
                    </RequireAuth>
                  }
                />

                {/* Platform Operations (/platform/*) */}
                <Route path="/platform" element={<Navigate to="/platform/tenants" replace />} />
                <Route
                  path="/platform/commercial/:section?"
                  element={
                    <RequireAuth>
                      <RequireRole roles={['platform_admin']}>
                        <CommercialAdminPage />
                      </RequireRole>
                    </RequireAuth>
                  }
                />
                <Route
                  path="/platform/*"
                  element={
                    <RequireAuth>
                      <RequireRole roles={['platform_admin']}>
                        <PlatformOpsPage />
                      </RequireRole>
                    </RequireAuth>
                  }
                />

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

/**
 * Router-agnostic page frame shared verbatim by the client entry and the SSR
 * entry. Keeping one tree guarantees the initial client render matches the
 * server markup (AutostartHandler and CookieNotice render nothing until their
 * effects run, so they are safe — and required — on both sides).
 */
export function AppFrame({ initialPublicCatalog }: { initialPublicCatalog?: unknown } = {}) {
  return (
    <PublicCatalogProvider value={initialPublicCatalog ?? null}>
      <SeoManager />
      <AutostartHandler />
      <Suspense fallback={<LoadingScreen label="Loading room..." />}>
        <AppRoutes />
      </Suspense>
      <CookieNotice />
    </PublicCatalogProvider>
  );
}

export default function App() {
  const initialPublicCatalog = readInjectedPublicCatalog();
  return (
    <AppProviders>
      <BrowserRouter>
        <AppFrame initialPublicCatalog={initialPublicCatalog} />
      </BrowserRouter>
    </AppProviders>
  );
}
