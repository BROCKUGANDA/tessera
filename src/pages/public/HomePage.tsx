import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  EyeOff,
  Lock,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { PublicShell } from '../../components/layout/PublicShell';
import { ASSETS, EditorialImage } from '../../lib/assets.tsx';
import { Button, useToast } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { demoSandboxEnabled } from '../../lib/sandboxFlag';
import { founderContactEmail } from '../../seo/site';
import { apiJson } from '../../lib/firebase';
import { BILLING_PLANS, PUBLIC_PLAN_KEYS, type PlanKey } from '../../domain/billingAndTools.ts';

const HOME_FAQS = [
  {
    q: 'What is Tessera?',
    a: 'Tessera is an agentic relationship intelligence platform by AI Azimara. It helps investors, founders, enterprises and private communities discover aligned people privately, evaluate fit with explainable matching, request permission and connect only after mutual consent.',
  },
  {
    q: 'How does Tessera protect privacy before an introduction?',
    a: 'Every introduction follows an 18-state, version-locked consent protocol. Counterparty identities stay sealed on the server until every required participant — and any connector — approves the exact proposal version. Direct contact details require a separate post-reveal opt-in.',
  },
  {
    q: 'Does Tessera require access to my email inbox?',
    a: 'No. Tessera works without connecting an inbox. Optional integrations are metadata-first and require customer-supplied OAuth or API credentials.',
  },
  {
    q: 'How much does Tessera cost?',
    a: `Free is $0. Pro is $${BILLING_PLANS.professional.monthlyUsd}/month (${BILLING_PLANS.professional.includedSeats} seat), Business $${BILLING_PLANS.team.monthlyUsd}/month (${BILLING_PLANS.team.includedSeats} seats), Network $${BILLING_PLANS.network.monthlyUsd}/month (${BILLING_PLANS.network.includedSeats} seats). Enterprise is custom-quote only - request an enterprise briefing for a custom quote. Annual billing saves 20%. Every plan includes clear monthly usage allowances and Tessera never sells introduction priority.`,
  },
  {
    q: 'How do I contact the founder?',
    a: `Email ${founderContactEmail()} directly or use the contact or demo request form. Every inquiry is delivered to ${founderContactEmail()} and confirmed by branded email.`,
  },
];

const CAPABILITIES = [
  {
    index: '01',
    title: 'Standing Intentions',
    body: 'Describe who you hope to meet in plain prose—or structure criteria directly with industries, geographies, exclusions, cadence, and expiration dates.',
  },
  {
    index: '02',
    title: 'Explainable Seven-Signal Matching',
    body: 'Every candidate recommendation decomposes into weighted rationale, confidence band, source provenance, and confirmation freshness—never an opaque score.',
  },
  {
    index: '03',
    title: 'Mutual-Consent Protocol',
    body: 'Eighteen explicit lifecycle states govern every introduction. Identities stay sealed until every required party—and any intermediary connector—approves the exact version.',
  },
  {
    index: '04',
    title: 'Interactive Relationship Orbit',
    body: 'Inspect authorized first- and second-degree relationships across six focused perspectives, with shortest warm-path routing and a full tabular view.',
  },
  {
    index: '05',
    title: 'Supervised Agents (Levels 0–3)',
    body: 'Eight specialized agents operate inside strict permission profiles. Unrestricted autonomy does not exist: identity release always requires a human click.',
  },
  {
    index: '06',
    title: 'Institutional Governance',
    body: 'Role-based access, tenant isolation, per-field five-tier visibility, suppression rules, and an append-only SHA-256 hash-chained audit ledger.',
  },
];

const AUDIENCES = [
  {
    to: '/for-investors',
    name: 'Investors & Funds',
    line: 'Source vetted founders, co-investors, and technical diligence advisors across partner networks without exposing confidential deal lists.',
  },
  {
    to: '/for-founders',
    name: 'Founders & Executives',
    line: 'Reach design partners, institutional backers, and senior operators without cold-outbound fatigue or unsolicited exposure.',
  },
  {
    to: '/for-enterprise',
    name: 'Enterprise Teams',
    line: 'Coordinate partner alliances, executive recruiting, and strategic accounts while keeping every colleague’s private contacts sealed by default.',
  },
  {
    to: '/for-communities',
    name: 'Private Communities',
    line: 'Facilitate curated member-to-member introductions at institutional quality with connector approval and consent records.',
  },
  {
    to: '/for-talent',
    name: 'Talent & Advisors',
    line: 'Signal availability selectively for board seats, research collaborations, or advisory mandates on your own terms.',
  },
];

