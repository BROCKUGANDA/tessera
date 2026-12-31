import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { PublicShell } from '../../components/layout/PublicShell';
import { Button, Skeleton, StatusLine } from '../../components/ui';

interface StatusComponent {
  name: string;
  status: 'operational' | 'degraded' | 'optional_unconfigured';
  detail: string;
}

interface StatusPayload {
  overall: 'operational' | 'degraded';
  timestamp: string;
  uptimeSeconds: number;
  region: string;
  components: StatusComponent[];
}

function formatUptime(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs >= 24) return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m ${seconds % 60}s`;
}

export function StatusPage() {
  const [data, setData] = useState<StatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/public/status');
      if (!res.ok) throw new Error(`Status probe returned ${res.status}`);
      setData((await res.json()) as StatusPayload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach status probe.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const mapTone = (st: StatusComponent['status']): 'ok' | 'warn' | 'danger' =>
    st === 'operational' ? 'ok' : st === 'optional_unconfigured' ? 'warn' : 'danger';

  const mapLabel = (st: StatusComponent['status']): string =>
    st === 'operational' ? 'Operational' : st === 'optional_unconfigured' ? 'Optional · not configured' : 'Degraded';

  return (
    <PublicShell>
      <section className="salon-grain border-b border-salon-ivory/10 py-16 text-salon-ivory">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-end justify-between gap-6 px-6 lg:px-8">
          <div className="max-w-2xl space-y-4">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-salon-gold">
              System Status
            </p>
            <h1 className="font-display text-3xl font-normal leading-[1.12] sm:text-5xl">
              Live platform availability.
            </h1>
            <p className="text-sm leading-relaxed text-salon-blush">
              Real-time probe against Tessera core services and PostgreSQL. Optional external
              processors are marked candidly when their deployment credentials are absent.
            </p>
          </div>
          <Button variant="outline-light" size="sm" loading={loading} onClick={load}>
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh probe</span>
          </Button>
        </div>
      </section>

      <section className="bg-salon-ivory py-16 text-[#211B1D]">
        <div className="mx-auto max-w-[920px] space-y-8 px-6 lg:px-8">
          {error && (
            <div role="alert" className="rounded-[6px] border border-[#8A2937]/30 bg-white p-5 text-sm text-[#8A2937]">
              {error}
            </div>
          )}

          {loading || !data ? (
            <Skeleton className="h-64 w-full" />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-[6px] border border-[#DFD2C5] bg-white p-6">
                <div className="space-y-1">
                  <StatusLine
                    tone={data.overall === 'operational' ? 'ok' : 'danger'}
                    label={data.overall === 'operational' ? 'All core systems operational' : 'Core service degraded'}
                  />
                  <p className="font-mono text-xs text-[#614E53]">
                    Last checked: {new Date(data.timestamp).toLocaleString()}
                  </p>
                </div>
                <div className="flex gap-6 font-mono text-xs text-[#4E3D41]">
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.1em] text-[#614E53]">Region</p>
                    <p className="font-medium text-[#211B1D]">{data.region}</p>
                  </div>
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.1em] text-[#614E53]">Process uptime</p>
                    <p className="font-medium tabular-nums text-[#211B1D]">{formatUptime(data.uptimeSeconds)}</p>
                  </div>
                </div>
              </div>

              <div className="divide-y divide-[#DFD2C5] rounded-[6px] border border-[#DFD2C5] bg-white">
                {data.components.map((c) => (
                  <div key={c.name} className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
                    <div>
                      <p className="text-sm font-medium text-[#211B1D]">{c.name}</p>
                      <p className="text-xs text-[#614E53]">{c.detail}</p>
                    </div>
                    <StatusLine tone={mapTone(c.status)} label={mapLabel(c.status)} />
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </section>
    </PublicShell>
  );
}

export function ChangelogPage() {
  const releases = [
    {
      version: 'v2.0',
      date: 'December 2026',
      title: 'Paystack Billing, Enterprise Federation & Workflow Hubs',
      items: [
        'Custom Paystack checkout studio with four tiers, monthly/annual 20% toggle, seven currencies (NGN, USD, GHS, KES, ZAR settled directly; GBP/EUR indicative), extra seats, modular add-ons, promo codes, proration credit preview, and printable invoice receipts.',
        'Server-side Paystack transaction initialization, verification, raw-body HMAC-SHA512 webhook processing, and an isolated sandbox checkout flow.',
        'Tessera first-party email/password authentication with live password strength checks, email verification, password recovery cooldown, MFA/TOTP and WebAuthn passkeys.',
        'Tokenized workspace invitations with safe public preview links, member role/status management, and an organization readiness checklist.',
        'Enterprise SAML 2.0 / OIDC SSO policy editor, downloadable SP Metadata XML, DNS TXT domain verification tracker, and working tenant-scoped SCIM 2.0 directory endpoint (/api/scim/v2/Users).',
        'Compliance & Trust Center self-assessment workbench tracking 18 controls across SOC 2, ISO 27001, GDPR, and NDPR (with no false third-party certification claims), subprocessor registry, DPA/DSAR intake, and CSV/JSON questionnaire exports.',
        'Developer Console with copy-once read-only API keys (X-API-Key), HTTPS-only outbound webhooks with HMAC-SHA256 signing secrets, secret rotation, test pings, and delivery logs.',
        'Five new workflow hubs: Templates & Playbooks (with AI Draft Writer), Meetings & Scheduling (.ics export & AI Prep Dossier), Follow-Up Tasks (with saved filter views), Curated Salons & Events (RSVP, blind-match toggle, 1-click event intent), and Endorsements & Referrals.',
        'Global Command Palette (⌘K / Ctrl+K) with live scoped search, G-chord keyboard navigation, relationship health scores & private touchpoint notes, and CSV/vCard contact import with dry-run deduplication and formula-safe CSV exports.',
      ],
    },
    {
      version: 'v1.0',
      date: 'Initial Release',
      title: 'Core Mutual-Consent Platform',
      items: [
        'Deterministic 18-state version-locked introduction coordinator with atomic simultaneous reveal and separate post-reveal contact sharing.',
        'Five-tier field visibility model including hard exclusions and “Never use for matching.”',
        'Seven-signal explainable matching engine, multi-mode discovery, and interactive concentric Relationship Orbit.',
        'Eight specialized agents capped at Autonomy Level 3, six-tier memory inspector, allowlisted A2A gateway, and MCP tool explorer.',
        'Multi-tenant PostgreSQL schema, SHA-256 hash-chained audit ledger, role-based administration, and private-by-default tenancy.',
      ],
    },
  ];

  return (
    <PublicShell>
      <section className="salon-grain border-b border-salon-ivory/10 py-16 text-salon-ivory">
        <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
          <div className="max-w-2xl space-y-4">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-salon-gold">
              Changelog
            </p>
            <h1 className="font-display text-3xl font-normal leading-[1.12] sm:text-5xl">
              Platform release notes.
            </h1>
            <p className="text-sm leading-relaxed text-salon-blush">
              A clear log of architectural milestones, governance controls, and workflow expansions shipped in Tessera.
            </p>
          </div>
        </div>
      </section>

      <section className="bg-salon-ivory py-16 text-[#211B1D]">
        <div className="mx-auto max-w-[920px] space-y-12 px-6 lg:px-8">
          {releases.map((rel) => (
            <article key={rel.version} className="space-y-4 border-t border-[#CFC0B1] pt-8">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-display text-2xl font-normal text-[#211B1D]">{rel.title}</h2>
                <p className="font-mono text-xs text-[#8E623B]">
                  {rel.version} · {rel.date}
                </p>
              </div>
              <ul className="space-y-2.5 text-sm leading-relaxed text-[#4E3D41]">
                {rel.items.map((item, idx) => (
                  <li key={idx} className="flex gap-3">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#8E623B]" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
          <div className="border-t border-[#CFC0B1] pt-6">
            <Link to="/status" className="text-xs font-medium text-[#4B303B] underline">
              Inspect live system status →
            </Link>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}
