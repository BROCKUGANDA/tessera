import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import {
  Activity,
  BarChart3,
  Bell,
  Bot,
  Briefcase,
  Building2,
  Calendar,
  CheckSquare,
  ClipboardCheck,
  Code2,
  Compass,
  FileText,
  Gift,
  Handshake,
  HelpCircle,
  Home,
  Inbox,
  Lock,
  LogOut,
  Menu,
  Moon,
  Network,
  Plug,
  RotateCcw,
  Search,
  Server,
  Settings,
  Shield,
  Sparkles,
  Sun,
  Target,
  User,
  Users,
  Wine,
  X,
} from 'lucide-react';
import { TesseraMark } from '../brand/TesseraMark';
import { CommandPalette } from './CommandPalette';
import { SessionTimeoutBanner } from './SessionTimeoutBanner';
import { useAuth } from '../../lib/auth';
import { useTheme } from '../../lib/theme';
import { canManageBilling, type RoleKey } from '../../domain/policyEngine';
import { effectivePlanFeatureAvailable, type PlanFeature } from '../../domain/entitlements';
import { dashboardPathForRole } from '../../lib/dashboard';
import { AvatarMonogram, useToast } from '../ui';

type NavItem = { to: string; label: string; icon: typeof Home; feature?: PlanFeature };

const INDIVIDUAL_NAV: NavItem[] = [
  { to: '/app/home', label: 'Command Center', icon: Home },
  { to: '/app/intentions', label: 'Intentions', icon: Target },
  { to: '/app/discover', label: 'Discover', icon: Compass },
  { to: '/app/matches', label: 'Matches', icon: Sparkles },
  { to: '/app/network', label: 'Network', icon: Network },
  { to: '/app/introductions', label: 'Introductions', icon: Handshake },
  { to: '/app/relationships', label: 'Relationships', icon: Users },
  { to: '/app/opportunities', label: 'Opportunities', icon: Briefcase },
  { to: '/app/portfolios', label: 'Portfolios', icon: Briefcase },
  { to: '/app/agent', label: 'Agent Control', icon: Bot },
  { to: '/app/integrations', label: 'Integrations', icon: Plug },
  { to: '/app/analytics', label: 'Analytics', icon: BarChart3 },
  { to: '/app/extensions', label: 'Extensions', icon: Sparkles },
  { to: '/app/privacy', label: 'Privacy Center', icon: Lock },
];

const WORKFLOW_NAV: NavItem[] = [
  { to: '/app/templates', label: 'Templates', icon: FileText },
  { to: '/app/meetings', label: 'Meetings', icon: Calendar },
  { to: '/app/tasks', label: 'Tasks', icon: CheckSquare },
  { to: '/app/events', label: 'Salons', icon: Wine, feature: 'curatedSalonsReferrals' },
  { to: '/app/referrals', label: 'Referrals', icon: Gift, feature: 'curatedSalonsReferrals' },
];

const ORG_NAV: NavItem[] = [
  { to: '/org/overview', label: 'Org Overview', icon: Building2 },
  { to: '/org/members', label: 'Members & Teams', icon: Users },
  { to: '/org/policies', label: 'Policies', icon: Shield },
  { to: '/org/audit', label: 'Audit Ledger', icon: Activity },
  { to: '/org/billing', label: 'Billing', icon: Briefcase },
  { to: '/org/security', label: 'Security & SSO', icon: Lock },
  { to: '/org/compliance', label: 'Compliance', icon: ClipboardCheck, feature: 'complianceWorkbench' },
  { to: '/org/developers', label: 'Developers', icon: Code2, feature: 'apiKeysWebhooks' },
];

const EXTERNAL_NAV: NavItem[] = [
  { to: '/app/introductions', label: 'Introductions', icon: Handshake },
  { to: '/app/privacy', label: 'Privacy Center', icon: Lock },
];