interface HomePlanSummary {
  key: PlanKey;
  name: string;
  monthlyUsd: number | null;
  includedSeats: number;
  tagline?: string;
  description?: string;
}

const FALLBACK_PLANS: HomePlanSummary[] = PUBLIC_PLAN_KEYS.map((key) => {
  const plan = BILLING_PLANS[key];
  return {
    key,
    name: plan.name,
    monthlyUsd: plan.monthlyUsd,
    includedSeats: plan.includedSeats,
    tagline: plan.tagline,
  };
});

function planHref(plan: HomePlanSummary): string {
  if (plan.monthlyUsd == null) return '/request-demo';
  if (plan.monthlyUsd === 0) return '/auth/sign-up';
  return `/checkout?plan=${plan.key}&cycle=monthly&currency=USD`;
}

function planActionLabel(plan: HomePlanSummary): string {
  if (plan.monthlyUsd == null) return 'Request briefing';
  if (plan.monthlyUsd === 0) return 'Start Free';
  return 'Choose & Pay';
}

export function HomePage() {
  const [revealStage, setRevealStage] = useState<'before' | 'after'>('before');
  const [contactOptIn, setContactOptIn] = useState(false);
  const [sandboxDemo, setSandboxDemo] = useState(false);
  const [publicPlans, setPublicPlans] = useState<HomePlanSummary[]>(FALLBACK_PLANS);
  const { startSandbox, authenticating } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    let live = true;
    apiJson<{ plans?: HomePlanSummary[] }>('/api/public/plans')
      .then((data) => {
        if (live && Array.isArray(data.plans) && data.plans.length > 0) setPublicPlans(data.plans);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    demoSandboxEnabled().then((on) => {
      if (live) setSandboxDemo(on);
    });
    return () => {
      live = false;
    };
  }, []);

  const handleExploreDemo = async () => {
    const loaded = await startSandbox('org_admin');
    if (loaded) {
      navigate('/app/home');
      return;
    }
    pushToast('Unable to start the demonstration workspace. Please try again.', 'danger');
  };

  return (
    <PublicShell tone="dark">
      {/* HERO — Atmospheric Private Salon */}
      <section className="relative flex min-h-[calc(100vh-4rem)] max-h-[860px] items-end overflow-hidden bg-salon-aubergine">
        <EditorialImage
          src={ASSETS.heroSalon}
          alt="Dusk burgundy-plaster private salon study bathed in warm champagne lamplight"
          priority
          className="absolute inset-0 h-full w-full"
          imgClassName="object-center scale-[1.01]"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-[#1A0E15]/88 via-[#25161F]/62 to-[#1A0E15]/22"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#1A0E15]/88 via-transparent to-[#1A0E15]/28"
        />

        <div className="relative z-10 mx-auto w-full max-w-[1200px] px-6 pb-14 pt-24 lg:px-8 lg:pb-20">
          <div className="max-w-2xl space-y-6">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-salon-gold">
              By AI Azimara · Mutual-Consent Relationship Intelligence
            </p>
            <h1 className="font-display text-4xl font-normal leading-[1.07] tracking-[-0.02em] text-salon-ivory sm:text-6xl lg:text-[64px]">
              The most valuable relationship is often the one you have not discovered yet.
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-salon-blush sm:text-lg">
              Tessera lets supervised personal agents evaluate private alignment first—bringing two
              people together only after every required participant says yes.
            </p>
            <div className="flex flex-wrap items-center gap-5 pt-2">
              {sandboxDemo ? (
                <Button
                  variant="champagne"
                  size="lg"
                  loading={authenticating}
                  onClick={handleExploreDemo}
                  className="min-w-[200px]"
                >
                  <span>Explore Live Sandbox</span>
                  <ArrowRight className="h-4 w-4" />
                </Button>
              ) : (
                <Link to="/auth/sign-up">
                  <Button variant="champagne" size="lg" className="min-w-[200px]">
                    <span>Start free trial - 2 days</span>
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </Link>
              )}
              <Link
                to="/how-it-works"
                className="inline-flex items-center gap-1.5 border-b border-salon-gold/55 pb-1 text-sm font-medium text-salon-ivory transition-colors hover:border-salon-gold hover:text-salon-gold"
              >
                <span>Read the consent protocol</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
              <Link
                to="/pricing"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-salon-blush transition-colors hover:text-salon-gold"
              >
                <span>View plans & allowances</span>
              </Link>
            </div>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] text-salon-blush/70">
              <span>Two-day free trial on sign-up</span>
              <span aria-hidden="true">·</span>
              <span>No credit card to start</span>
              <span aria-hidden="true">·</span>
              <span>Founder-led: {founderContactEmail()}</span>
            </p>
          </div>

          {/* Quiet horizontal discipline line */}
          <div className="mt-14 grid grid-cols-2 gap-6 border-t border-salon-ivory/15 pt-6 text-xs text-salon-blush/85 sm:grid-cols-4">
            <div>
              <p className="font-mono text-salon-gold">01</p>
              <p className="mt-1 text-salon-ivory">Discover privately</p>
            </div>
            <div>
              <p className="font-mono text-salon-gold">02</p>
              <p className="mt-1 text-salon-ivory">Evaluate transparently</p>
            </div>
            <div>
              <p className="font-mono text-salon-gold">03</p>
              <p className="mt-1 text-salon-ivory">Request permission</p>
            </div>
            <div>
              <p className="font-mono text-salon-gold">04</p>
              <p className="mt-1 text-salon-ivory">Connect mutually</p>
            </div>
          </div>
        </div>
      </section>

      {/* THESIS — Burgundy Editorial Monograph */}
      <section className="salon-wine-sheet border-t border-salon-ivory/10 py-20 text-salon-ivory lg:py-28">
        <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-6 lg:grid-cols-12 lg:px-8">
          <div className="space-y-8 lg:col-span-7">
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-salon-gold">
                The Premise
              </p>
              <h2 className="font-display text-3xl font-normal leading-[1.15] tracking-[-0.015em] sm:text-4xl lg:text-[42px]">
                Attention is scarce. Permission is the real frontier.
              </h2>
            </div>

            <div className="grid gap-6 text-[15px] leading-[1.7] text-salon-blush sm:grid-cols-2">
              <p>
                Most consequential professional relationships still depend on luck—who attended the
                same dinner, who surfaced in a noisy feed, or who happened to know a shared
                intermediary. A follow carries almost no weight, and cold outbound goes unread.
              </p>
              <p>
                A better architecture works quietly in the background: your agent evaluates what
                you are seeking against strictly authorized context, compares overlap privately,
                and proposes an introduction only when both sides stand to benefit—and both agree.
              </p>
            </div>

            <div className="border-t border-salon-ivory/15 pt-5 text-xs text-salon-blush/80">
              No public feed · No cold-email automation · No contact resale · No paid priority
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="mx-auto max-w-[380px] overflow-hidden rounded-[4px] border border-salon-ivory/18 shadow-2xl">
              <EditorialImage
                src={ASSETS.referenceEssay}
                alt="Editorial essay arguing that agents close the gap between people who should know each other through private permissioned discovery"
                tone="wine"
                className="aspect-[4/5]"
                imgClassName="object-top"
              />
            </div>
            <p className="mt-3 text-center text-[11px] text-salon-blush/70">
              Editorial inspiration · Erik Torenberg, <em>Big Ideas for 2027</em> (a16z)
            </p>
          </div>
        </div>
      </section>

      {/* INTERACTIVE BLIND CONSENT SIMULATOR — Warm Ivory */}
      <section className="force-light bg-salon-ivory py-20 text-[#211B1D] lg:py-28">
        <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
          <div className="grid gap-12 lg:grid-cols-12 lg:items-start">
            <div className="space-y-6 lg:col-span-5">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8E623B]">
                The Tessera Protocol
              </p>
              <h2 className="font-display text-3xl font-normal leading-[1.15] tracking-[-0.015em] text-[#211B1D] sm:text-4xl">
                Blind until both halves meet.
              </h2>
              <p className="text-sm leading-relaxed text-[#4E3D41] sm:text-[15px]">
                Named after the classical <em>tessera hospitalis</em>—a hospitality token broken in
                two and reunited only to confirm mutual recognition—Tessera withholds identifying
                details on the server until every required participant approves the exact proposal
                version.
              </p>
              <EditorialImage
                src={ASSETS.brassToken}
                alt="Two halves of a brushed champagne-brass circular tessera token resting slightly apart on deep wine archival paper"
                tone="wine"
                className="aspect-[4/3] rounded-[4px] border border-[#DFD2C5]"
              />
            </div>

            <div className="lg:col-span-7">
              <div className="rounded-[6px] border border-[#DFD2C5] bg-white p-6 sm:p-8">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5D9CD] pb-5">
                  <div>
                    <p className="font-mono text-[11px] uppercase tracking-[0.1em] text-[#8E623B]">
                      Proposal v1 · Interactive preview
                    </p>
                    <h3 className="mt-1 text-base font-semibold text-[#211B1D]">
                      Grid-scale storage Series A introduction
                    </h3>
                  </div>
                  <div
                    role="group"
                    aria-label="Preview disclosure stage"
                    className="inline-flex rounded-[4px] border border-[#DFD2C5] bg-[#F5EFE8] p-1"
                  >
                    <button
                      type="button"
                      aria-pressed={revealStage === 'before'}
                      onClick={() => {
                        setRevealStage('before');
                        setContactOptIn(false);
                      }}
                      className={`rounded-[3px] px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        revealStage === 'before'
                          ? 'bg-[#4B303B] text-[#FBF7F2]'
                          : 'text-[#5A474C] hover:text-[#211B1D]'
                      }`}
                    >
                      Before approval
                    </button>
                    <button
                      type="button"
                      aria-pressed={revealStage === 'after'}
                      onClick={() => setRevealStage('after')}
                      className={`rounded-[3px] px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        revealStage === 'after'
                          ? 'bg-[#265C44] text-[#FBF7F2]'
                          : 'text-[#5A474C] hover:text-[#211B1D]'
                      }`}
                    >
                      After mutual approval
                    </button>
                  </div>
                </div>

                {/* Counterparty card */}
                <div className="mt-6 grid gap-5 sm:grid-cols-2">
                  <div className="space-y-3 border-b border-[#E5D9CD] pb-5 sm:border-b-0 sm:border-r sm:pb-0 sm:pr-5">
                    <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#265C44]">
                      <UserCheck className="h-3.5 w-3.5" />
                      <span>You · Approved v1</span>
                    </p>
                    <div>
                      <p className="text-sm font-semibold text-[#211B1D]">Elena Vance</p>
                      <p className="text-xs text-[#614E53]">Managing Partner · Meridian Capital</p>
                    </div>
                    <p className="text-xs leading-relaxed text-[#4E3D41]">
                      Seeking European grid-scale energy storage founders raising Series A with
                      utility pilot contracts.
                    </p>
                  </div>

                  <div className="space-y-3">
                    {revealStage === 'before' ? (
                      <>
                        <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5B3548]">
                          <EyeOff className="h-3.5 w-3.5" />
                          <span>Counterparty · Identity sealed</span>
                        </p>
                        <div>
                          <p className="text-sm font-semibold text-[#211B1D]">
                            Chief Executive, Grid Storage Startup
                          </p>
                          <p className="text-xs text-[#614E53]">
                            Undisclosed company · DACH region · Series A
                          </p>
                        </div>
                        <p className="text-xs leading-relaxed text-[#4E3D41]">
                          Name, company, and direct contact address are omitted from the API
                          response until both sides approve v1. Declining never reveals who they
                          were.
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#265C44]">
                          <Check className="h-3.5 w-3.5" />
                          <span>Counterparty · Approved v1</span>
                        </p>
                        <div>
                          <p className="text-sm font-semibold text-[#211B1D]">Dr. Henrik Lindholm</p>
                          <p className="text-xs text-[#614E53]">
                            Co-Founder & CEO · NordVolt Storage (Zurich)
                          </p>
                        </div>
                        <div className="border-t border-[#E5D9CD] pt-3">
                          <label className="flex items-start gap-2.5 text-xs text-[#4E3D41] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={contactOptIn}
                              onChange={(e) => setContactOptIn(e.target.checked)}
                              className="mt-0.5 accent-[#4B303B]"
                            />
                            <span>
                              Separately authorize direct email exchange inside the room
                            </span>
                          </label>
                          <p className="mt-2 font-mono text-[11px] text-[#614E53]">
                            {contactOptIn
                              ? 'Direct email shared: h.lindholm@nordvolt.example (demo)'
                              : 'Direct email remains hidden until separately enabled.'}
                          </p>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                <div className="mt-6 border-t border-[#E5D9CD] pt-5">
                  <p className="text-xs font-semibold text-[#211B1D]">Shared overlap signals</p>
                  <ul className="mt-2.5 space-y-1.5 text-xs text-[#4E3D41]">
                    <li className="flex items-center justify-between gap-4">
                      <span>Sector & stage fit: Climate / Grid storage · Series A</span>
                      <span className="font-mono tabular-nums text-[#8E623B]">94 / 100</span>
                    </li>
                    <li className="flex items-center justify-between gap-4">
                      <span>Reciprocal need: Lead investor mandate matches active round</span>
                      <span className="font-mono tabular-nums text-[#8E623B]">91 / 100</span>
                    </li>
                    <li className="flex items-center justify-between gap-4">
                      <span>Geography & warm path: Europe · Confirmed 2-hop intermediary</span>
                      <span className="font-mono tabular-nums text-[#8E623B]">88 / 100</span>
                    </li>
                  </ul>
                </div>
              </div>
              <p className="mt-3 text-xs text-[#614E53]">
                Illustrative synthetic example. Sign up for the two-day free trial to try the full
                transactional state machine.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* CAPABILITIES — Ruled editorial ledger */}
      <section className="force-light border-t border-[#DFD2C5] bg-[#EEE4DB] py-20 text-[#211B1D] lg:py-24">
        <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 border-b border-[#CFC0B1] pb-8 md:flex-row md:items-end">
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8E623B]">
                Capabilities
              </p>
              <h2 className="font-display text-3xl font-normal leading-tight sm:text-4xl">
                Built like institutional infrastructure.
              </h2>
            </div>
            <Link
              to="/product"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#4B303B] hover:underline"
            >
              <span>Explore full platform</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="grid divide-y divide-[#CFC0B1] md:grid-cols-2 md:divide-y-0 lg:grid-cols-3">
            {CAPABILITIES.map((cap, idx) => (
              <div
                key={cap.index}
                className={`space-y-3 py-8 md:pr-8 ${idx >= 3 ? 'lg:border-t lg:border-[#CFC0B1]' : ''} ${idx % 3 !== 0 ? 'lg:border-l lg:border-[#CFC0B1] lg:pl-8' : ''}`}
              >
                <p className="font-mono text-xs text-[#8E623B]">{cap.index}</p>
                <h3 className="text-lg font-semibold tracking-[-0.01em] text-[#211B1D]">
                  {cap.title}
                </h3>
                <p className="text-sm leading-relaxed text-[#4E3D41]">{cap.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* A2A VS MCP ARCHITECTURE — Deep Aubergine */}
      <section className="salon-grain py-20 text-salon-ivory lg:py-28">
        <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-6 lg:grid-cols-12 lg:px-8">
          <div className="lg:col-span-5">
            <EditorialImage
              src={ASSETS.twoDoors}
              alt="Two recessed plum-limestone arched doorways framing a warm private passage"
              className="aspect-[4/3] rounded-[4px] border border-salon-ivory/15"
            />
          </div>
          <div className="space-y-8 lg:col-span-7">
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-salon-gold">
                Protocol Separation
              </p>
              <h2 className="font-display text-3xl font-normal leading-tight sm:text-4xl">
                Two strict protocols. Never conflated.
              </h2>
              <p className="text-sm leading-relaxed text-salon-blush sm:text-[15px]">
                Tessera separates external agent coordination from internal data access so no
                outside agent can ever inspect a colleague’s mailbox, notes, or private graph.
              </p>
            </div>

            <div className="grid gap-6 border-t border-salon-ivory/15 pt-6 sm:grid-cols-2">
              <div className="space-y-2">
                <p className="font-mono text-xs uppercase tracking-[0.1em] text-salon-gold">
                  A2A · Across boundaries
                </p>
                <h3 className="text-base font-semibold text-salon-ivory">
                  Agent-to-Agent Negotiation
                </h3>
                <p className="text-sm leading-relaxed text-salon-blush/85">
                  Signed, purpose-bound blind overlap queries exchanged with allowlisted external
                  agents. Enforces timestamp windows, single-use nonce replay rejection, and
                  manual trust review.
                </p>
              </div>
              <div className="space-y-2">
                <p className="font-mono text-xs uppercase tracking-[0.1em] text-salon-gold">
                  MCP · Inside your boundary
                </p>
                <h3 className="text-base font-semibold text-salon-ivory">
                  Model Context Protocol Tools
                </h3>
                <p className="text-sm leading-relaxed text-salon-blush/85">
                  Policy-gated, least-privilege access to your own authorized tools and records.
                  Sensitive scopes such as reading email bodies default to denied unless explicitly
                  granted.
                </p>
              </div>
            </div>

            <Link
              to="/security"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-salon-gold hover:underline"
            >
              <span>Inspect security architecture</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </section>

      {/* AUDIENCES — Editorial index */}
      <section className="force-light bg-salon-ivory py-20 text-[#211B1D] lg:py-24">
        <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
          <div className="max-w-xl space-y-2">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8E623B]">
              Who It Serves
            </p>
            <h2 className="font-display text-3xl font-normal sm:text-4xl">
              Designed for high-trust disciplines.
            </h2>
          </div>

          <ul className="mt-10 divide-y divide-[#DFD2C5] border-y border-[#DFD2C5]">
            {AUDIENCES.map((aud) => (
              <li key={aud.to}>
                <Link
                  to={aud.to}
                  className="group grid items-center gap-4 py-6 transition-colors hover:bg-[#F1E8DF]/60 sm:px-3 md:grid-cols-12"
                >
                  <span className="font-display text-xl text-[#211B1D] group-hover:text-[#4B303B] md:col-span-4">
                    {aud.name}
                  </span>
                  <span className="text-sm leading-relaxed text-[#4E3D41] md:col-span-7">
                    {aud.line}
                  </span>
                  <span className="flex justify-start text-[#4B303B] md:col-span-1 md:justify-end">
                    <ArrowUpRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* INSTITUTIONAL TRUST — Atrium banner */}
      <section className="relative overflow-hidden bg-[#1D1118] py-24 text-salon-ivory">
        <EditorialImage
          src={ASSETS.atriumLight}
          alt="Moody European institutional library atrium with tall arched windows and calm daylight"
          className="absolute inset-0 h-full w-full"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-[#1B0F16]/82"
        />
        <div className="relative z-10 mx-auto max-w-[1200px] px-6 lg:px-8">
          <div className="max-w-xl space-y-3">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-salon-gold">
              Verifiable Safeguards
            </p>
            <h2 className="font-display text-3xl font-normal sm:text-4xl">
              Trust engineered into the database layer.
            </h2>
          </div>

          <div className="mt-12 grid gap-8 border-t border-salon-ivory/20 pt-8 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: Lock, title: 'Strict tenant isolation', text: 'Every workspace record is scoped server-side to its verified organization and role.' },
              { icon: ShieldCheck, title: 'Four-level autonomy cap', text: 'Agents run strictly from Level 0 (manual) to Level 3 (drafting). No autonomous approvals.' },
              { icon: EyeOff, title: 'Metadata-first sync', text: 'No mandatory inbox access. Optional connectors request minimal scopes with honest status.' },
              { icon: Check, title: 'Hash-chained audit log', text: 'Every consent, policy update, and agent action is linked in a SHA-256 verifiable ledger.' },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="space-y-2.5">
                  <Icon className="h-4 w-4 text-salon-gold" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-salon-ivory">{item.title}</h3>
                  <p className="text-xs leading-relaxed text-salon-blush/85">{item.text}</p>
                </div>
              );
            })}
          </div>
          <p className="mt-8 text-xs text-salon-blush/65">
            Note: Tessera is engineered for institutional privacy controls; independent third-party
            certifications are not claimed until formally audited.
          </p>
        </div>
      </section>

      {/* PRICING SNAPSHOT */}
      <section className="force-light bg-salon-ivory py-20 text-[#211B1D] lg:py-24">
        <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 border-b border-[#DFD2C5] pb-8 sm:flex-row sm:items-end">
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8E623B]">
                Commercial Editions
              </p>
              <h2 className="font-display text-3xl font-normal sm:text-4xl">
                Transparent tiers. Never paid priority.
              </h2>
            </div>
            <Link to="/pricing" className="text-sm font-medium text-[#4B303B] hover:underline">
              Compare full limits →
            </Link>
          </div>

          <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {publicPlans.map((plan) => {
              const custom = plan.monthlyUsd == null;
              const free = plan.monthlyUsd === 0;
              const price =
                plan.monthlyUsd == null
                  ? 'Custom'
                  : plan.monthlyUsd === 0
                    ? 'Free'
                    : `$${plan.monthlyUsd.toLocaleString('en-US')}`;
              const unit = custom ? 'quote' : free ? '' : '/ month';
              const seats = plan.includedSeats === 1 ? '1 seat' : `Up to ${plan.includedSeats} seats`;
              const note = plan.tagline || plan.description || '';
              return (
                <div
                  key={plan.key}
                  className="card-lift flex flex-col justify-between rounded-[8px] border border-[#DFD2C5] bg-white p-6 hover:border-[#B9A18F]"
                >
                  <div className="space-y-3">
                    <h3 className="text-base font-semibold text-[#211B1D]">{plan.name}</h3>
                    <p className="font-mono text-2xl font-semibold tabular-nums text-[#211B1D]">
                      {price}
                      {unit ? <span className="text-xs font-normal text-[#614E53]"> {unit}</span> : null}
                    </p>
                    <p className="text-xs font-medium text-[#8E623B]">{seats}</p>
                    <p className="text-xs leading-relaxed text-[#4E3D41]">{note}</p>
                  </div>
                  <Link to={planHref(plan)} className="mt-6">
                    <Button variant="secondary" size="sm" className="w-full">
                      {planActionLabel(plan)}
                    </Button>
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ANSWERS — AEO / FAQ */}
      <section className="force-light border-t border-[#DFD2C5] bg-[#F1E8DF] py-20 text-[#211B1D] lg:py-24">
        <div className="mx-auto grid max-w-[1200px] gap-10 px-6 lg:grid-cols-12 lg:px-8">
          <div className="space-y-3 lg:col-span-4">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8E623B]">
              Clear Answers
            </p>
            <h2 className="font-display text-3xl font-normal leading-tight sm:text-4xl">
              What people ask before entering the room.
            </h2>
            <p className="text-sm leading-relaxed text-[#4E3D41]">
              Prefer a direct conversation? Write to the founder at{' '}
              <a href={`mailto:${founderContactEmail()}`} className="font-medium text-[#4B303B] underline decoration-[#8E623B]/50 underline-offset-2">
                {founderContactEmail()}
              </a>
              .
            </p>
          </div>
          <div className="divide-y divide-[#CFC0B1] border-y border-[#CFC0B1] lg:col-span-8">
            {HOME_FAQS.map((item) => (
              <details key={item.q} className="group py-5 open:pb-6">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-left text-base font-semibold text-[#211B1D] marker:content-none [&::-webkit-details-marker]:hidden">
                  <span>{item.q}</span>
                  <span
                    aria-hidden="true"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#CFC0B1] bg-white text-lg font-normal leading-none text-[#8E623B] transition-transform group-open:rotate-45"
                  >
                    +
                  </span>
                </summary>
                <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[#4E3D41]">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* CLOSING INVITATION */}
      <section className="salon-grain border-t border-salon-ivory/10 py-20 text-salon-ivory lg:py-24">
        <div className="mx-auto flex max-w-[1200px] flex-col items-start justify-between gap-8 px-6 lg:flex-row lg:items-end lg:px-8">
          <div className="max-w-xl space-y-3">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-salon-gold">
              Begin Privately
            </p>
            <h2 className="font-display text-3xl font-normal leading-tight sm:text-5xl">
              Build relationships that compound—without trading away privacy.
            </h2>
            <p className="text-sm leading-relaxed text-salon-blush">
              Start your two-day free trial, compare plans, or write directly to the founder at{' '}
              <a href={`mailto:${founderContactEmail()}`} className="text-salon-gold underline underline-offset-4">
                {founderContactEmail()}
              </a>
              .
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link to="/auth/sign-up">
              <Button variant="champagne" size="lg">
                Start free trial
              </Button>
            </Link>
            <Link to="/pricing">
              <Button variant="outline-light" size="lg">
                Compare plans
              </Button>
            </Link>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}
