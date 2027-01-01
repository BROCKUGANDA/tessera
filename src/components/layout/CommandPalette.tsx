import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  BarChart3,
  Bot,
  Briefcase,
  Building2,
  Calendar,
  CheckSquare,
  Code2,
  Compass,
  CreditCard,
  FileText,
  Gift,
  Handshake,
  Home,
  Lock,
  Network,
  Plug,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Target,
  User,
  Users,
  Wine,
} from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import { planFeatureAvailable, type PlanFeature } from '../../domain/entitlements';
import { Dialog } from '../ui';

interface RouteItem {
  label: string;
  section: string;
  to: string;
  keywords: string;
  shortcut?: string;
  adminOnly?: boolean;
  feature?: PlanFeature;
  icon: typeof Home;
}

const ROUTES: RouteItem[] = [
  { label: 'Command Center', section: 'Workspace', to: '/app/home', keywords: 'home dashboard overview', shortcut: 'G H', icon: Home },
  { label: 'Intentions & Offers', section: 'Workspace', to: '/app/intentions', keywords: 'intent offer mandate goal', shortcut: 'G I', icon: Target },
  { label: 'Discover', section: 'Workspace', to: '/app/discover', keywords: 'search find browse lenses', shortcut: 'G D', icon: Compass },
  { label: 'Matches', section: 'Workspace', to: '/app/matches', keywords: 'recommendations signals score', shortcut: 'G M', icon: Sparkles },
  { label: 'Network Orbit', section: 'Workspace', to: '/app/network', keywords: 'graph contacts connections', shortcut: 'G N', icon: Network },
  { label: 'Introductions', section: 'Workspace', to: '/app/introductions', keywords: 'proposals rooms consent blind', shortcut: 'G B', icon: Handshake },
  { label: 'Relationships', section: 'Workspace', to: '/app/relationships', keywords: 'ledger notes health warm', icon: Users },
  { label: 'Opportunities', section: 'Workspace', to: '/app/opportunities', keywords: 'pipeline deals follow-through', icon: Briefcase },
  { label: 'Portfolios & Coverage', section: 'Workspace', to: '/app/portfolios', keywords: 'portfolio coverage segments relationship manager gaps', icon: Briefcase },
  { label: 'Agent Control', section: 'Workspace', to: '/app/agent', keywords: 'agents memory autonomy a2a mcp', icon: Bot },
  { label: 'Integrations & Imports', section: 'Workspace', to: '/app/integrations', keywords: 'csv vcard oauth gmail slack crm', icon: Plug },
  { label: 'Analytics', section: 'Workspace', to: '/app/analytics', keywords: 'metrics conversion charts', icon: BarChart3 },
  { label: 'Privacy Center', section: 'Workspace', to: '/app/privacy', keywords: 'consent visibility export blocks', icon: Lock },
  { label: 'Templates & Playbooks', section: 'Workflows', to: '/app/templates', keywords: 'drafts scripts ai writer copy', shortcut: 'G T', icon: FileText },
  { label: 'Meetings & Scheduling', section: 'Workflows', to: '/app/meetings', keywords: 'calendar ics prep dossier', shortcut: 'G C', icon: Calendar },
  { label: 'Follow-Up Tasks', section: 'Workflows', to: '/app/tasks', keywords: 'todo reminders overdue saved views', shortcut: 'G K', icon: CheckSquare },
  { label: 'Curated Salons & Events', section: 'Workflows', to: '/app/events', keywords: 'dinners roundtables rsvp summit', shortcut: 'G E', feature: 'curatedSalonsReferrals', icon: Wine },
  { label: 'Endorsements & Referrals', section: 'Workflows', to: '/app/referrals', keywords: 'invite link reputation connector', shortcut: 'G R', feature: 'curatedSalonsReferrals', icon: Gift },
  { label: 'Profile', section: 'Account', to: '/app/profile', keywords: 'bio identity', icon: User },
  { label: 'Settings', section: 'Account', to: '/app/settings', keywords: 'theme dark sessions notifications', icon: Settings },
  { label: 'Organization Overview', section: 'Organization', to: '/org/overview', keywords: 'admin tenant checklist', adminOnly: true, icon: Building2 },
  { label: 'Members & Invitations', section: 'Organization', to: '/org/members', keywords: 'team invite roles users', adminOnly: true, icon: Users },
  { label: 'Governance Policies', section: 'Organization', to: '/org/policies', keywords: 'retention autonomy suppression', adminOnly: true, icon: Shield },
  { label: 'Audit Ledger', section: 'Organization', to: '/org/audit', keywords: 'hash chain verify logs export', adminOnly: true, icon: Activity },
  { label: 'Billing & Paystack', section: 'Organization', to: '/org/billing', keywords: 'subscription invoices card', adminOnly: true, icon: Briefcase },
  { label: 'Paystack Checkout Studio', section: 'Organization', to: '/org/checkout', keywords: 'upgrade plan pay promo currency', shortcut: 'G P', adminOnly: true, icon: CreditCard },
  { label: 'Security, SSO & SCIM', section: 'Organization', to: '/org/security', keywords: 'saml oidc domain dns directory', adminOnly: true, icon: Lock },
  { label: 'Compliance Workbench', section: 'Organization', to: '/org/compliance', keywords: 'soc2 iso gdpr ndpr dpa dsar', adminOnly: true, feature: 'complianceWorkbench', icon: ShieldCheck },
  { label: 'Developer Console', section: 'Organization', to: '/org/developers', keywords: 'api keys webhooks hmac signing', adminOnly: true, feature: 'apiKeysWebhooks', icon: Code2 },
];

