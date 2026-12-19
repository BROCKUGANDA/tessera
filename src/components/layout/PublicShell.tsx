import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { Menu, X } from 'lucide-react';
import { TesseraMark } from '../brand/TesseraMark';
import { Button } from '../ui';
import { useAuth } from '../../lib/auth';

const PRIMARY_NAV = [
  { to: '/product', label: 'Product' },
  { to: '/how-it-works', label: 'How It Works' },
  { to: '/trust', label: 'Trust' },
  { to: '/pricing', label: 'Pricing' },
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
      { to: '/privacy', label: 'Privacy Notice' },
      { to: '/terms', label: 'Terms of Service' },
      { to: '/status', label: 'System Status' },
    ],
  },
  {
    heading: 'Company',
    links: [
      { to: '/about', label: 'About Tessera' },
      { to: '/request-demo', label: 'Request a Demo' },
      { to: '/contact', label: 'Contact' },
      { to: '/auth/sign-in', label: 'Sign In' },
    ],
  },
];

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

  useEffect(() => {
    setMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname]);

  const isDarkHeader = tone === 'dark';

  return (
    <div className="force-light flex min-h-screen flex-col bg-salon-aubergine text-salon-ivory">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>

      {/* Strict 1-row, 3-zone top bar */}
      <header
        className={clsx(
          'sticky top-0 z-40 border-b backdrop-blur-md',
          isDarkHeader
            ? 'border-salon-ivory/10 bg-salon-aubergine/92 text-salon-ivory'
            : 'border-line bg-salon-ivory/95 text-ink',
        )}
      >
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-8 px-6 lg:px-8">
          <Link to="/" className="shrink-0 whitespace-nowrap focus-visible:rounded-[3px]" aria-label="Tessera home">
            <TesseraMark tone={isDarkHeader ? 'light' : 'dark'} size="md" />
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-8 md:flex">
            {PRIMARY_NAV.map((item) => {
              const active = pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={clsx(
                    'whitespace-nowrap shrink-0 text-sm transition-colors',
                    isDarkHeader
                      ? active
                        ? 'font-medium text-salon-gold'
                        : 'text-salon-blush hover:text-salon-ivory'
                      : active
                        ? 'font-medium text-accent'
                        : 'text-ink-secondary hover:text-ink',
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <Link to={me ? '/app/home' : '/auth/sign-in'} className="hidden sm:inline-flex">
              <Button variant={isDarkHeader ? 'champagne' : 'primary'} size="sm">
                {me ? 'Open Workspace' : 'Enter Workspace'}
              </Button>
            </Link>
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={menuOpen}
              className="inline-flex h-10 w-10 items-center justify-center rounded-[4px] md:hidden cursor-pointer"
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {/* Mobile menu */}
        {menuOpen && (
          <div className="border-t border-salon-ivory/12 bg-salon-aubergine px-6 py-5 md:hidden">
            <nav aria-label="Mobile primary" className="flex flex-col gap-3">
              {PRIMARY_NAV.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  className="py-1.5 text-base text-salon-ivory hover:text-salon-gold"
                >
                  {item.label}
                </Link>
              ))}
              <Link to={me ? '/app/home' : '/auth/sign-in'} className="mt-2">
                <Button variant="champagne" className="w-full">
                  {me ? 'Open Workspace' : 'Enter Workspace'}
                </Button>
              </Link>
            </nav>
          </div>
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
                        <Link to={link.to} className="text-salon-blush/80 transition-colors hover:text-salon-ivory">
                          {link.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-14 flex flex-col gap-3 border-t border-salon-ivory/10 pt-6 text-xs text-salon-blush/60 sm:flex-row sm:items-center sm:justify-between">
            <p>© {new Date().getFullYear()} Tessera · AI Azimara. All rights reserved.</p>
            <p>Mutual-consent architecture · Zero unconsented disclosure</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
