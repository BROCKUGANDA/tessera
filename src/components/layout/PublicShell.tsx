import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowUpRight, Mail, Menu, X } from 'lucide-react';
import { TesseraMark } from '../brand/TesseraMark';
import { Button } from '../ui';
import { useAuth } from '../../lib/auth';
import { dashboardPathForRole, workspaceEntryLabel } from '../../lib/dashboard';
import { founderContactEmail } from '../../seo/site';

const PRIMARY_NAV = [
  { to: '/product', label: 'Product' },
  { to: '/how-it-works', label: 'How It Works' },
  { to: '/trust', label: 'Trust' },
  { to: '/pricing', label: 'Pricing' },
];

const MOBILE_SECONDARY_NAV = [
  { to: '/for-investors', label: 'For Investors' },
  { to: '/for-founders', label: 'For Founders' },
  { to: '/for-enterprise', label: 'For Enterprise' },
  { to: '/for-communities', label: 'For Communities' },
  { to: '/request-demo', label: 'Enterprise Briefing' },
  { to: '/contact', label: 'Contact' },
];

const FOOTER_COLUMNS = [
  {
    heading: 'Platform',
    links: [
      { to: '/product', label: 'Overview' },
      { to: '/how-it-works', label: 'How It Works' },
      { to: '/integrations', label: 'Integrations' },
      { to: '/pricing', label: 'Pricing' },
      { to: '/changelog', label: 'Changelog' },
    ],
  },
  {
    heading: 'Audiences',
    links: [
      { to: '/for-investors', label: 'For Investors' },
      { to: '/for-founders', label: 'For Founders' },
      { to: '/for-enterprise', label: 'For Enterprise' },
      { to: '/for-communities', label: 'For Communities' },
      { to: '/for-talent', label: 'For Talent & Advisors' },
    ],
  },
  {
    heading: 'Governance',
    links: [
      { to: '/trust', label: 'Trust & Privacy' },
      { to: '/security', label: 'Security Architecture' },
      { to: '/security/whitepaper', label: 'Security Whitepaper' },
      { to: '/privacy', label: 'Privacy Notice' },
      { to: '/terms', label: 'Terms of Service' },
      { to: '/refund-policy', label: 'No-Refund Policy' },
      { to: '/cookies', label: 'Cookie Policy' },
      { to: '/status', label: 'System Status' },
    ],
  },
  {
    heading: 'Company',
    links: [
      { to: '/about', label: 'About Tessera' },
      { to: '/request-demo', label: 'Enterprise Briefing' },
      { to: '/contact', label: 'Contact' },
      { to: '/auth/sign-in', label: 'Sign In' },
    ],
  },
];

declare const __BUILD_YEAR__: number;

/**
 * The footer year is a build-time constant shared by the SSR and browser
 * bundles rather than `new Date()`: a browser can be in a different calendar
 * year than the SSR runtime, which would make the initial text node disagree.
 * The fallback only applies when tests import this module without Vite's
 * define transform.
 */
const COPYRIGHT_YEAR =
  typeof __BUILD_YEAR__ === 'number' && Number.isFinite(__BUILD_YEAR__)
    ? __BUILD_YEAR__
    : new Date().getUTCFullYear();