const CHORD_MAP: Record<string, string> = {
  h: '/app/home',
  i: '/app/intentions',
  d: '/app/discover',
  m: '/app/matches',
  n: '/app/network',
  b: '/app/introductions',
  t: '/app/templates',
  c: '/app/meetings',
  k: '/app/tasks',
  e: '/app/events',
  r: '/app/referrals',
  p: '/org/checkout',
};

interface SearchResults {
  intents: Array<{ id: string; title: string; category: string; status: string }>;
  people: Array<{ id: string; fullName: string; title: string; industry: string }>;
  introductions: Array<{ id: string; title: string; anonymizedHeadline: string; state: string }>;
  opportunities: Array<{ id: string; title: string; stage: string; counterpartyLabel: string }>;
  templates: Array<{ id: string; title: string; category: string }>;
}

const EMPTY_RESULTS: SearchResults = {
  intents: [],
  people: [],
  introductions: [],
  opportunities: [],
  templates: [],
};

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

export function CommandPalette({
  open,
  onOpen,
  onClose,
  shortcutsOpen,
  onOpenShortcuts,
  onCloseShortcuts,
  isOrgAdmin,
  planTier,
  canManageBilling = false,
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  shortcutsOpen: boolean;
  onOpenShortcuts: () => void;
  onCloseShortcuts: () => void;
  isOrgAdmin: boolean;
  planTier?: string;
  canManageBilling?: boolean;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResults>(EMPTY_RESULTS);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const chordTimerRef = useRef<number | null>(null);
  const awaitingChordRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (open) onClose();
        else onOpen();
        return;
      }
      if (open || shortcutsOpen) {
        if (e.key === 'Escape') {
          onClose();
          onCloseShortcuts();
        }
        return;
      }
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === '?') {
        e.preventDefault();
        onOpenShortcuts();
        return;
      }

      const key = e.key.toLowerCase();
      if (awaitingChordRef.current) {
        awaitingChordRef.current = false;
        if (chordTimerRef.current) window.clearTimeout(chordTimerRef.current);
        const dest = CHORD_MAP[key];
        if (dest) {
          if (dest === '/org/checkout' && !(isOrgAdmin || canManageBilling)) return;
          if (dest.startsWith('/org') && dest !== '/org/checkout' && !isOrgAdmin) return;
          e.preventDefault();
          navigate(dest);
        }
        return;
      }

      if (key === 'g') {
        awaitingChordRef.current = true;
        if (chordTimerRef.current) window.clearTimeout(chordTimerRef.current);
        chordTimerRef.current = window.setTimeout(() => {
          awaitingChordRef.current = false;
        }, 800);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (chordTimerRef.current) window.clearTimeout(chordTimerRef.current);
    };
  }, [open, shortcutsOpen, onOpen, onClose, onOpenShortcuts, onCloseShortcuts, navigate, isOrgAdmin, canManageBilling]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setResults(EMPTY_RESULTS);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!open || trimmed.length < 2) {
      setResults(EMPTY_RESULTS);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiJson<SearchResults>(`/api/v1/search?q=${encodeURIComponent(trimmed)}`);
        if (!cancelled) setResults(res);
      } catch (err) {
        console.error('[Tessera] command palette search failed:', err);
        if (!cancelled) setResults(EMPTY_RESULTS);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, open]);

  const filteredRoutes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ROUTES.filter((r) => !r.adminOnly || isOrgAdmin)
      .filter((r) => !r.feature || planFeatureAvailable(planTier, r.feature))
      .filter((r) => !q || `${r.label} ${r.section} ${r.keywords}`.toLowerCase().includes(q))
      .slice(0, q ? 8 : 12);
  }, [query, isOrgAdmin, planTier]);

  const totalLive =
    results.intents.length +
    results.people.length +
    results.introductions.length +
    results.opportunities.length +
    results.templates.length;

  const jump = (to: string) => {
    onClose();
    navigate(to);
  };

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-[#140B10]/65 px-4 pt-[12vh] backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Workspace command palette"
          onClick={onClose}
        >
          <div
            className="w-full max-w-xl overflow-hidden rounded-[6px] border border-line-strong bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-line px-4 py-3">
              <Search className="h-4 w-4 shrink-0 text-ink-muted" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Jump to a room, search intentions, people, templates…"
                aria-label="Workspace command palette search"
                className="w-full bg-transparent text-sm text-ink placeholder:text-ink-muted"
              />
              <kbd className="rounded-[3px] border border-line bg-surface-muted px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                ESC
              </kbd>
            </div>

            <div className="max-h-[60vh] overflow-y-auto divide-y divide-line">
              {filteredRoutes.length > 0 && (
                <div className="p-2">
                  <p className="px-2.5 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
                    Navigation
                  </p>
                  {filteredRoutes.map((r) => {
                    const Icon = r.icon;
                    return (
                      <button
                        key={r.to}
                        type="button"
                        onClick={() => jump(r.to)}
                        className="flex w-full items-center justify-between gap-3 rounded-[4px] px-2.5 py-2 text-left text-xs text-ink hover:bg-surface-muted cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Icon className="h-3.5 w-3.5 shrink-0 text-warm" />
                          <span className="truncate font-medium">{r.label}</span>
                          <span className="text-[11px] text-ink-muted">{r.section}</span>
                        </span>
                        {r.shortcut ? (
                          <kbd className="font-mono text-[10px] text-ink-muted">{r.shortcut}</kbd>
                        ) : (
                          <ArrowRight className="h-3 w-3 text-ink-muted" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {query.trim().length >= 2 && (
                <div className="p-2 space-y-2">
                  <p className="px-2.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
                    {searching ? 'Searching workspace…' : `Records (${totalLive})`}
                  </p>

                  {!searching && totalLive === 0 && (
                    <p className="px-2.5 py-3 text-xs text-ink-muted">
                      No matching workspace records for “{query.trim()}”.
                    </p>
                  )}

                  {results.intents.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => jump(`/app/intentions/${item.id}`)}
                      className="flex w-full items-center justify-between gap-3 rounded-[4px] px-2.5 py-2 text-left text-xs hover:bg-surface-muted cursor-pointer"
                    >
                      <span className="truncate text-ink">{item.title}</span>
                      <span className="shrink-0 font-mono text-[10px] text-ink-muted">Intent · {item.category}</span>
                    </button>
                  ))}

                  {results.people.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => jump(item.id ? `/app/network/${encodeURIComponent(item.id)}` : '/app/network')}
                      className="flex w-full items-center justify-between gap-3 rounded-[4px] px-2.5 py-2 text-left text-xs hover:bg-surface-muted cursor-pointer"
                    >
                      <span className="truncate text-ink">
                        {item.fullName} <span className="text-ink-muted">· {item.title}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-ink-muted">Person</span>
                    </button>
                  ))}

                  {results.introductions.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => jump(`/app/introductions/${item.id}`)}
                      className="flex w-full items-center justify-between gap-3 rounded-[4px] px-2.5 py-2 text-left text-xs hover:bg-surface-muted cursor-pointer"
                    >
                      <span className="truncate text-ink">{item.anonymizedHeadline || item.title}</span>
                      <span className="shrink-0 font-mono text-[10px] text-ink-muted">Intro</span>
                    </button>
                  ))}

                  {results.opportunities.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => jump(item.id ? `/app/opportunities/${encodeURIComponent(item.id)}` : '/app/opportunities')}
                      className="flex w-full items-center justify-between gap-3 rounded-[4px] px-2.5 py-2 text-left text-xs hover:bg-surface-muted cursor-pointer"
                    >
                      <span className="truncate text-ink">{item.title}</span>
                      <span className="shrink-0 font-mono text-[10px] text-ink-muted">Opportunity</span>
                    </button>
                  ))}

                  {results.templates.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => jump('/app/templates')}
                      className="flex w-full items-center justify-between gap-3 rounded-[4px] px-2.5 py-2 text-left text-xs hover:bg-surface-muted cursor-pointer"
                    >
                      <span className="truncate text-ink">{item.title}</span>
                      <span className="shrink-0 font-mono text-[10px] text-ink-muted">Template</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-line bg-surface-muted/50 px-4 py-2 text-[11px] text-ink-muted">
              <span>Results respect your visibility boundaries & private-agent scopes.</span>
              <span className="font-mono">Press ? for shortcuts</span>
            </div>
          </div>
        </div>
      )}

      <Dialog
        open={shortcutsOpen}
        onClose={onCloseShortcuts}
        title="Keyboard shortcuts"
        description="Press G followed by a destination key to jump anywhere inside Tessera."
      >
        <div className="grid gap-2 text-xs sm:grid-cols-2">
          {[
            ['⌘K / Ctrl+K', 'Open command palette'],
            ['?', 'Toggle shortcut guide'],
            ['G then H', 'Command Center'],
            ['G then I', 'Intentions & Offers'],
            ['G then D', 'Discover'],
            ['G then M', 'Matches'],
            ['G then N', 'Network Orbit'],
            ['G then B', 'Introductions'],
            ['G then T', 'Templates & Playbooks'],
            ['G then C', 'Meetings & Scheduling'],
            ['G then K', 'Follow-Up Tasks'],
            ['G then E', 'Curated Salons'],
            ['G then R', 'Referrals & Endorsements'],
            ...(isOrgAdmin ? [['G then P', 'Paystack Checkout']] : []),
          ].map(([keys, desc]) => (
            <div key={keys} className="flex items-center justify-between gap-3 border-b border-line py-2">
              <span className="text-ink-secondary">{desc}</span>
              <kbd className="rounded-[3px] border border-line bg-surface-muted px-1.5 py-0.5 font-mono text-[10px] text-ink">
                {keys}
              </kbd>
            </div>
          ))}
        </div>
      </Dialog>
    </>
  );
}
