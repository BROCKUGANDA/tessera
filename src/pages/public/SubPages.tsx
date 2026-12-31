import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ShieldCheck } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import { PublicShell } from '../../components/layout/PublicShell';
import { ASSETS, EditorialImage } from '../../lib/assets.tsx';
import { TesseraMark } from '../../components/brand/TesseraMark';
import { Alert, Button, Field, Input, Select, Textarea } from '../../components/ui';
import { INTRODUCTION_STATES, formatStateLabel } from '../../domain/introductionStateMachine';
import { AUTONOMY_LEVEL_INFO, VISIBILITY_TIER_INFO } from '../../domain/policyEngine';
import {
  SUBPROCESSORS,
  planPriceMath,
  perSeatMonthlyUsd,
  formatCurrencyMinor,
  type BillingAddonDef,
  type BillingCycle,
  type CurrencyCode,
  type CurrencyDef,
  type PlanEntitlement,
  type PlanKey,
} from '../../domain/billingAndTools';
import { founderContactEmail } from '../../seo/site';
import { useInitialPublicCatalog } from '../../lib/publicCatalog';
import {
  PlanValueList,
  buildComparisonGroups,
  buildSharedBaselineText,
  planCtaLabel,
  planSignupHref,
} from '../../components/billing/PlanValueList';