const PLATFORM_NAV: NavItem[] = [
  { to: '/platform/tenants', label: 'Tenants', icon: Server },
  { to: '/platform/costs', label: 'Costs & Margin', icon: BarChart3 },
  { to: '/platform/requests', label: 'Request Queue', icon: Inbox },
  { to: '/platform/health', label: 'System Health', icon: Activity },
  { to: '/platform/security', label: 'Security & Flags', icon: Shield },
];

function getBreadcrumb(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length <= 1) return 'Workspace';
  return parts
    .slice(1)
    .map((p) => p.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))
    .join(' / ');
}

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { me, switchSandboxPersona, resetSandbox, signOutAll, authenticating } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { pushToast } = useToast();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [resetVersion, setResetVersion] = useState(0);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [mobileOpen]);

  const actor = me?.actor;
  const billingAccess = me?.billingAccess;
  const role = actor?.role;
  const bannerUpgrade = Boolean(billingAccess?.bannerUpgrade && !actor?.isSandbox);
  const bannerTrialExpired = bannerUpgrade && billingAccess?.subscriptionStatus !== 'past_due';
  const bannerReadOnly = Boolean(billingAccess?.readOnly && !actor?.isSandbox);

  // Surface billing/entitlement failures globally (in addition to per-page toasts)
  // so a locked-out or over-quota workspace gets a consistent, non-silent signal.
  useEffect(() => {
    const onBillingError = (event: Event) => {
      const detail = (event as CustomEvent<{ code?: string; message?: string }>).detail;
      const code = detail?.code ?? '';
      const message = detail?.message || 'A billing or entitlement issue occurred.';
      if (code === 'UPGRADE_REQUIRED' || code === 'SUBSCRIPTION_PAUSED' || code === 'SUBSCRIPTION_INACTIVE') {
        pushToast(message, 'danger');
      } else if (code.startsWith('USAGE_LIMIT') || code === 'INSUFFICIENT_CREDITS' || code === 'PLAN_USAGE_NOT_INCLUDED') {
        pushToast(message, 'info');
      } else {
        pushToast(message, 'danger');
      }
    };
    window.addEventListener('tessera:billing-error', onBillingError);
    return () => window.removeEventListener('tessera:billing-error', onBillingError);
  }, [pushToast]);
  // Platform privilege is platformRole === 'platform_admin' only; a membership
  // roleKey of platform_admin never satisfies admin nav surfaces (H2 family).
  // Sandbox personas keep demo personas working: persona org_admin is the demo
  // admin, persona platform_admin previews /platform/* only.
  const isOrgAdmin = role === 'org_admin' || actor?.platformRole === 'platform_admin';
  const isPlatformAdmin = actor?.platformRole === 'platform_admin' || (role === 'platform_admin' && actor?.isSandbox);
  const isExternal = role === 'external_participant';
  const showPersonalNav = !isExternal;
  const showOrgNav = isOrgAdmin;
  const showPlatformNav = isPlatformAdmin;
  const planTier = billingAccess?.effectivePlanKey ?? me?.organization?.planTier;
  const canBill = canManageBilling(actor);
  const roleHome = dashboardPathForRole(role, actor?.platformRole);
  const showMobileNav = !isPlatformAdmin && pathname.startsWith('/app');

  const handlePersonaChange = async (next: RoleKey) => {
    try {
      await switchSandboxPersona(next);
      pushToast(`Switched sandbox persona to ${next.replace(/_/g, ' ')}.`, 'info');
      navigate(dashboardPathForRole(next, next === 'platform_admin' ? 'platform_admin' : null));
    } catch {
      pushToast('Unable to switch sandbox persona.', 'danger');
    }
  };

  const handleReset = async () => {
    try {
      await resetSandbox();
      setResetVersion((v) => v + 1);
      pushToast('Demonstration workspace restored to its clean initial state.', 'ok');
      navigate('/dashboard');
    } catch {
      pushToast('Unable to reset demonstration workspace.', 'danger');
    }
  };

  const handleSignOut = async () => {
    await signOutAll();
    navigate('/');
  };

  const renderNavItems = (items: NavItem[]) =>
    items.map((item) => {
      const Icon = item.icon;
      const active = pathname === item.to || pathname.startsWith(`${item.to}/`);
      const locked = Boolean(
        item.feature && !effectivePlanFeatureAvailable(planTier, item.feature, billingAccess?.featureAccess),
      );
      return (
        <Link
          key={item.to}
          to={item.to}
          aria-label={locked ? `${item.label} (upgrade required)` : undefined}
          title={locked ? 'Upgrade required' : undefined}
          className={clsx(
            'flex items-center gap-2.5 rounded-[4px] px-2.5 py-1.5 text-[13px] transition-colors',
            active
              ? 'bg-salon-gold/16 font-medium text-salon-gold'
              : 'text-salon-blush/85 hover:bg-sidebar-hover hover:text-salon-ivory',
          )}
        >
          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{item.label}</span>
          {locked && <Lock className="ml-auto h-3 w-3 shrink-0 text-salon-blush/50" aria-hidden="true" />}
        </Link>
      );
    });

  const renderNav = () => (
    <div className="flex h-full flex-col bg-sidebar text-salon-ivory">
      <div className="flex h-15 items-center justify-between border-b border-sidebar-line px-5">
        <Link to={roleHome} className="shrink-0">
          <TesseraMark tone="light" size="sm" />
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close sidebar"
          className="inline-flex h-10 w-10 items-center justify-center rounded-[4px] text-salon-blush hover:bg-sidebar-hover hover:text-salon-ivory lg:hidden cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="sidebar-scroll flex-1 overflow-y-auto px-3 py-3 space-y-4">
        {isExternal ? (
          <nav aria-label="Guest room" className="space-y-0.5">
            <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-salon-blush/60">
              Guest Room
            </p>
            {renderNavItems(EXTERNAL_NAV)}
          </nav>
        ) : (
          <>
            {showPersonalNav && (
              <nav aria-label="Personal workspace" className="space-y-0.5">
                <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-salon-blush/60">
                  Workspace
                </p>
                {renderNavItems(INDIVIDUAL_NAV)}
              </nav>
            )}

            {showPersonalNav && (
              <nav aria-label="Workflows" className="space-y-0.5">
                <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-salon-blush/60">
                  Workflows
                </p>
                {renderNavItems(WORKFLOW_NAV)}
              </nav>
            )}

            {showOrgNav && (
              <nav aria-label="Enterprise administration" className="space-y-0.5">
                <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-salon-blush/60">
                  Organization
                </p>
                {renderNavItems(ORG_NAV)}
              </nav>
            )}

            {showPlatformNav && (
              <nav aria-label="Platform operations" className="space-y-0.5">
                <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-salon-blush/60">
                  Platform Ops
                </p>
                {renderNavItems(PLATFORM_NAV)}
              </nav>
            )}
          </>
        )}
      </div>

      {/* Account footer */}
      <div className="border-t border-sidebar-line p-3 space-y-2">
        <Link
          to={isExternal ? '/app/privacy' : '/app/profile'}
          className="flex items-center gap-2.5 rounded-[4px] px-2 py-1.5 hover:bg-sidebar-hover"
        >
          <AvatarMonogram label={actor?.displayName || 'User'} size="sm" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium text-salon-ivory">{actor?.displayName}</p>
            <p className="truncate text-[11px] text-salon-blush/70">
              {me?.organization?.name || 'Personal workspace'}
            </p>
          </div>
        </Link>
        <div className="flex items-center justify-between gap-1 px-1">
          {!isExternal && (
            <>
              <Link
                to="/app/profile"
                className="inline-flex items-center gap-1.5 rounded-[4px] px-2 py-1.5 text-[11px] text-salon-blush/80 hover:bg-sidebar-hover hover:text-salon-ivory"
              >
                <User className="h-3.5 w-3.5" />
                <span>Profile</span>
              </Link>
              <Link
                to="/app/settings"
                className="inline-flex items-center gap-1.5 rounded-[4px] px-2 py-1.5 text-[11px] text-salon-blush/80 hover:bg-sidebar-hover hover:text-salon-ivory"
              >
                <Settings className="h-3.5 w-3.5" />
                <span>Settings</span>
              </Link>
            </>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign out"
            className="inline-flex items-center rounded-[4px] p-1.5 text-salon-blush/80 hover:bg-sidebar-hover hover:text-salon-ivory cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      <a href="#workspace-main" className="skip-link">
        Skip to workspace content
      </a>

      {/* Desktop sidebar */}
      <aside className="hidden w-[248px] shrink-0 border-r border-line lg:block">
        <div className="sticky top-0 h-screen">{renderNav()}</div>
      </aside>

      {/* Mobile drawer sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Workspace navigation">
          <div className="w-[260px] shrink-0 shadow-2xl">{renderNav()}</div>
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
            className="flex-1 bg-[#140B10]/60 cursor-default"
          />
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-15 items-center justify-between gap-4 border-b border-line bg-surface/95 px-4 backdrop-blur-xs sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open workspace menu"
              className="inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-ink-secondary hover:bg-surface-muted lg:hidden cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-ink-muted">
                {me?.organization?.name || 'Tessera'} / <span className="text-ink">{getBreadcrumb(pathname)}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {actor?.isSandbox && (
              <div className="hidden items-center gap-2 text-xs text-ink-muted md:flex">
                <span className="text-warm font-medium whitespace-nowrap">Synthetic demo</span>
                <span aria-hidden="true" className="text-line-strong">·</span>
                <label className="sr-only" htmlFor="sandbox-persona-select">
                  Sandbox persona
                </label>
                <select
                  id="sandbox-persona-select"
                  value={actor.role}
                  disabled={authenticating}
                  onChange={(e) => handlePersonaChange(e.target.value as RoleKey)}
                  className="h-8 rounded-[4px] border border-line-strong bg-surface px-2 text-xs text-ink"
                >
                  <option value="member">Member view</option>
                  <option value="relationship_manager">Relationship manager</option>
                  <option value="org_admin">Org admin view</option>
                  <option value="platform_admin">Platform ops view</option>
                </select>
                <button
                  type="button"
                  onClick={handleReset}
                  disabled={authenticating}
                  title="Reset synthetic demonstration data"
                  aria-label="Reset synthetic demonstration data"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[4px] text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {!isExternal && (
              <>
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  aria-label="Open command palette"
                  className="inline-flex h-8 items-center gap-2 rounded-[4px] border border-line bg-surface-muted/60 px-2.5 text-xs text-ink-muted hover:border-line-strong hover:text-ink cursor-pointer"
                >
                  <Search className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Search</span>
                  <kbd className="hidden font-mono text-[10px] sm:inline">⌘K</kbd>
                </button>

                <button
                  type="button"
                  onClick={() => setShortcutsOpen(true)}
                  aria-label="Keyboard shortcuts"
                  title="Keyboard shortcuts (?)"
                  className="hidden h-9 w-9 items-center justify-center rounded-[4px] text-ink-secondary hover:bg-surface-muted hover:text-ink sm:inline-flex cursor-pointer"
                >
                  <HelpCircle className="h-4 w-4" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light workbench' : 'Switch to dark workbench'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-ink-secondary hover:bg-surface-muted hover:text-ink cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <Link
              to={isExternal ? '/app/introductions' : '/app/notifications'}
              aria-label={`Notifications${me?.unreadNotifications ? `, ${me.unreadNotifications} unread` : ''}`}
              className="relative inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-ink-secondary hover:bg-surface-muted hover:text-ink"
            >
              <Bell className="h-4 w-4" />
              {(me?.unreadNotifications ?? 0) > 0 && (
                <span aria-hidden="true" className="absolute right-1.5 top-1.5 font-mono text-[9px] font-bold text-tone-danger">
                  {me!.unreadNotifications}
                </span>
              )}
            </Link>
          </div>
        </header>

        <SessionTimeoutBanner />

        {bannerUpgrade ? (
          <div className="flex items-center justify-between gap-3 border-b border-tone-warn/30 bg-tone-warn/10 px-4 py-2 text-xs text-ink sm:text-sm">
            <span>
              {bannerTrialExpired
                ? 'Your 2-day trial has ended. Your workspace is now on Free limits; upgrade to restore paid features.'
                : 'Your subscription payment is past due - upgrade to keep access.'}
            </span>
            {canBill ? (
              <Link to="/org/billing" className="shrink-0 font-medium underline">
                Upgrade now
              </Link>
            ) : (
              <span className="shrink-0 text-ink-muted">Ask your workspace admin</span>
            )}
          </div>
        ) : null}

        {bannerReadOnly ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-line-strong bg-surface-muted px-4 py-2 text-xs text-ink sm:text-sm"
          >
            <span className="flex items-center gap-2">
              <Lock className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
              <span>
                Read-only mode — this workspace&apos;s subscription is paused. You can view and export data, but
                changes are disabled until billing resumes.
              </span>
            </span>
            {canBill ? (
              <Link to="/org/billing" className="shrink-0 font-medium text-accent underline">
                Resume billing
              </Link>
            ) : (
              <span className="shrink-0 text-ink-muted">Ask your workspace admin to resume</span>
            )}
          </div>
        ) : null}

        {actor?.isSandbox && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-warm-soft/70 px-4 py-1.5 text-[11px] text-ink-secondary md:hidden">
            <span>Synthetic demonstration workspace · Isolated from live tenants</span>
            <select
              aria-label="Sandbox persona mobile"
              value={actor.role}
              onChange={(e) => handlePersonaChange(e.target.value as RoleKey)}
              className="rounded-[3px] border border-line-strong bg-surface px-1.5 py-0.5 text-[11px] text-ink"
            >
              <option value="member">Member</option>
              <option value="relationship_manager">Relationship manager</option>
              <option value="org_admin">Org admin</option>
              <option value="platform_admin">Platform ops</option>
            </select>
          </div>
        )}

        <main
          key={resetVersion}
          id="workspace-main"
          className={clsx(
            'mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8',
            showMobileNav && 'pb-28 lg:pb-8',
          )}
        >
          {children}
        </main>
      </div>

      {/* Mobile quick navigation for the individual workbench */}
      {showMobileNav && (
        <nav
          aria-label="Mobile workspace navigation"
          className="mobile-bottom-nav fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 px-2 pt-1.5 shadow-[0_-8px_24px_-16px_rgba(37,22,31,0.35)] backdrop-blur-xl lg:hidden"
        >
          <div className={clsx('mx-auto grid max-w-md', isExternal ? 'grid-cols-3' : 'grid-cols-5')}>
            {(isExternal
              ? [
                  { to: '/app/introductions', label: 'Intros', icon: Handshake },
                  { to: '/app/privacy', label: 'Privacy', icon: Lock },
                ]
              : [
                  { to: '/app/home', label: 'Home', icon: Home },
                  { to: '/app/discover', label: 'Discover', icon: Compass },
                  { to: '/app/introductions', label: 'Intros', icon: Handshake },
                  { to: '/app/matches', label: 'Matches', icon: Sparkles },
                ]).map((item) => {
              const Icon = item.icon;
              const active = pathname === item.to || pathname.startsWith(`${item.to}/`);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={active ? 'page' : undefined}
                  className={clsx(
                    'flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-[6px] text-[10px] font-medium transition-colors',
                    active ? 'text-accent' : 'text-ink-muted hover:text-ink',
                  )}
                >
                  <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-[6px] text-[10px] font-medium text-ink-muted transition-colors hover:text-ink cursor-pointer"
            >
              <Menu className="h-[18px] w-[18px]" aria-hidden="true" />
              <span>Menu</span>
            </button>
          </div>
        </nav>
      )}

      {!isExternal && (
        <CommandPalette
          open={paletteOpen}
          onOpen={() => setPaletteOpen(true)}
          onClose={() => setPaletteOpen(false)}
          shortcutsOpen={shortcutsOpen}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onCloseShortcuts={() => setShortcutsOpen(false)}
          isOrgAdmin={Boolean(isOrgAdmin)}
          planTier={planTier}
          canManageBilling={canBill}
        />
      )}
    </div>
  );
}