export function PublicShell({
  children,
  tone = 'dark',
}: {
  children: ReactNode;
  tone?: 'dark' | 'light';
}) {
  const { pathname } = useLocation();
  const { me } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  // The auth-dependent entry label only switches after hydration. SSR and the first
  // client render always agree on the signed-out label, so a fast `/api/v1/me`
  // response can never change the header/footer before hydration completes.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setHydrated(true);
  }, []);
  const signedIn = hydrated ? me : null;
  const entryPath = signedIn ? dashboardPathForRole(signedIn.actor.role, signedIn.actor.platformRole) : '/auth/sign-in';
  const entryLabel = signedIn ? workspaceEntryLabel(signedIn.actor.role, signedIn.actor.platformRole) : 'Enter Workspace';

  useEffect(() => {
    setMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const isDarkHeader = tone === 'dark';

  return (
    <div className="force-light flex min-h-screen flex-col bg-salon-aubergine text-salon-ivory">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>

      {/* Strict 1-row, 3-zone top bar */}
      <header
        className={clsx(
          'sticky top-0 z-40 border-b backdrop-blur-xl',
          isDarkHeader
            ? 'border-salon-ivory/10 bg-salon-aubergine/92 text-salon-ivory'
            : 'border-line bg-salon-ivory/95 text-ink',
        )}
      >
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-4 px-4 sm:gap-8 sm:px-6 lg:px-8">
          <Link to="/" className="shrink-0 whitespace-nowrap focus-visible:rounded-[3px]" aria-label="Tessera home">
            <TesseraMark tone={isDarkHeader ? 'light' : 'dark'} size="md" />
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-7 md:flex">
            {PRIMARY_NAV.map((item) => {
              const active = pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={active ? 'page' : undefined}
                  className={clsx(
                    'relative whitespace-nowrap shrink-0 py-1 text-sm transition-colors after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-left after:scale-x-0 after:transition-transform hover:after:scale-x-100',
                    isDarkHeader
                      ? active
                        ? 'font-medium text-salon-gold after:scale-x-100 after:bg-salon-gold'
                        : 'text-salon-blush after:bg-salon-gold hover:text-salon-ivory'
                      : active
                        ? 'font-medium text-accent after:scale-x-100 after:bg-accent'
                        : 'text-ink-secondary after:bg-accent hover:text-ink',
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <Link to={entryPath} className="hidden sm:inline-flex">
              <Button variant={isDarkHeader ? 'champagne' : 'primary'} size="sm" className="ui-tap">
                {entryLabel}
              </Button>
            </Link>
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={menuOpen}
              aria-controls="mobile-site-menu"
              className={clsx(
                'inline-flex h-11 w-11 items-center justify-center rounded-[6px] border transition-colors md:hidden cursor-pointer',
                isDarkHeader
                  ? 'border-salon-ivory/15 bg-salon-ivory/5 text-salon-ivory hover:bg-salon-ivory/10'
                  : 'border-line bg-surface text-ink hover:bg-surface-muted',
              )}
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {/* Mobile menu — full-height drawer under the bar */}
        {menuOpen && (
          <>
            <button
              type="button"
              aria-label="Close navigation menu"
              onClick={() => setMenuOpen(false)}
              className="fixed inset-x-0 bottom-0 top-16 z-30 bg-[#140B10]/55 backdrop-blur-[2px] md:hidden"
            />
            <div
              id="mobile-site-menu"
              className="absolute inset-x-0 top-full z-40 max-h-[calc(100dvh-4rem)] overflow-y-auto border-t border-salon-ivory/10 bg-[#1D1118] px-5 pb-7 pt-5 text-salon-ivory shadow-2xl md:hidden"
            >
              <nav aria-label="Mobile primary" className="flex flex-col">
                {PRIMARY_NAV.map((item) => {
                  const active = pathname === item.to;
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      aria-current={active ? 'page' : undefined}
                      className={clsx(
                        'flex min-h-12 items-center justify-between border-b border-salon-ivory/10 py-3 text-lg transition-colors',
                        active ? 'text-salon-gold' : 'text-salon-ivory hover:text-salon-gold',
                      )}
                    >
                      <span>{item.label}</span>
                      <ArrowUpRight className="h-4 w-4 opacity-60" aria-hidden="true" />
                    </Link>
                  );
                })}
              </nav>
              <div className="mt-5 grid grid-cols-2 gap-x-4 gap-y-1">
                {MOBILE_SECONDARY_NAV.map((item) => (
                  <Link
                    key={item.to}
                    to={item.to}
                    className="flex min-h-11 items-center text-sm text-salon-blush/85 transition-colors hover:text-salon-gold"
                  >
                    {item.label}
                  </Link>
                ))}
              </div>
              <div className="mt-5 space-y-3 border-t border-salon-ivory/10 pt-5">
                <a
                  href={`mailto:${founderContactEmail()}`}
                  className="flex items-center gap-2 text-sm text-salon-blush/85 hover:text-salon-gold"
                >
                  <Mail className="h-4 w-4 text-salon-gold" aria-hidden="true" />
                  <span>{founderContactEmail()}</span>
                </a>
                <Link to={entryPath} className="block">
                  <Button variant="champagne" className="w-full" size="lg">
                    {entryLabel}
                  </Button>
                </Link>
              </div>
            </div>
          </>
        )}
      </header>

      <main id="main-content" className="flex-1">
        {children}
      </main>

      <footer className="border-t border-salon-ivory/12 bg-[#1A0F15] text-salon-blush">
        <div className="mx-auto max-w-[1200px] px-6 py-16 lg:px-8">
          <div className="grid gap-12 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-4">
              <TesseraMark tone="light" size="md" />
              <p className="max-w-xs text-sm leading-relaxed text-salon-blush/85">
                Discover privately. Evaluate intelligently. Request permission. Connect mutually.
              </p>
              <p className="text-xs text-salon-blush/65">
                An independent venture by AI Azimara.
              </p>
              <a
                href={`mailto:${founderContactEmail()}`}
                className="inline-flex items-center gap-2 text-sm text-salon-gold transition-colors hover:text-salon-ivory"
              >
                <Mail className="h-4 w-4" aria-hidden="true" />
                <span>{founderContactEmail()}</span>
              </a>
            </div>
            <div className="grid grid-cols-2 gap-8 sm:grid-cols-4 lg:col-span-8">
              {FOOTER_COLUMNS.map((col) => (
                <div key={col.heading} className="space-y-3">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-salon-gold">
                    {col.heading}
                  </h2>
                  <ul className="space-y-2 text-sm">
                    {col.links.map((link) => (
                      <li key={link.to}>
                        <Link
                          to={link.to === '/auth/sign-in' && signedIn ? entryPath : link.to}
                          className="text-salon-blush/80 transition-colors hover:text-salon-ivory"
                        >
                          {link.to === '/auth/sign-in' && signedIn ? entryLabel : link.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-14 flex flex-col gap-3 border-t border-salon-ivory/10 pt-6 text-xs text-salon-blush/60 sm:flex-row sm:items-center sm:justify-between">
            <p>© {COPYRIGHT_YEAR} Tessera · AI Azimara. All rights reserved.</p>
            <p>Mutual-consent architecture · Zero unconsented disclosure</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