function EditorialHero({
  eyebrow,
  title,
  subtitle,
  actionTo = '/auth/sign-in',
  actionLabel = 'Enter Workspace',
}: {
  eyebrow: string;
  title: string;
  subtitle: string;
  actionTo?: string;
  actionLabel?: string;
}) {
  return (
    <section className="salon-grain border-b border-salon-ivory/10 py-16 text-salon-ivory sm:py-22">
      <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
        <div className="max-w-3xl space-y-5">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-salon-gold">
            {eyebrow}
          </p>
          <h1 className="font-display text-3xl font-normal leading-[1.12] tracking-[-0.015em] sm:text-5xl">
            {title}
          </h1>
          <p className="max-w-2xl text-base leading-relaxed text-salon-blush">{subtitle}</p>
          <div className="pt-2">
            <Link to={actionTo}>
              <Button variant="champagne" size="md">
                <span>{actionLabel}</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

export function ProductPage() {
  const modules = [
    ['Command Center', 'Prioritized approval queue, active introduction rooms, standing objectives, and optional on-demand briefing summaries.'],
    ['Intent & Offer Engine', 'Capture what you seek and what you can offer. Optional AI structuring converts plain language into validated criteria with conflict checks.'],
    ['Multi-Mode Discovery', 'Search across intent-based, warm-path, internal network, federated A2A, event, serendipity, and reciprocal-offer lenses.'],
    ['Match Intelligence', 'Seven-signal explainable scoring with confidence bands, provenance tiers, freshness timestamps, and suppression feedback.'],
    ['Relationship Orbit', 'Interactive concentric graph across six perspectives (individual, org, team, opportunity, intro path, development) plus accessible table mode.'],
    ['Mutual Introduction Center', 'Blind proposals, independent version-locked approval, connector gates, atomic simultaneous reveal, and private introduction rooms.'],
    ['Agent Control Center', 'Eight specialized agents capped at Autonomy Level 3, granular tool scopes, six-tier memory inspector, A2A gateway, and MCP tool explorer.'],
    ['Enterprise & Platform Ops', 'Role-based organization governance, team boundaries, SHA-256 hash-chained audit verification, commercial plan entitlements, and aggregate platform health.'],
  ];

  return (
    <PublicShell>
      <EditorialHero
        eyebrow="Platform Overview"
        title="One disciplined system for private discovery and mutual introductions."
        subtitle="Tessera replaces fragmented spreadsheets, noisy social feeds, and intrusive inbox scrapers with a permissioned operating layer."
      />
      <section className="bg-salon-ivory py-20 text-[#211B1D]">
        <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
          <div className="grid gap-10 md:grid-cols-2">
            {modules.map(([name, desc], i) => (
              <div key={name} className="border-t border-[#CFC0B1] pt-5 space-y-2">
                <p className="font-mono text-xs text-[#8E623B]">0{i + 1}</p>
                <h2 className="text-lg font-semibold text-[#211B1D]">{name}</h2>
                <p className="text-sm leading-relaxed text-[#4E3D41]">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </PublicShell>
  );
}

export function HowItWorksPage() {
  return (
    <PublicShell>
      <EditorialHero
        eyebrow="How It Works"
        title="Eighteen states. Zero premature disclosure."
        subtitle="Every introduction moves through a deterministic, version-locked state machine enforced on the server inside PostgreSQL transactions."
      />
      <section className="bg-salon-ivory py-20 text-[#211B1D]">
        <div className="mx-auto max-w-[1200px] space-y-16 px-6 lg:px-8">
          <div className="grid gap-8 md:grid-cols-3">
            {[
              ['1. Declare boundaries first', 'Classify every profile field across five visibility tiers, including “Never use for matching.” Optional connectors are never required.'],
              ['2. Evaluate privately', 'Your personal agent scores eligible candidates using seven weighted signals while respecting blocks, exclusions, and colleague privacy.'],
              ['3. Review blind proposals', 'When overlap meets threshold, each party receives an anonymized summary—role, sector, region, and shared rationale only.'],
              ['4. Gate on connectors', 'Where a warm 2-hop intermediary is involved, the connector reviews and approves before the introduction can proceed.'],
              ['5. Atomic reveal', 'Only when every required party approves the exact proposal version does the server reveal agreed profiles simultaneously and open a room.'],
              ['6. Separate contact sharing', 'Direct email exchange remains off by default even after reveal. Each participant flips their own switch when ready.'],
            ].map(([h, p]) => (
              <div key={h} className="space-y-2 border-t border-[#CFC0B1] pt-4">
                <h2 className="text-base font-semibold text-[#211B1D]">{h}</h2>
                <p className="text-sm leading-relaxed text-[#4E3D41]">{p}</p>
              </div>
            ))}
          </div>

          <div className="space-y-4 border-t border-[#CFC0B1] pt-10">
            <h2 className="font-display text-2xl text-[#211B1D]">Complete lifecycle state machine</h2>
            <p className="max-w-2xl text-sm text-[#4E3D41]">
              Only states 10 through 12 expose counterparty names and titles. Declined, expired,
              withdrawn, and blocked proposals remain permanently sealed.
            </p>
            <div className="grid grid-cols-2 gap-3 pt-2 sm:grid-cols-3 lg:grid-cols-6">
              {INTRODUCTION_STATES.map((st, idx) => (
                <div key={st} className="rounded-[4px] border border-[#DFD2C5] bg-white p-3">
                  <p className="font-mono text-[10px] text-[#8E623B]">{String(idx + 1).padStart(2, '0')}</p>
                  <p className="mt-1 text-xs font-medium text-[#211B1D]">{formatStateLabel(st)}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}

const AUDIENCE_COPY: Record<
  string,
  { eyebrow: string; title: string; subtitle: string; points: Array<[string, string]> }
> = {
  investors: {
    eyebrow: 'For Investors & Funds',
    title: 'Surface high-conviction founders without exposing your pipeline.',
    subtitle: 'Coordinate thesis-aligned sourcing across partners while keeping personal relationships and confidential diligence notes private.',
    points: [
      ['Mandate-driven discovery', 'Encode sector, stage, geography, and check-size preferences as standing intentions that quietly evaluate new matches.'],
      ['Partner privacy preserved', 'Colleagues’ private contacts are never surfaced automatically; warm paths require explicit opt-in and connector consent.'],
      ['Diligence & co-investor routing', 'Request blind introductions to domain operators and complementary funds without broadcasting an active round.'],
    ],
  },
  founders: {
    eyebrow: 'For Founders & Executives',
    title: 'Meet the right partners, investors, and hires—never the wrong crowd.',
    subtitle: 'Replace hundred-email cold blasts with a handful of deeply aligned, mutually approved conversations each month.',
    points: [
      ['Selective availability', 'Declare exactly who you want to meet this quarter and cap weekly recommendations to protect focus.'],
      ['Safe rejection', 'Declining a blind proposal leaves both identities undisclosed and can optionally suppress future pairings.'],
      ['One-click context briefs', 'Once both sides approve, open a focused introduction room with shared overlap rationale and suggested agenda topics.'],
    ],
  },
  enterprise: {
    eyebrow: 'For Enterprise Teams',
    title: 'Institutional relationship intelligence with verifiable governance.',
    subtitle: 'Unify strategic partnerships, executive hiring, and account alliances under role-based policy enforcement and audit trails.',
    points: [
      ['Strict multi-tenant isolation', 'All records, memories, and proposals are scoped server-side to your organization with RBAC guards.'],
      ['Autonomy ceiling', 'Administrators cap agent autonomy between Levels 0 and 3 across the entire workspace.'],
      ['Enterprise readiness', 'Configurable retention periods, domain verification workflows, SSO/OIDC/SCIM setup tracks, and hash-chained audit logs.'],
    ],
  },
  communities: {
    eyebrow: 'For Private Communities',
    title: 'Curate introductions worthy of your members’ trust.',
    subtitle: 'Power member-to-member matching across investor guilds, alumni networks, and research fellowships with connector-gated stewardship.',
    points: [
      ['No public directory scraping', 'Members control field-by-field visibility across five tiers rather than exposing a flat member list.'],
      ['Connector-gated warmth', 'Community stewards can remain in the loop as required approval nodes before sensitive introductions proceed.'],
      ['Quality metrics over volume', 'Track bilateral approval rate and satisfaction ratings rather than vanity message counts.'],
    ],
  },
  talent: {
    eyebrow: 'For Talent & Advisors',
    title: 'Explore board seats and leadership roles discreetly.',
    subtitle: 'Stay open to extraordinary opportunities without announcing a search to your current employer or competitors.',
    points: [
      ['Hard exclusions', 'Block specific companies, sectors, or categories from ever appearing in discovery or match evaluation.'],
      ['Never-match tier', 'Mark confidential background context so it stays strictly off-limits to agents and external queries.'],
      ['Reciprocal offers', 'Publish advisory or technical-review offers with explicit monthly availability and visibility limits.'],
    ],
  },
};

export function AudiencePage({ slug }: { slug: keyof typeof AUDIENCE_COPY }) {
  const data = AUDIENCE_COPY[slug];
  const isEnterprise = slug === 'enterprise';
  return (
    <PublicShell>
      <EditorialHero
        eyebrow={data.eyebrow}
        title={data.title}
        subtitle={data.subtitle}
        actionTo={isEnterprise ? '/request-demo' : '/auth/sign-up'}
        actionLabel={isEnterprise ? 'Request enterprise briefing' : 'Start free trial'}
      />
      <section className="bg-salon-ivory py-20 text-[#211B1D]">
        <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
          <div className="grid gap-10 md:grid-cols-3">
            {data.points.map(([h, p], i) => (
              <div key={h} className="space-y-3 border-t border-[#CFC0B1] pt-5">
                <p className="font-mono text-xs text-[#8E623B]">0{i + 1}</p>
                <h2 className="text-lg font-semibold text-[#211B1D]">{h}</h2>
                <p className="text-sm leading-relaxed text-[#4E3D41]">{p}</p>
              </div>
            ))}
          </div>
          <div className="mt-14 border-t border-[#CFC0B1] pt-8">
            <Link to={isEnterprise ? '/request-demo' : '/auth/sign-up'}>
              <Button variant="primary">
                {isEnterprise ? 'Request enterprise briefing' : 'Start free trial'}
              </Button>
            </Link>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}

export function TrustPage() {
  const [reqType, setReqType] = useState<'security_pack' | 'dpa'>('security_pack');
  const [reqName, setReqName] = useState('');
  const [reqEmail, setReqEmail] = useState('');
  const [reqCompany, setReqCompany] = useState('');
  const [reqNotes, setReqNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleRequest = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setDoneMsg(null);
    setErrMsg(null);
    try {
      const res = await fetch('/api/public/compliance-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestType: reqType,
          requesterName: reqName,
          requesterEmail: reqEmail,
          companyName: reqCompany,
          notes: reqNotes,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) throw new Error(body.error || 'Unable to submit request.');
      setDoneMsg(body.message || 'Request recorded.');
      setReqName('');
      setReqEmail('');
      setReqCompany('');
      setReqNotes('');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to submit request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicShell>
      <EditorialHero
        eyebrow="Trust & Privacy"
        title="Privacy is not a settings toggle. It is the data model."
        subtitle="Every field carries an explicit visibility classification, and every user can inspect, revoke, and export their own records at any time."
      />
      <section className="bg-salon-ivory py-20 text-[#211B1D]">
        <div className="mx-auto max-w-[1200px] space-y-16 px-6 lg:px-8">
          <div className="space-y-4">
            <h2 className="font-display text-2xl sm:text-3xl">Five-tier visibility model</h2>
            <div className="divide-y divide-[#DFD2C5] border-y border-[#DFD2C5]">
              {Object.entries(VISIBILITY_TIER_INFO).map(([key, info]) => (
                <div key={key} className="grid gap-2 py-5 sm:grid-cols-12">
                  <div className="font-mono text-xs text-[#8E623B] sm:col-span-3">{info.label}</div>
                  <div className="text-sm text-[#4E3D41] sm:col-span-9">{info.description}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-4">
            <h2 className="font-display text-2xl sm:text-3xl">Bounded agent autonomy (Levels 0–3)</h2>
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {Object.entries(AUTONOMY_LEVEL_INFO).map(([lvl, info]) => (
                <div key={lvl} className="rounded-[6px] border border-[#DFD2C5] bg-white p-5 space-y-2">
                  <p className="font-mono text-xs text-[#8E623B]">Level {lvl}</p>
                  <h3 className="text-sm font-semibold text-[#211B1D]">{info.name}</h3>
                  <p className="text-xs leading-relaxed text-[#4E3D41]">{info.summary}</p>
                </div>
              ))}
            </div>
            <p className="text-xs text-[#614E53]">
              Level 4 (unrestricted autonomous introductions) is intentionally prohibited in both
              policy logic and database validation.
            </p>
          </div>

          <div className="space-y-5 border-t border-[#CFC0B1] pt-12">
            <div className="space-y-2">
              <h2 className="font-display text-2xl sm:text-3xl">Control readiness & governance</h2>
              <p className="max-w-3xl text-sm leading-relaxed text-[#4E3D41]">
                Workspace administrators can track 18 internal security and privacy controls mapped
                across SOC 2, ISO 27001, GDPR, and NDPR inside the Compliance Workbench, and export
                SIG-Lite style self-assessment questionnaires in CSV or JSON.
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[
                ['SOC 2', '5 tracked controls', 'Access, audit chain, change governance'],
                ['ISO 27001', '5 tracked controls', 'Least privilege, key hashing, tenant isolation'],
                ['GDPR', '4 tracked controls', 'Minimization, consent ledger, portability'],
                ['NDPR', '4 tracked controls', 'Lawful basis, DSAR intake, regional posture'],
              ].map(([fw, count, note]) => (
                <div key={fw} className="rounded-[6px] border border-[#DFD2C5] bg-white p-4 space-y-1">
                  <p className="font-mono text-xs text-[#8E623B]">{fw}</p>
                  <p className="text-sm font-semibold text-[#211B1D]">{count}</p>
                  <p className="text-xs text-[#4E3D41]">{note}</p>
                </div>
              ))}
            </div>
            <p className="rounded-[4px] border border-[#DFD2C5] bg-white px-4 py-3 text-xs text-[#4E3D41]">
              <strong>Self-assessment notice:</strong> Tessera tracks internal readiness controls
              for transparency and customer security reviews. No independent third-party SOC 2,
              ISO 27001, or regulatory certifications are claimed.
            </p>
          </div>

          <div className="space-y-4 border-t border-[#CFC0B1] pt-12">
            <h2 className="font-display text-2xl sm:text-3xl">Subprocessor registry</h2>
            <div className="overflow-x-auto rounded-[6px] border border-[#DFD2C5] bg-white">
              <table className="w-full min-w-[640px] text-left text-xs">
                <thead className="border-b border-[#DFD2C5] bg-[#F5EFE8] text-[#211B1D]">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Subprocessor</th>
                    <th className="px-5 py-3 font-semibold">Purpose</th>
                    <th className="px-5 py-3 font-semibold">Region</th>
                    <th className="px-5 py-3 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5D9CD] text-[#4E3D41]">
                  {SUBPROCESSORS.map((sp) => (
                    <tr key={sp.name}>
                      <td className="px-5 py-3 font-medium text-[#211B1D]">{sp.name}</td>
                      <td className="px-5 py-3">{sp.purpose}</td>
                      <td className="px-5 py-3 font-mono text-[11px]">{sp.region}</td>
                      <td className="px-5 py-3">{sp.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid gap-10 border-t border-[#CFC0B1] pt-12 lg:grid-cols-12">
            <div className="space-y-3 lg:col-span-5">
              <h2 className="font-display text-2xl sm:text-3xl">Request DPA or Security Pack</h2>
              <p className="text-sm leading-relaxed text-[#4E3D41]">
                Procurement and legal teams can request our Data Processing Addendum template or
                architecture review dossier directly.
              </p>
              <Link to="/status" className="inline-block text-xs font-medium text-[#4B303B] underline">
                View live system status →
              </Link>
            </div>
            <div className="rounded-[6px] border border-[#DFD2C5] bg-white p-6 lg:col-span-7">
              {doneMsg && <Alert tone="ok" className="mb-4">{doneMsg}</Alert>}
              {errMsg && <Alert tone="danger" className="mb-4">{errMsg}</Alert>}
              <form onSubmit={handleRequest} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Request type">
                    <Select value={reqType} onChange={(e) => setReqType(e.target.value as 'security_pack' | 'dpa')}>
                      <option value="security_pack">Security architecture pack</option>
                      <option value="dpa">Data Processing Addendum (DPA)</option>
                    </Select>
                  </Field>
                  <Field label="Full name" required>
                    <Input required value={reqName} onChange={(e) => setReqName(e.target.value)} placeholder="Your name" />
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Work email" required>
                    <Input type="email" required value={reqEmail} onChange={(e) => setReqEmail(e.target.value)} placeholder="name@organization.com" />
                  </Field>
                  <Field label="Organization" required>
                    <Input required value={reqCompany} onChange={(e) => setReqCompany(e.target.value)} placeholder="Company or fund name" />
                  </Field>
                </div>
                <Field label="Notes (optional)">
                  <Textarea rows={3} value={reqNotes} onChange={(e) => setReqNotes(e.target.value)} placeholder="Target review timeline or jurisdiction questions…" />
                </Field>
                <Button type="submit" variant="primary" size="sm" loading={submitting}>
                  Submit request
                </Button>
              </form>
            </div>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}

export function SecurityPage() {
  const controls = [
    ['Identity & Sessions', 'Production accounts authenticate through first-party email and password sign-in with salted scrypt password hashing, signed short-lived sessions, role-based access control and passkeys. Demonstration sandbox sessions use isolated, in-memory-only signed tokens pinned strictly to synthetic demo data.'],
    ['Tenant Isolation', 'Every organization-scoped API query applies an explicit verified organizationId constraint. Platform operations views return aggregate tenant metadata only and never private agent memories or messages.'],
    ['Consent Replay & Version Lock', 'Approvals bind to an exact proposal version number. Replayed approvals, stale versions, expired proposals, and post-reveal withdrawals are rejected and recorded as security events.'],
    ['A2A Gateway Defense', 'Outbound and inbound A2A discovery requests require HMAC-SHA256 signatures, 5-minute timestamp freshness windows, PostgreSQL single-use nonce replay rejection, and strict outbound URL validation blocking private/loopback ranges.'],
    ['Tamper-Evident Audit Chain', 'Each audit event stores a SHA-256 hash linking to its predecessor inside the organization ledger. Administrators can run chain verification on demand.'],
    ['Prompt-Injection & Data Hygiene', 'Untrusted external text is sanitized before matching and kept separated from system prompts. AI features run strictly server-side without exposing API credentials to the browser.'],
  ];

  return (
    <PublicShell>
      <EditorialHero
        eyebrow="Security Architecture"
        title="Engineered to verify, never ask for blind faith."
        subtitle="A factual overview of the controls implemented in Tessera today—distinguishing live runtime safeguards from future external-audit milestones."
        actionTo="/security/whitepaper"
        actionLabel="Read security whitepaper"
      />
      <section className="bg-salon-ivory py-20 text-[#211B1D]">
        <div className="mx-auto max-w-[1200px] space-y-12 px-6 lg:px-8">
          <div className="grid gap-8 md:grid-cols-2">
            {controls.map(([title, body]) => (
              <div key={title} className="space-y-2 border-t border-[#CFC0B1] pt-5">
                <h2 className="text-base font-semibold text-[#211B1D]">{title}</h2>
                <p className="text-sm leading-relaxed text-[#4E3D41]">{body}</p>
              </div>
            ))}
          </div>
          <div className="rounded-[6px] border border-[#DFD2C5] bg-white p-6 text-xs leading-relaxed text-[#4E3D41]">
            <strong className="text-[#211B1D]">Compliance honesty notice:</strong> Tessera is built
            around least-privilege, auditability, and data-minimization principles aligned with
            enterprise security reviews. Independent third-party attestations (such as SOC 2 or ISO
            27001) require formal external examination and are not claimed prior to completion.
          </div>
        </div>
      </section>
    </PublicShell>
  );
}

export function SecurityWhitepaperPage() {
  const sections = [
    ['Identity and access', 'First-party email/password authentication uses scrypt password hashing, email verification, HS256 session JWTs bound to server-side session rows, TOTP MFA with replay watermarks, and WebAuthn passkeys. Password reset revokes existing sessions and passkeys. Organization and platform routes are role-gated in middleware and verified server-side.'],
    ['Tenant isolation', 'The server resolves the actor organization from membership records and applies explicit organization predicates to tenant queries. Production PostgreSQL runs with a least-privilege runtime role and row-level security; migration/admin access is separate. Cross-tenant access is covered by negative tests.'],
    ['Mutual-consent disclosure', 'Introductions follow an 18-state server-side protocol. Approvals bind to an exact proposal version; stale versions, replays, expired proposals, and post-reveal withdrawals are rejected. Identities remain sealed until every required participant approves, and direct contact sharing requires separate consent.'],
    ['AI, agents, and external requests', 'AI runs server-side and is advisory; domain policy and the state machine authorize disclosure. Untrusted text is sanitized and separated from system instructions. Outbound A2A and integration URLs are SSRF-checked, and inbound webhooks use HMAC signatures and idempotency.'],
    ['Billing and financial controls', 'Paystack payments are verified server-side and through signed webhooks; client success responses are never trusted. Transactions and webhook events are idempotent and locked. Entitlements, seats, usage allowances, credits, invoices, proration, dunning, and the no-refund policy are enforced by server-side billing services.'],
    ['Audit, monitoring, and deployment', 'Organization audit events are SHA-256 hash-chained and verifiable on demand. Authentication, MFA, billing, extension, and API routes are rate-limited. TypeScript, tests, secret scanning, SSR/CSR verification, smoke checks, migrations, and RLS verification gate releases. Production runs on Render with pre-deploy migrations and health checks.'],
  ];

  return (
    <PublicShell>
      <EditorialHero
        eyebrow="Security Whitepaper"
        title="A factual control overview for security review."
        subtitle="How Tessera protects identity, tenant boundaries, mutual-consent disclosures, billing operations, and AI-assisted workflows—without overstating external assurance."
        actionTo="/contact"
        actionLabel="Request evidence package"
      />
      <section className="bg-salon-ivory py-20 text-[#211B1D]">
        <div className="mx-auto max-w-3xl space-y-8 px-6 text-sm leading-relaxed text-[#4E3D41] lg:px-8">
          {sections.map(([heading, body], index) => (
            <div key={heading} className="space-y-2 border-t border-[#CFC0B1] pt-5">
              <p className="font-mono text-xs text-[#8E623B]">0{index + 1}</p>
              <h2 className="text-base font-semibold text-[#211B1D]">{heading}</h2>
              <p>{body}</p>
            </div>
          ))}
          <div className="rounded-[6px] border border-[#DFD2C5] bg-white p-6 text-xs leading-relaxed text-[#4E3D41]">
            <strong className="text-[#211B1D]">Compliance honesty:</strong> Tessera does not claim SOC 2,
            ISO 27001, PCI DSS, or independent penetration-test attestation. The full whitepaper, control evidence
            index, subprocessor list, and DPA draft are available to reviewers on request at{' '}
            <a className="font-medium text-[#8E623B] underline underline-offset-2" href={`mailto:${founderContactEmail()}`}>
              {founderContactEmail()}
            </a>
            .
          </div>
          <p className="text-xs text-[#614E53]">
            Full document: <span className="font-mono">docs/security/TESSERA_SECURITY_WHITEPAPER.md</span>
          </p>
        </div>
      </section>
    </PublicShell>
  );
}

export function CookiePolicyPage() {
  const rows = [
    ['refc_<referral-id>', 'First-party cookie', 'Prevents duplicate referral click counting. SameSite=Lax; Path=/.', '24 hours'],
    ['tessera_session', 'First-party cookie', 'HttpOnly; Secure in production; SameSite=Lax. Authenticates the workspace session and is refreshed on administrator surfaces.', '7 days'],
    ['tessera_csrf', 'First-party cookie', 'SameSite=Lax; Secure in production. Double-submit CSRF token echoed in X-CSRF-Token on authenticated mutations.', '7 days'],
    ['tessera_workbench_theme', 'Browser localStorage', 'Remembers light/dark interface preference.', 'Until cleared'],
    ['tessera_cookie_notice_v1', 'Browser localStorage', 'Remembers that this notice was acknowledged.', 'Until cleared'],
  ];

  return (
    <PublicShell>
      <EditorialHero
        eyebrow="Legal & Governance"
        title="Cookie Policy"
        subtitle="The cookies and browser storage Tessera uses today, and what we deliberately do not use."
        actionTo="/contact"
        actionLabel="Ask a privacy question"
      />
      <section className="bg-salon-ivory py-16 text-[#211B1D]">
        <div className="mx-auto max-w-3xl space-y-8 px-6 text-sm leading-relaxed text-[#4E3D41] lg:px-8">
          <div className="space-y-2">
            <h2 className="text-base font-semibold text-[#211B1D]">1. What we use</h2>
            <p>
              Tessera uses a small set of first-party cookies and browser storage to keep you signed in, remember
              interface preferences, prevent duplicate referral clicks, and remember that you dismissed the cookie
              notice. We do not currently use advertising, retargeting, third-party analytics, or session-replay
              cookies.
            </p>
          </div>
          <div className="overflow-x-auto rounded-[6px] border border-[#DFD2C5] bg-white">
            <table className="w-full min-w-[620px] text-left text-xs">
              <thead className="border-b border-[#DFD2C5] text-[#211B1D]">
                <tr>
                  <th className="px-4 py-3 font-semibold">Name</th>
                  <th className="px-4 py-3 font-semibold">Type</th>
                  <th className="px-4 py-3 font-semibold">Purpose</th>
                  <th className="px-4 py-3 font-semibold">Duration</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([name, type, purpose, duration]) => (
                  <tr key={name} className="border-b border-[#EFE5DC] last:border-0">
                    <td className="px-4 py-3 font-mono text-[11px] text-[#211B1D]">{name}</td>
                    <td className="px-4 py-3">{type}</td>
                    <td className="px-4 py-3">{purpose}</td>
                    <td className="px-4 py-3">{duration}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-2">
            <h2 className="text-base font-semibold text-[#211B1D]">2. Managing your choices</h2>
            <p>
              You can clear or block cookies and site storage in your browser settings. Blocking the{' '}
              <span className="font-mono text-[11px]">tessera_session</span> cookie prevents sign-in and authenticated
              workspace use. Clearing the theme or notice keys only resets interface preferences.
            </p>
          </div>
          <div className="space-y-2">
            <h2 className="text-base font-semibold text-[#211B1D]">3. Changes and contact</h2>
            <p>
              If analytics, marketing tags, or other non-essential cookies are introduced, this policy will be
              updated and consent will be requested where required before those technologies are set. Questions:
              {' '}
              <a className="font-medium text-[#8E623B] underline underline-offset-2" href={`mailto:${founderContactEmail()}`}>
                {founderContactEmail()}
              </a>
              .
            </p>
          </div>
          <p className="text-xs text-[#614E53]">Last updated: 2026-12-31</p>
        </div>
      </section>
    </PublicShell>
  );
}

export function PublicIntegrationsPage() {
  const groups = [
    ['Active local adapters (ready today)', ['Manual CSV / Registry Import', 'Internal Workspace Graph', 'Local A2A Test Agent Gateway (Helios)']],
    ['Email & calendar (customer credentials required)', ['Google Workspace (Gmail metadata & Calendar)', 'Microsoft 365 (Outlook & Exchange)', 'Cal.com / Scheduling links']],
    ['CRM & recruiting (customer credentials required)', ['Salesforce', 'HubSpot', 'Affinity', 'Attio', 'Greenhouse']],
    ['Collaboration & identity (customer credentials required)', ['Slack', 'Microsoft Teams', 'SAML 2.0 / OIDC SSO', 'SCIM 2.0 Directory Sync']],
  ];

  return (
    <PublicShell>
      <EditorialHero
        eyebrow="Integrations"
        title="Optional by design. Metadata-first by default."
        subtitle="Tessera delivers full value without connecting an email inbox. External adapters require your organization’s own OAuth or API credentials."
      />
      <section className="bg-salon-ivory py-20 text-[#211B1D]">
        <div className="mx-auto max-w-[1200px] grid gap-10 px-6 md:grid-cols-2 lg:px-8">
          {groups.map(([heading, items]) => (
            <div key={heading as string} className="space-y-4 border-t border-[#CFC0B1] pt-5">
              <h2 className="text-base font-semibold text-[#211B1D]">{heading as string}</h2>
              <ul className="space-y-2 text-sm text-[#4E3D41]">
                {(items as string[]).map((item) => (
                  <li key={item} className="flex items-center gap-2.5">
                    <Check className="h-3.5 w-3.5 text-[#8E623B] shrink-0" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>
    </PublicShell>
  );
}

interface PublicPlan {
  key: PlanKey;
  name: string;
  description: string;
  tagline: string;
  bestFor?: string;
  monthlyUsd: number | null;
  includedSeats: number;
  extraSeatMonthlyUsd: number;
  maxExtraSeats: number;
  annualDiscountPercent: number;
  trialDays: number;
  activeIntentsLimit: string;
  retentionLabel: string;
  highlights: string[];
  features: Record<string, { enabled: boolean; limitValue: number | null; unit: string }>;
  usageLimits: Record<string, number | null>;
  entitlements?: PlanEntitlement[];
  commercialTerms?: string[];
}

interface PublicCatalog {
  plans: PublicPlan[];
  currencies: CurrencyDef[];
  addons?: BillingAddonDef[];
}

function formatCatalogPrice(usd: number, cur: CurrencyDef | undefined): string {
  if (!cur) return `$${usd}`;
  return formatCurrencyMinor(Math.round(usd * cur.rateFromUsd * cur.minorFactor), cur.code);
}

function RefundPolicyNote() {
  return (
    <div role="note" className="rounded-[6px] border border-[#C5B3A2] bg-[#F5EFE8] p-4 text-xs leading-relaxed text-[#4E3D41]">
      <strong className="font-semibold text-[#211B1D]">No-refund policy:</strong> All paid subscriptions,
      credit packages, add-ons and marketplace purchases are final and non-refundable. Tessera does not offer
      refunds, partial-period refunds, or credits for unused time. You can cancel automatic renewal at any time;
      access continues through the end of the paid period.{' '}
      <Link to="/refund-policy" className="font-medium text-[#4B303B] underline">Read the policy</Link>.
    </div>
  );
}

export function PricingPage() {
  const initialCatalog = useInitialPublicCatalog<PublicCatalog>();
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('annual');
  const [currency, setCurrency] = useState<CurrencyCode>('USD');
  const [catalog, setCatalog] = useState<PublicCatalog | null>(initialCatalog);
  const [loading, setLoading] = useState(!initialCatalog);
  const [error, setError] = useState<string | null>(null);
  const [mobilePlanKey, setMobilePlanKey] = useState<PlanKey | null>(null);

  useEffect(() => {
    if (initialCatalog) return;
    let cancelled = false;
    (async () => {
      try {
        const data = await apiJson<PublicCatalog>('/api/public/plans');
        if (cancelled) return;
        setCatalog(data);
        if (!data.currencies.some((c) => c.code === 'USD')) {
          setCurrency((data.currencies[0]?.code ?? 'USD') as CurrencyCode);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Pricing is temporarily unavailable.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [initialCatalog]);

  const plans = catalog?.plans ?? [];
  const currencies = catalog?.currencies ?? [];
  const addons = catalog?.addons ?? [];
  const curDef = currencies.find((c) => c.code === currency) ?? currencies[0];
  const annualDiscount =
    plans.find((p) => p.key === 'professional')?.annualDiscountPercent ??
    plans.find((p) => (p.monthlyUsd ?? 0) > 0)?.annualDiscountPercent ??
    20;
  const formatUsd = (usd: number) => formatCatalogPrice(usd, curDef);
  const comparisonGroups = buildComparisonGroups(plans, { billingCycle, formatUsd });
  const baselineText = plans[0]?.entitlements?.length ? buildSharedBaselineText(plans[0].entitlements) : null;
  const mobilePlan = plans.find((p) => p.key === mobilePlanKey) ?? plans.find((p) => p.key === 'team') ?? plans[0];
  const mobilePlanIndex = mobilePlan ? plans.indexOf(mobilePlan) : -1;
  const mobilePriceLabel = mobilePlan
    ? mobilePlan.monthlyUsd == null
      ? 'Custom quote'
      : mobilePlan.monthlyUsd === 0
        ? 'Free'
        : `${formatCatalogPrice(planPriceMath(mobilePlan.monthlyUsd, mobilePlan.annualDiscountPercent, billingCycle).effectiveMonthlyUsd, curDef)} / mo`
    : '';

  if (loading) {
    return (
      <PublicShell>
        <section className="bg-salon-ivory py-24 text-[#211B1D]">
          <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
            <p className="text-sm text-[#614E53]">Loading current plans and pricing…</p>
            <div className="mt-6"><RefundPolicyNote /></div>
          </div>
        </section>
      </PublicShell>
    );
  }
  if (error || !catalog || plans.length === 0) {
    return (
      <PublicShell>
        <section className="bg-salon-ivory py-24 text-[#211B1D]">
          <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
            <Alert tone="danger" title="Pricing temporarily unavailable">
              {error || 'No public plans are configured right now. Please try again shortly.'}
            </Alert>
            <div className="mt-6"><RefundPolicyNote /></div>
          </div>
        </section>
      </PublicShell>
    );
  }

  return (
    <PublicShell>
      <EditorialHero
        eyebrow="Pricing & Editions"
        title="Straightforward commercial licensing."
        subtitle="Subscription tiers cover seat capacity, governance depth, and support. Tessera never sells introduction priority, ranking boosts, or contact lists."
        actionTo="/auth/sign-up?plan=free"
        actionLabel="Start Free — no card required"
      />
      <section className="bg-salon-ivory py-20 text-[#211B1D]">
        <div className="mx-auto max-w-[1200px] space-y-12 px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-[6px] border border-[#DFD2C5] bg-white p-4">
            <div className="inline-flex rounded-[4px] border border-[#DFD2C5] bg-[#F5EFE8] p-1 text-xs">
              <button
                type="button"
                aria-pressed={billingCycle === 'monthly'}
                onClick={() => setBillingCycle('monthly')}
                className={`rounded-[3px] px-3 py-1.5 font-medium cursor-pointer transition-colors ${
                  billingCycle === 'monthly' ? 'bg-white text-[#211B1D] shadow-xs' : 'text-[#614E53]'
                }`}
              >
                Monthly
              </button>
              <button
                type="button"
                aria-pressed={billingCycle === 'annual'}
                onClick={() => setBillingCycle('annual')}
                className={`rounded-[3px] px-3 py-1.5 font-medium cursor-pointer transition-colors ${
                  billingCycle === 'annual' ? 'bg-white text-[#211B1D] shadow-xs' : 'text-[#614E53]'
                }`}
              >
                Annual (save {annualDiscount}%)
              </button>
            </div>
            <div className="flex flex-col items-stretch gap-1.5 sm:flex-row sm:items-center sm:gap-3">
              <label htmlFor="pricing-currency" className="text-xs font-medium text-[#4E3D41]">
                Display currency
              </label>
              <select
                id="pricing-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                className="h-10 w-full rounded-[4px] border border-[#C5B3A2] bg-white px-2.5 text-xs text-[#211B1D] sm:h-9 sm:w-auto"
              >
                {currencies.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}{c.paystackSupported ? '' : ' · settled in USD'}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <RefundPolicyNote />

          {baselineText ? (
            <div className="flex items-start gap-3 rounded-[6px] border border-[#DFD2C5] bg-white p-4">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#8E623B]" aria-hidden="true" />
              <p className="text-xs leading-relaxed text-[#4E3D41]">
                <strong className="font-semibold text-[#211B1D]">Never gated. </strong>
                {baselineText}
              </p>
            </div>
          ) : null}

          <div className="grid items-stretch gap-5 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {plans.map((p, index) => {
              const customQuote = p.monthlyUsd == null;
              const isFree = p.monthlyUsd === 0;
              const isFeatured = p.key === 'team';
              const priceMath = !customQuote && !isFree ? planPriceMath(p.monthlyUsd!, p.annualDiscountPercent, billingCycle) : null;
              const effectiveMonthlyUsd = priceMath?.effectiveMonthlyUsd ?? 0;
              const perSeatUsd = priceMath ? perSeatMonthlyUsd(priceMath.effectiveMonthlyUsd, p.includedSeats) : null;
              const previousPlan = index > 0 ? plans[index - 1] : null;
              const trialDays = p.trialDays > 0 ? p.trialDays : 0;
              return (
                <div
                  key={p.key}
                  className={`card-lift flex flex-col justify-between gap-5 rounded-[8px] border p-5 sm:p-6 ${
                    isFeatured
                      ? 'border-[#4B303B] bg-[#25161F] text-salon-ivory shadow-[0_24px_60px_-34px_rgba(37,22,31,0.7)]'
                      : 'border-[#DFD2C5] bg-white text-[#211B1D] hover:border-[#B9A18F]'
                  }`}
                >
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <h2 className="font-display text-2xl font-normal">{p.name}</h2>
                        {isFeatured ? (
                          <span className="mt-1 shrink-0 rounded-full border border-salon-gold/40 bg-salon-gold/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-salon-gold">
                            Most popular
                          </span>
                        ) : null}
                      </div>
                      <div>
                        <p className={`text-[10px] font-semibold uppercase tracking-[0.14em] ${isFeatured ? 'text-salon-gold' : 'text-[#8E623B]'}`}>
                          Best for
                        </p>
                        <p className={`mt-0.5 text-xs font-medium leading-snug ${isFeatured ? 'text-salon-ivory' : 'text-[#211B1D]'}`}>
                          {p.bestFor || p.tagline}
                        </p>
                      </div>
                      {p.tagline && p.tagline !== p.bestFor ? (
                        <p className={`text-[11px] leading-relaxed ${isFeatured ? 'text-salon-blush/80' : 'text-[#614E53]'}`}>
                          {p.tagline}
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-1">
                      <p className="font-mono text-2xl font-semibold tabular-nums">
                        {customQuote ? 'Custom' : isFree ? 'Free' : formatCatalogPrice(effectiveMonthlyUsd, curDef)}
                        {customQuote ? (
                          <span className={`text-xs font-normal ${isFeatured ? 'text-salon-blush/80' : 'text-[#614E53]'}`}> · quote</span>
                        ) : (
                          <span className={`text-xs font-normal ${isFeatured ? 'text-salon-blush/80' : 'text-[#614E53]'}`}> / mo</span>
                        )}
                      </p>
                      <p className={`text-[11px] font-medium ${isFeatured ? 'text-salon-blush/85' : 'text-[#4E3D41]'}`}>
                        {customQuote
                          ? 'Custom quote · request briefing'
                          : isFree
                            ? 'No card required · $0 forever'
                            : billingCycle === 'annual'
                              ? `Billed annually · ${p.annualDiscountPercent}% off monthly`
                              : 'Billed monthly'}
                      </p>
                      {priceMath && billingCycle === 'annual' ? (
                        <p className={`text-[11px] ${isFeatured ? 'text-salon-blush/75' : 'text-[#614E53]'}`}>
                          {formatCatalogPrice(priceMath.annualTotalUsd, curDef)} / year · save {formatCatalogPrice(priceMath.annualSavingsUsd, curDef)} / year
                        </p>
                      ) : null}
                      {priceMath && perSeatUsd != null ? (
                        <p className={`text-[11px] ${isFeatured ? 'text-salon-blush/75' : 'text-[#614E53]'}`}>
                          ≈ {formatCatalogPrice(perSeatUsd, curDef)} per seat / mo at {p.includedSeats} included {p.includedSeats === 1 ? 'seat' : 'seats'}
                        </p>
                      ) : null}
                      {trialDays > 0 && priceMath ? (
                        <p className={`text-[11px] ${isFeatured ? 'text-salon-blush/75' : 'text-[#614E53]'}`}>
                          Includes a {trialDays}-day trial
                        </p>
                      ) : null}
                    </div>

                    <div className={`space-y-3 border-t pt-4 ${isFeatured ? 'border-salon-ivory/15' : 'border-[#E5D9CD]'}`}>
                      {previousPlan ? (
                        <p className={`text-[10px] font-semibold uppercase tracking-[0.12em] ${isFeatured ? 'text-salon-gold' : 'text-[#8E623B]'}`}>
                          Everything in {previousPlan.name}, plus:
                        </p>
                      ) : null}
                      <PlanValueList
                        plan={p}
                        variant="card"
                        billingCycle={billingCycle}
                        tone={isFeatured ? 'dark' : 'light'}
                        formatUsd={formatUsd}
                        limit={7}
                      />
                    </div>
                  </div>

                  <Link
                    to={planSignupHref(p, billingCycle, currency)}
                    className="block w-full"
                  >
                    <Button variant={isFeatured ? 'champagne' : 'primary'} size="sm" className="w-full">
                      <span>{planCtaLabel(p)}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  </Link>
                </div>
              );
            })}
          </div>

          <div className="space-y-4">
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8E623B]">
                  Compare editions
                </p>
                <h2 className="font-display text-2xl text-[#211B1D]">
                  Every enforced limit and gate, side by side.
                </h2>
              </div>
              <p className="text-[11px] text-[#614E53]">
                {billingCycle === 'annual' ? 'Annual billing' : 'Monthly billing'} · {curDef?.code ?? currency} display
              </p>
            </div>

            {comparisonGroups.length > 0 ? (
              <>
                {/* Desktop / tablet matrix with sticky capability labels */}
                <div className="hidden overflow-x-auto rounded-[6px] border border-[#DFD2C5] bg-white lg:block">
                  <table className="w-full min-w-[1100px] border-collapse text-left text-sm">
                    <caption className="sr-only">
                      Tessera plan comparison: capacity and seats, discovery and AI allowances, governance and security, integrations and terms
                    </caption>
                    <thead>
                      <tr className="border-b border-[#DFD2C5] bg-[#F5EFE8]">
                        <th
                          scope="col"
                          className="sticky left-0 z-20 w-[240px] min-w-[220px] bg-[#F5EFE8] px-4 py-4 text-left align-bottom text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E623B]"
                        >
                          Capability
                        </th>
                        {plans.map((p) => {
                          const customQuote = p.monthlyUsd == null;
                          const isFree = p.monthlyUsd === 0;
                          const eff = customQuote || isFree
                            ? 0
                            : planPriceMath(p.monthlyUsd!, p.annualDiscountPercent, billingCycle).effectiveMonthlyUsd;
                          return (
                            <th
                              key={p.key}
                              scope="col"
                              className={`px-4 py-4 text-left align-bottom font-semibold text-[#211B1D] ${p.key === 'team' ? 'bg-[#F1E6DC]' : ''}`}
                            >
                              <span className="block text-sm">{p.name}</span>
                              <span className="mt-0.5 block font-mono text-xs font-normal tabular-nums text-[#8E623B]">
                                {customQuote ? 'Custom quote' : isFree ? 'Free' : `${formatCatalogPrice(eff, curDef)} / mo`}
                              </span>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    {comparisonGroups.map((group) => (
                      <tbody key={group.key}>
                        <tr>
                          <th
                            scope="rowgroup"
                            className="sticky left-0 z-10 w-[240px] min-w-[220px] bg-[#EDE1D5] px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.12em] text-[#4B303B]"
                          >
                            {group.label}
                          </th>
                          <td colSpan={plans.length} className="bg-[#EDE1D5]" aria-hidden="true" />
                        </tr>
                        {group.rows.map((row) => (
                          <tr key={row.key} className="border-t border-[#EFE5DA]">
                            <th
                              scope="row"
                              className="sticky left-0 z-10 w-[240px] min-w-[220px] bg-white px-4 py-3 text-left align-top text-xs font-medium text-[#211B1D]"
                            >
                              {row.label}
                            </th>
                            {row.cells.map((cell, cellIndex) => (
                              <td
                                key={cellIndex}
                                className={`px-4 py-3 align-top text-xs leading-relaxed ${
                                  plans[cellIndex]?.key === 'team' ? 'bg-[#FBF4EE] text-[#3F2E33]' : 'bg-white text-[#4E3D41]'
                                }`}
                              >
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    ))}
                  </table>
                </div>

                {/* Mobile plan picker — sticky plan tabs, one plan at a time */}
                <div className="lg:hidden">
                  <div
                    role="group"
                    aria-label="Choose a plan to compare"
                    className="sticky top-16 z-20 -mx-1 rounded-[6px] border border-[#DFD2C5] bg-salon-ivory/95 p-1.5 shadow-[0_10px_24px_-20px_rgba(37,22,31,0.6)] backdrop-blur"
                  >
                    <div className="grid grid-cols-2 gap-1 sm:grid-cols-5">
                      {plans.map((p) => {
                        const selected = mobilePlan?.key === p.key;
                        return (
                          <button
                            key={p.key}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setMobilePlanKey(p.key)}
                            className={`min-h-11 rounded-[4px] px-2 py-2 text-xs font-medium transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[#25161F] text-salon-ivory shadow-xs'
                                : 'text-[#4E3D41] hover:bg-white'
                            }`}
                          >
                            {p.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {mobilePlan ? (
                    <div className="mt-4 rounded-[6px] border border-[#DFD2C5] bg-white p-4 sm:p-5">
                      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#E5D9CD] pb-3">
                        <div>
                          <p className="font-display text-xl text-[#211B1D]">{mobilePlan.name}</p>
                          <p className="mt-0.5 text-[11px] leading-relaxed text-[#614E53]">
                            {mobilePlan.bestFor || mobilePlan.tagline}
                          </p>
                        </div>
                        <p className="font-mono text-sm font-semibold tabular-nums text-[#211B1D]">{mobilePriceLabel}</p>
                      </div>
                      <div className="mt-4 space-y-5">
                        {comparisonGroups.map((group) => (
                          <section key={group.key} aria-label={`${mobilePlan.name}: ${group.label}`}>
                            <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E623B]">
                              {group.label}
                            </h3>
                            <dl className="mt-2 divide-y divide-[#EFE5DA] border-t border-[#EFE5DA] text-xs">
                              {group.rows.map((row) => (
                                <div key={row.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 py-2.5">
                                  <dt className="text-[#614E53]">{row.label}</dt>
                                  <dd className="max-w-[60%] text-right font-medium leading-relaxed text-[#211B1D]">
                                    {row.cells[mobilePlanIndex] ?? '—'}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          </section>
                        ))}
                      </div>
                      <Link to={planSignupHref(mobilePlan, billingCycle, currency)} className="mt-5 block w-full">
                        <Button variant="primary" size="sm" className="w-full">
                          <span>{planCtaLabel(mobilePlan)}</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Button>
                      </Link>
                    </div>
                  ) : null}
                </div>

                <p className="text-[11px] leading-relaxed text-[#614E53]">
                  “—” means the feature is not included in that plan. Every plan includes mutual-consent rooms,
                  templates/meetings/.ics export, agent autonomy Levels 0–3 and no paid introduction priority.
                  Enterprise is custom-quote; its published seat and allowance figures are a baseline that can be
                  tailored in a contract.
                </p>
              </>
            ) : (
              <p className="rounded-[6px] border border-[#DFD2C5] bg-white p-4 text-xs leading-relaxed text-[#4E3D41]">
                Detailed allowance comparison is updating from the live catalog. Refresh in a moment to see every limit
                and feature gate.
              </p>
            )}
          </div>

          {addons.length > 0 ? (
            <section aria-labelledby="pricing-addons-heading" className="space-y-4">
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8E623B]">
                  Extend without switching tiers
                </p>
                <h2 id="pricing-addons-heading" className="font-display text-2xl text-[#211B1D]">
                  Optional add-ons
                </h2>
                <p className="max-w-2xl text-xs leading-relaxed text-[#4E3D41]">
                  Add-ons bill monthly on top of your plan, are non-refundable, and can be added to self-serve
                  plans at checkout.
                </p>
              </div>
              <ul className="grid gap-4 md:grid-cols-3">
                {addons.map((addon) => (
                  <li
                    key={addon.key}
                    className="flex flex-col justify-between gap-4 rounded-[6px] border border-[#DFD2C5] bg-white p-5"
                  >
                    <div className="space-y-1.5">
                      <h3 className="text-sm font-semibold text-[#211B1D]">{addon.name}</h3>
                      <p className="text-xs leading-relaxed text-[#4E3D41]">{addon.description}</p>
                    </div>
                    <p className="font-mono text-sm font-semibold tabular-nums text-[#211B1D]">
                      {formatCatalogPrice(addon.monthlyUsd, curDef)}
                      <span className="text-[11px] font-normal text-[#614E53]"> / month</span>
                    </p>
                  </li>
                ))}
              </ul>
              <p className="text-[11px] leading-relaxed text-[#614E53]">
                The A2A Relay Pack triples included A2A request allowances (3×) on plans that include A2A requests,
                the 7-Year Extended Audit Archive extends audit-log retention to at least seven years, and Priority
                Concierge Onboarding is an assisted delivery service. Add-on purchases follow the same no-refund
                policy as plans.
              </p>
            </section>
          ) : null}

          <p className="text-xs leading-relaxed text-[#614E53]">
            Usage allowances (active agents, discovery runs, mutual introductions, A2A requests and AI
            tasks) are enforced server-side, reset each calendar month and update automatically when you
            change plans. Commercial checkout runs through Paystack (Card, Bank Transfer, USSD, Mobile Money, and
            Direct Bank). NGN, USD, GHS, KES, and ZAR settle directly; {curDef && !curDef.paystackSupported ? `${curDef.code} quotes are indicative and settle in USD. ` : 'GBP and EUR display indicative conversions settled in USD. '}
            Checkout is completed on Paystack's hosted payment pages; Paystack is audited as a PCI DSS Level 1
            service provider and Tessera never stores your card or bank details. If checkout is briefly
            unavailable, plans and pricing remain visible here — retry shortly or email us. All paid purchases are
            non-refundable under our no-refund policy. Questions about
            procurement or Enterprise? Write to{' '}
            <a href={`mailto:${founderContactEmail()}`} className="font-medium text-[#4B303B] underline">
              {founderContactEmail()}
            </a>
            .
          </p>
        </div>
      </section>
    </PublicShell>
  );
}

export function AboutPage() {
  return (
    <PublicShell>
      <EditorialHero
        eyebrow="About Tessera"
        title="An independent venture by AI Azimara."
        subtitle="Built around a single conviction: the most valuable connections happen when technology enforces restraint, clarity, and mutual permission."
      />
      <section className="bg-salon-ivory py-20 text-[#211B1D]">
        <div className="mx-auto max-w-[1200px] space-y-16 px-6 lg:px-8">
          <div className="grid gap-12 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-7">
              <h2 className="font-display text-2xl sm:text-3xl">Why the name Tessera</h2>
              <p className="text-sm leading-relaxed text-[#4E3D41]">
                In classical antiquity, a <em>tessera hospitalis</em> was a small token of bronze,
                ivory, or stone broken into two complementary halves. Each half was kept separately;
                only when reunited did the matching seam prove reciprocal trust and grant entrance.
              </p>
              <p className="text-sm leading-relaxed text-[#4E3D41]">
                Tessera brings that exact discipline to enterprise relationship intelligence.
                Evaluations occur quietly behind closed doors; identities unite only when both
                halves—and any trusted intermediary—consent.
              </p>
            </div>
            <div className="space-y-4 rounded-[6px] border border-[#DFD2C5] bg-white p-6 lg:col-span-5">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[#8E623B]">
                Identity system
              </p>
              <div className="flex items-center justify-between gap-4 border-b border-[#E5D9CD] pb-4">
                <TesseraMark tone="dark" size="lg" />
                <div className="rounded-[4px] bg-salon-aubergine px-3 py-2">
                  <TesseraMark tone="light" size="sm" />
                </div>
              </div>
              <p className="text-xs leading-relaxed text-[#4E3D41]">
                Keep clear space equal to half the mark height on all sides. Never recolor the two
                arcs with neon gradients, tilt the seam, or fuse them before consent is expressed.
              </p>
            </div>
          </div>

          <div className="grid gap-8 border-t border-[#CFC0B1] pt-10 lg:grid-cols-2">
            <div className="space-y-3">
              <h3 className="font-display text-2xl text-[#211B1D]">Editorial lineage</h3>
              <p className="text-sm leading-relaxed text-[#4E3D41]">
                Our visual direction—“The Private Salon”—marries burgundy-plaster print elegance
                with warm-ivory analytical precision. Three visual studies were evaluated during
                architecture (Private Salon, Network Atelier, and Institutional Intelligence), with
                Private Salon selected for its unmistakable calm and human authority.
              </p>
            </div>
            <EditorialImage
              src={ASSETS.brassToken}
              alt="Split brushed brass tessera token on wine paper"
              className="aspect-[16/10] rounded-[4px] border border-[#DFD2C5]"
            />
          </div>
        </div>
      </section>
    </PublicShell>
  );
}

export function LegalPage({ kind }: { kind: 'privacy' | 'terms' | 'refund' }) {
  const isPrivacy = kind === 'privacy';
  const isRefund = kind === 'refund';
  return (
    <PublicShell>
      <EditorialHero
        eyebrow="Legal & Governance"
        title={isPrivacy ? 'Privacy Notice' : isRefund ? 'No-Refund Policy' : 'Terms of Service'}
        subtitle={
          isPrivacy
            ? 'How Tessera handles workspace data, consent records, visibility tiers, and user-initiated exports.'
            : isRefund
              ? 'All Tessera payments are final and non-refundable. Refunds are not offered.'
              : 'Conditions governing commercial and demonstration use of the Tessera platform, including the no-refund policy.'
        }
        actionTo="/contact"
        actionLabel="Contact governance team"
      />
      <section className="bg-salon-ivory py-16 text-[#211B1D]">
        <div className="mx-auto max-w-3xl space-y-8 px-6 text-sm leading-relaxed text-[#4E3D41] lg:px-8">
          {isPrivacy ? (
            <>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">1. Data minimization & ownership</h2>
                <p>You retain ownership of every profile field, standing intention, offer, and note entered into Tessera. Fields classified as “Never use for matching” are excluded from discovery and external agent exchanges.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">2. Mutual-consent disclosure</h2>
                <p>Personal names, employers, and titles in blind proposals are withheld from counterparties until every required participant records explicit approval for the active proposal version. Direct email addresses require a separate post-reveal toggle.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">3. Revocation & portability</h2>
                <p>Pending approvals may be withdrawn prior to identity release. You may revoke active consent records, add block rules, and download a portable JSON export of permitted personal records from the Privacy Center at any time.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">4. Access & trial</h2>
                <p>Workspaces sign up through a two-day full-platform trial and keep access with an active paid subscription. Expired trials and failed renewals lose platform access until the subscription is active again.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">5. Payments & billing</h2>
                <p>Payments are processed by Paystack, which is audited as a PCI DSS Level 1 Service Provider. Card numbers, CVV codes and bank credentials are entered on Paystack&apos;s secure hosted checkout and are never received or stored by Tessera. We send Paystack the billing email, charge amount and currency, plan composition, payment reference and matching metadata. We store your billing contact details (legal name, billing email, address, city, country and optional tax ID), plan and invoice history, payment references, the card brand and last four digits when Paystack returns them, and the provider customer and authorization identifiers needed for renewals and support. If you believe a charge was taken in error, contact support before paying again. See the <Link to="/refund-policy" className="font-medium text-[#4B303B] underline">No-Refund Policy</Link> and the subprocessor registry on the Trust page.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">6. Authentication security & subprocessors</h2>
                <p>Better Auth Infrastructure provides security telemetry and abuse protection (Sentinel) for authentication, using project-scoped identify requests and authentication event telemetry. Those requests include device/browser and network signals and request identifiers used to protect accounts; they are not used for advertising. We use Resend for transactional verification, security and billing email delivery, and Render PostgreSQL for primary relational data persistence. Paystack is our payment processor. The current registry with purposes and status is published on the Trust page.</p>
              </div>
            </>
          ) : isRefund ? (
            <>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">1. No refunds</h2>
                <p>All payments to Tessera are final and non-refundable. Tessera does not offer refunds, partial-period refunds, or credits for unused time. Subscription payments, credit packages, add-ons and marketplace purchases are non-refundable once paid.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">2. Cancelling renewal</h2>
                <p>You may cancel automatic renewal at any time from workspace billing settings. Cancellation stops future charges; your workspace keeps paid access through the end of the current billing period. Cancellation does not generate a refund or credit for the current period.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">3. Accounting adjustments</h2>
                <p>Credit notes issued by Tessera administrators are non-cash accounting adjustments. They do not issue refunds or move money through the payment provider. Refund initiation is disabled in Tessera’s APIs and administrator interfaces.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">4. Questions</h2>
                <p>If you believe a payment was taken in error, contact <a href={`mailto:${founderContactEmail()}`} className="font-medium text-[#4B303B] underline">{founderContactEmail()}</a> so the charge can be reviewed. Nothing in this policy limits any right that applicable law does not allow to be excluded.</p>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">1. Acceptable use</h2>
                <p>Tessera may not be used for automated cold outreach, contact scraping, harvesting or reselling personal data, or circumventing block and suppression rules.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">2. Human responsibility</h2>
                <p>Supervised agents assist with preparation, ranking, and drafting strictly up to Autonomy Level 3. Every introduction approval and disclosure remains the responsibility of an authorized human participant.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">3. External integrations & AI outputs</h2>
                <p>Optional third-party connectors rely on customer-supplied credentials. AI-assisted summaries and draft briefs are advisory and should be verified before relying on them in commercial decisions.</p>
              </div>
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-[#211B1D]">4. Fees, renewal & no-refund policy</h2>
                <p>Paid subscriptions, credit packages, add-ons, and marketplace purchases are billed in advance and are non-refundable. Tessera does not offer refunds, partial-period refunds, or credits for unused time. You may cancel automatic renewal at any time; cancellation stops future charges and paid access continues through the end of the current billing period. See the <Link to="/refund-policy" className="font-medium text-[#4B303B] underline">No-Refund Policy</Link>. Nothing in this policy limits any right that applicable law does not allow to be excluded.</p>
              </div>
            </>
          )}
        </div>
      </section>
    </PublicShell>
  );
}
