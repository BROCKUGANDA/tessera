import {
  BILLING_PLANS,
  PUBLIC_PLAN_KEYS,
  type BillingPlanDef,
  type PlanEntitlement,
  type PlanKey,
} from '../domain/billingAndTools.ts';
import {
  PLAN_ACTIVE_STANDING_INTENTS,
  PLAN_RETENTION_DAY_CAPS,
  PLAN_USAGE_LIMITS,
  planFeatureAvailable,
  type PlanFeature,
} from '../domain/entitlements.ts';

export type SeoPricingPlan = Pick<BillingPlanDef, 'name' | 'monthlyUsd' | 'includedSeats' | 'tagline' | 'activeIntentsLimit' | 'retentionLabel'> & {
  key?: PlanKey;
  bestFor?: string;
  /** Live normalized entitlements from the public catalog; falls back to static plan definitions. */
  entitlements?: readonly PlanEntitlement[];
  commercialTerms?: readonly string[];
};

const SEO_FEATURE_LABELS: ReadonlyArray<[PlanFeature, string]> = [
  ['csvVcardImport', 'shared org graph and CSV/vCard import'],
  ['apiKeysWebhooks', 'API keys and signed webhooks'],
  ['a2aGatewayAllowlist', 'allowlisted A2A gateway'],
  ['oidcSso', 'OIDC SSO readiness'],
  ['samlScim', 'SAML 2.0 and SCIM 2.0 provisioning'],
  ['complianceWorkbench', 'compliance readiness workbench'],
  ['curatedSalonsReferrals', 'curated salons, referrals and endorsements'],
];

function planKeyForSeo(plan: SeoPricingPlan): PlanKey | null {
  if (plan.key) return plan.key;
  return PUBLIC_PLAN_KEYS.find((key) => BILLING_PLANS[key].name === plan.name) ?? null;
}

function seoCount(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString('en-US');
}

/**
 * Plain-language allowance summary shared by FAQ copy and Offer descriptions.
 * Uses the live catalog entitlements when present and the enforced static
 * domain limits otherwise, so structured data never advertises stale numbers.
 */
function seoAllowanceSummary(plan: SeoPricingPlan): string {
  const key = planKeyForSeo(plan);
  const entitlements = plan.entitlements ?? [];
  const byKey = new Map(entitlements.map((entry) => [entry.key, entry]));
  const staticLimits = key ? PLAN_USAGE_LIMITS[key] : null;

  const seatsEntry = byKey.get('seats');
  const seatsText = seatsEntry?.value ?? `${plan.includedSeats} ${plan.includedSeats === 1 ? 'seat' : 'seats'}`;

  const intentsEntry = byKey.get('active_standing_intents');
  let intentsText: string;
  if (intentsEntry) {
    if (intentsEntry.unlimited) {
      intentsText = 'unlimited standing intentions';
    } else {
      const n = intentsEntry.limit ?? 0;
      intentsText = `${seoCount(n)} active standing ${n === 1 ? 'intention' : 'intentions'}`;
    }
  } else if (key) {
    const n = PLAN_ACTIVE_STANDING_INTENTS[key];
    intentsText = Number.isFinite(n)
      ? `${seoCount(n)} active standing ${n === 1 ? 'intention' : 'intentions'}`
      : 'unlimited standing intentions';
  } else {
    intentsText = plan.activeIntentsLimit.toLowerCase();
  }

  const retentionEntry = byKey.get('retention_days');
  let retentionText: string;
  if (retentionEntry) {
    retentionText = retentionEntry.value.startsWith('Custom retention')
      ? retentionEntry.value.toLowerCase()
      : `${retentionEntry.limit ?? retentionEntry.value}-day audit retention`;
  } else if (key === 'enterprise') {
    retentionText = 'custom retention up to 10 years';
  } else if (key) {
    retentionText = `${PLAN_RETENTION_DAY_CAPS[key]}-day audit retention`;
  } else {
    retentionText = plan.retentionLabel.toLowerCase();
  }

  const usage = (
    metric: keyof typeof PLAN_USAGE_LIMITS['free'],
    singular: string,
    plural: string,
    perMonth: boolean,
  ): string => {
    const suffix = perMonth ? '/month' : '';
    const formatted = (n: number) => `${seoCount(n)} ${n === 1 ? singular : plural}${suffix}`;
    const entry = byKey.get(metric);
    if (entry) {
      if (entry.unlimited) return `unlimited ${plural}${suffix}`;
      if (!entry.included || !entry.limit) return `0 ${plural}${suffix}`;
      return formatted(entry.limit);
    }
    const n = staticLimits?.[metric];
    if (n == null) return '';
    return n <= 0 ? `0 ${plural}${suffix}` : formatted(n);
  };

  const parts = [
    seatsText,
    intentsText,
    usage('active_agents', 'active agent', 'active agents', false),
    usage('discovery_runs', 'discovery run', 'discovery runs', true),
    usage('mutual_intros', 'mutual introduction', 'mutual introductions', true),
    usage('a2a_requests', 'A2A request', 'A2A requests', true),
    usage('ai_tasks', 'AI task', 'AI tasks', true),
    retentionText,
  ].filter(Boolean);
  return `includes ${parts.join(', ')}`;
}

function seoOfferDescription(plan: SeoPricingPlan): string {
  const key = planKeyForSeo(plan);
  const byKey = new Map((plan.entitlements ?? []).map((entry) => [entry.key, entry]));
  const includedFeatures = SEO_FEATURE_LABELS.filter(([feature]) => {
    const entry = byKey.get(feature);
    return entry ? entry.included : key ? planFeatureAvailable(key, feature) : false;
  }).map(([, label]) => label);
  const terms = plan.commercialTerms?.length
    ? plan.commercialTerms
    : key === 'enterprise'
      ? BILLING_PLANS.enterprise.highlights.filter((item) => /DPA/i.test(item))
      : [];
  const extras = [...includedFeatures, ...terms];
  const tail = extras.length > 0 ? ` Also includes ${extras.join(', ')}.` : '';
  return `${plan.tagline} Plan ${seoAllowanceSummary(plan)}.${tail}`;
}
export const SITE_ORIGIN = 'https://tessera.aiazimara.com';
export const SITE_NAME = 'Tessera by AI Azimara';
export const FOUNDER_EMAIL = 'founder@aiazimara.com';

declare const __PUBLIC_FOUNDER_EMAIL__: string | undefined;

/** Routed founder inbox: env reroute (FOUNDER_EMAIL / SUPPORT_OPS_EMAIL) wins over
 *  the compile-time default so ops reroutes reach every mailto and refusal copy. */
export function founderContactEmail(): string {
  // Vite injects the build-time public contact email into both the SSR and
  // browser bundles. Reading process.env here at SSR time made the server
  // render the configured inbox while the browser rendered the fallback,
  // which produced React hydration error #418 on every page containing this
  // address. The env fallback remains for Node-only callers and tests.
  if (typeof __PUBLIC_FOUNDER_EMAIL__ === 'string') {
    const bundled = __PUBLIC_FOUNDER_EMAIL__.trim();
    if (bundled) return bundled;
  }
  if (typeof process === 'undefined' || !process.env) return FOUNDER_EMAIL;
  const raw = process.env['FOUNDER_EMAIL'] || process.env['SUPPORT_OPS_EMAIL'] || FOUNDER_EMAIL;
  return String(raw ?? '').trim() || FOUNDER_EMAIL;
}
export const OG_IMAGE = `${SITE_ORIGIN}/og-image.png`;

export interface FaqItem {
  q: string;
  a: string;
}

/**
 * Single source of truth for the visible homepage FAQ and its FAQPage JSON-LD.
 * Keeping both in one place prevents answer-engine structured data from drifting
 * away from the copy a visitor actually sees.
 */
export function getHomeFaqs(): FaqItem[] {
  const pro = BILLING_PLANS.professional;
  const team = BILLING_PLANS.team;
  const network = BILLING_PLANS.network;
  const facts = (key: PlanKey): string =>
    seoAllowanceSummary({ ...BILLING_PLANS[key], key });
  const usd = (value: number | null): string => (value == null ? 'custom' : `$${value.toLocaleString('en-US')}`);
  return [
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
      a: `Free is $0 (${facts('free')}). Pro is ${usd(pro.monthlyUsd)}/month (${facts('professional')}). Business is ${usd(team.monthlyUsd)}/month (${facts('team')}). Network is ${usd(network.monthlyUsd)}/month (${facts('network')}). Enterprise is custom-quote only (${facts('enterprise')}) and adds SAML 2.0 + SCIM 2.0 provisioning and DPA support. Annual billing saves 20%. Every plan includes mutual-consent rooms, templates/meetings/.ics export and agent autonomy Levels 0–3, and Tessera never sells introduction priority.`,
    },
    {
      q: 'How do I contact the founder?',
      a: `Email ${founderContactEmail()} directly or use the contact or demo request form. Every inquiry is delivered to ${founderContactEmail()} and confirmed by branded email.`,
    },
  ];
}

export interface RouteSeoEntry {
  title: string;
  description: string;
  keywords: string;
  priority: number;
  changefreq: 'weekly' | 'monthly' | 'yearly';
  noindex?: boolean;
}

export const PUBLIC_ROUTES: Record<string, RouteSeoEntry> = {
  '/': {
    title: 'Tessera — Agentic Relationship Intelligence by AI Azimara',
    description:
      'Tessera is mutual-consent relationship intelligence for investors, founders, enterprises and private communities. Discover privately, evaluate with explainable matching, request permission and connect only when everyone agrees.',
    keywords:
      'agentic relationship intelligence, mutual consent introductions, private professional network, explainable matching, relationship intelligence platform, AI Azimara, Tessera',
    priority: 1,
    changefreq: 'weekly',
  },
  '/product': {
    title: 'Product Overview — Private Discovery & Mutual Introductions | Tessera',
    description:
      'Explore Tessera’s platform: standing intentions, explainable seven-signal matching, the 18-state consent protocol, Relationship Orbit, supervised agents and enterprise governance.',
    keywords:
      'relationship intelligence product, consent protocol, explainable matching, supervised agents, relationship orbit, private network software',
    priority: 0.9,
    changefreq: 'monthly',
  },
  '/how-it-works': {
    title: 'How It Works — The 18-State Mutual Consent Protocol | Tessera',
    description:
      'See how Tessera keeps identities sealed until every required participant approves the exact proposal version, with connector gates, version locks and separate contact-sharing consent.',
    keywords:
      'mutual consent protocol, blind introduction workflow, consent state machine, connector gated introduction, private introductions',
    priority: 0.9,
    changefreq: 'monthly',
  },
  '/for-investors': {
    title: 'Relationship Intelligence for Investors & Funds | Tessera',
    description:
      'Surface high-conviction founders, co-investors and diligence advisors without exposing your pipeline. Mandate-driven discovery with partner privacy preserved.',
    keywords:
      'investor sourcing platform, private deal flow, venture fund relationship intelligence, co-investor introductions, founder discovery',
    priority: 0.8,
    changefreq: 'monthly',
  },
  '/for-founders': {
    title: 'Relationship Intelligence for Founders & Executives | Tessera',
    description:
      'Meet aligned investors, design partners and senior operators through mutually approved introductions — without cold outbound or unsolicited exposure.',
    keywords:
      'founder investor introductions, executive networking, warm introductions, private fundraising network, founder relationships',
    priority: 0.8,
    changefreq: 'monthly',
  },
  '/for-enterprise': {
    title: 'Enterprise Relationship Intelligence, SSO/SCIM & Governance | Tessera',
    description:
      'Coordinate partner alliances, executive recruiting and strategic accounts while keeping every colleague’s private contacts sealed by default. SSO, SCIM, audit ledger and retention controls.',
    keywords:
      'enterprise relationship intelligence, SSO SCIM, partner alliance software, executive recruiting network, enterprise governance, audit ledger',
    priority: 0.8,
    changefreq: 'monthly',
  },
  '/for-communities': {
    title: 'Curated Member Introductions for Private Communities | Tessera',
    description:
      'Run member-to-member introductions for investor guilds, alumni networks and fellowships with connector-gated stewardship and consent records.',
    keywords:
      'private community matching, membership network software, curated introductions, alumni network matching, guild member matching',
    priority: 0.8,
    changefreq: 'monthly',
  },
  '/for-talent': {
    title: 'Board Seats, Advisory Mandates & Research Collaborations | Tessera',
    description:
      'Signal availability selectively for board seats, advisory mandates and research collaborations — and stay in control of who can reach you.',
    keywords:
      'board seat opportunities, advisory mandates, executive talent network, research collaborations, private talent matching',
    priority: 0.8,
    changefreq: 'monthly',
  },
  '/trust': {
    title: 'Trust, Privacy & Mutual Consent | Tessera',
    description:
      'Read Tessera’s privacy commitments: zero unconsented disclosure, tenant isolation, metadata-first integrations, no contact resale, no paid introduction priority and a verifiable audit ledger.',
    keywords:
      'trust center, privacy-first relationship intelligence, mutual consent privacy, data protection, no contact resale',
    priority: 0.8,
    changefreq: 'monthly',
  },
  '/security': {
    title: 'Security Architecture & Controls | Tessera',
    description:
      'A factual overview of Tessera’s security controls: first-party email/password authentication with RBAC, tenant-scoped PostgreSQL access, hash-chained audit logs, A2A replay protection and prompt-injection hygiene.',
    keywords:
      'relationship intelligence security, tenant isolation, audit hash chain, A2A security, prompt injection protection, secure introductions',
    priority: 0.8,
    changefreq: 'monthly',
  },
  '/security/whitepaper': {
    title: 'Security Whitepaper | Tessera by AI Azimara',
    description:
      'Tessera security whitepaper for enterprise security review: identity and sessions, tenant isolation and RLS, mutual-consent disclosure, AI and A2A controls, billing security, and compliance honesty.',
    keywords:
      'Tessera security whitepaper, vendor security review, relationship intelligence security, tenant isolation, RLS, security questionnaire',
    priority: 0.7,
    changefreq: 'monthly',
  },
  '/integrations': {
    title: 'Integrations — Optional, Metadata-First by Design | Tessera',
    description:
      'Tessera works without connecting an inbox. Optional customer-credentialed adapters cover Google Workspace, Microsoft 365, Salesforce, HubSpot, Slack, SAML/OIDC SSO and SCIM.',
    keywords:
      'relationship intelligence integrations, Google Workspace metadata, Microsoft 365, Salesforce, HubSpot, Slack, SAML, SCIM',
    priority: 0.7,
    changefreq: 'monthly',
  },
  '/pricing': {
    title: 'Pricing & Editions — Free, Pro, Business, Network, Enterprise | Tessera',
    description:
      'Compare current Tessera plans: seats, active agents, discovery runs, mutual introductions, A2A requests, AI tasks, audit retention, SSO/SCIM and enterprise terms. Enterprise is custom-quote only. Paid subscriptions are non-refundable. Tessera never sells paid introduction priority.',
    keywords:
      'Tessera pricing, relationship intelligence pricing, private network software pricing, consent platform plans, enterprise SSO plans',
    priority: 0.9,
    changefreq: 'weekly',
  },
  '/about': {
    title: 'About Tessera & AI Azimara',
    description:
      'Tessera is an independent venture by AI Azimara building mutual-consent relationship intelligence for high-trust professional networks.',
    keywords: 'AI Azimara, Tessera, relationship intelligence company, mutual consent technology',
    priority: 0.6,
    changefreq: 'yearly',
  },
  '/contact': {
    title: 'Contact Tessera — Speak with the Founder | AI Azimara',
    description:
      `Questions about architecture, partnerships, security reviews or licensing? Contact Tessera founder at ${founderContactEmail()} or send a concise note through the contact form.`,
    keywords: 'contact Tessera, AI Azimara contact, founder email, relationship intelligence inquiry',
    priority: 0.6,
    changefreq: 'monthly',
  },
  '/request-demo': {
    title: 'Request a Private Tessera Walkthrough | AI Azimara',
    description:
      `Request a tailored Tessera briefing for your organization. Share governance requirements and network scope; every request reaches ${founderContactEmail()}.`,
    keywords: 'Tessera demo, request walkthrough, enterprise relationship intelligence demo, private briefing',
    priority: 0.8,
    changefreq: 'monthly',
  },
  '/status': {
    title: 'System Status & Availability | Tessera',
    description: 'Live availability probe for Tessera core services, PostgreSQL, AI orchestration and billing gateway.',
    keywords: 'Tessera status, platform availability, system status',
    priority: 0.4,
    changefreq: 'weekly',
  },
  '/changelog': {
    title: 'Changelog & Release Notes | Tessera',
    description: 'Architectural milestones, governance controls and workflow expansions shipped in Tessera.',
    keywords: 'Tessera changelog, release notes, product updates',
    priority: 0.5,
    changefreq: 'weekly',
  },
  '/privacy': {
    title: 'Privacy Notice | Tessera by AI Azimara',
    description: 'How Tessera collects, uses, protects and retains personal data, and how to exercise your privacy rights.',
    keywords: 'Tessera privacy notice, data protection, privacy rights, AI Azimara privacy',
    priority: 0.3,
    changefreq: 'yearly',
  },
  '/cookies': {
    title: 'Cookie Policy | Tessera by AI Azimara',
    description: 'The first-party cookies and browser storage Tessera uses today, and the advertising or analytics cookies we deliberately do not use.',
    keywords: 'Tessera cookie policy, browser storage, essential cookies, privacy notice',
    priority: 0.3,
    changefreq: 'yearly',
  },
  '/terms': {
    title: 'Terms of Service | Tessera by AI Azimara',
    description: 'Terms governing access to Tessera’s relationship intelligence platform and subscription services, including billing, cancellation and the no-refund policy.',
    keywords: 'Tessera terms of service, platform terms, AI Azimara terms',
    priority: 0.3,
    changefreq: 'yearly',
  },
  '/refund-policy': {
    title: 'No-Refund Policy | Tessera by AI Azimara',
    description:
      'Tessera has a no-refund policy: all payments are final and non-refundable, and no refunds are offered for subscriptions, credit packages, add-ons or marketplace purchases.',
    keywords: 'Tessera refund policy, no refunds, non-refundable subscription, cancellation policy, billing policy',
    priority: 0.3,
    changefreq: 'yearly',
  },
};

const AUTH_TITLES: Record<string, string> = {
  '/checkout': 'Checkout — Tessera',
  '/auth/sign-in': 'Sign In — Tessera',
  '/auth/sign-up': 'Create Account — Tessera',
  '/auth/verify': 'Verify Email — Tessera',
  '/auth/recover': 'Recover Password — Tessera',
  '/auth/reset': 'Reset Password — Tessera',
  '/auth/invitation': 'Workspace Invitation — Tessera',
  '/auth/complete-profile': 'Complete Profile — Tessera',
  '/auth/sso-complete': 'Completing Sign-In — Tessera',
  '/auth/mfa': 'Two-Factor Verification — Tessera',
};

export interface SeoDocument {
  title: string;
  description: string;
  keywords: string;
  robots: string;
  canonical: string | null;
  ogImage: string;
  ogType: string;
  jsonLd: unknown[];
}

function normalizePath(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const trimmed = pathname.split('?')[0].split('#')[0];
  if (trimmed.length > 1 && trimmed.endsWith('/')) return trimmed.slice(0, -1);
  return trimmed;
}

/** Public marketing routes are server-rendered; auth/app/org/platform stay CSR. */
export function isPublicSsrRoute(pathname: string): boolean {
  return Object.prototype.hasOwnProperty.call(PUBLIC_ROUTES, normalizePath(pathname));
}

function faqJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${SITE_ORIGIN}/#faq`,
    inLanguage: 'en',
    mainEntity: getHomeFaqs().map((faq) => ({
      '@type': 'Question',
      name: faq.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.a,
      },
    })),
  };
}

function organizationJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${SITE_ORIGIN}/#organization`,
    name: 'AI Azimara',
    url: 'https://aiazimara.com',
    email: FOUNDER_EMAIL,
    brand: { '@type': 'Brand', name: 'Tessera' },
    contactPoint: [
      {
        '@type': 'ContactPoint',
        contactType: 'founder',
        email: FOUNDER_EMAIL,
        availableLanguage: ['English'],
      },
    ],
  };
}

function softwareJsonLd(plans: SeoPricingPlan[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Tessera',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
    url: SITE_ORIGIN,
    description: PUBLIC_ROUTES['/'].description,
    publisher: { '@id': `${SITE_ORIGIN}/#organization` },
    // Only priced tiers belong in Offer.price; Enterprise is custom-quote only
    // and its visible pricing copy stays outside the structured offers list.
    offers: plans
      .filter((plan): plan is SeoPricingPlan & { monthlyUsd: number } => plan.monthlyUsd != null)
      .map((plan) => ({
        '@type': 'Offer',
        name: `${plan.name} plan`,
        price: plan.monthlyUsd,
        priceCurrency: 'USD',
        url: `${SITE_ORIGIN}/pricing`,
        description: seoOfferDescription(plan),
      })),
  };
}

function websiteJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${SITE_ORIGIN}/#website`,
    name: SITE_NAME,
    url: SITE_ORIGIN,
    publisher: { '@id': `${SITE_ORIGIN}/#organization` },
    inLanguage: 'en',
  };
}

function webPageJsonLd(pathname: string, entry: RouteSeoEntry) {
  const url = `${SITE_ORIGIN}${pathname === '/' ? '/' : pathname}`;
  return {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': `${url}#webpage`,
    url,
    name: entry.title,
    description: entry.description,
    isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
    about: { '@id': `${SITE_ORIGIN}/#organization` },
    inLanguage: 'en',
    primaryImageOfPage: {
      '@type': 'ImageObject',
      url: OG_IMAGE,
      width: 1200,
      height: 630,
    },
  };
}

function breadcrumbJsonLd(pathname: string, title: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: SITE_ORIGIN },
      { '@type': 'ListItem', position: 2, name: title.replace(/ — .*$/, '').replace(/ \| .*$/, ''), item: `${SITE_ORIGIN}${pathname}` },
    ],
  };
}

function pricingJsonLd(plans: SeoPricingPlan[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: 'Tessera Relationship Intelligence Platform',
    description: PUBLIC_ROUTES['/pricing'].description,
    brand: { '@type': 'Brand', name: 'Tessera' },
    offers: plans
      .filter((plan): plan is SeoPricingPlan & { monthlyUsd: number } => plan.monthlyUsd != null)
      .map((plan) => ({
        '@type': 'Offer',
        name: `${plan.name} — ${plan.includedSeats} ${plan.includedSeats === 1 ? 'seat' : 'seats'}`,
        price: plan.monthlyUsd,
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        url: `${SITE_ORIGIN}/pricing`,
        description: seoOfferDescription(plan),
      })),
  };
}

export function getSeoDocument(pathname: string, pricingPlans?: SeoPricingPlan[]): SeoDocument {
  const path = normalizePath(pathname);
  const entry = PUBLIC_ROUTES[path];
  if (entry) {
    const plans: SeoPricingPlan[] = (pricingPlans ?? PUBLIC_PLAN_KEYS.map((key) => ({ ...BILLING_PLANS[key], key }))).map((plan) => ({
      ...plan,
      key: plan.key ?? PUBLIC_PLAN_KEYS.find((candidate) => BILLING_PLANS[candidate].name === plan.name),
    }));
    const jsonLd: unknown[] = [organizationJsonLd(), websiteJsonLd(), webPageJsonLd(path, entry)];
    if (path === '/') jsonLd.push(softwareJsonLd(plans), faqJsonLd());
    else if (path === '/pricing') jsonLd.push(pricingJsonLd(plans));
    else jsonLd.push(breadcrumbJsonLd(path, entry.title));
    return {
      title: entry.title,
      description: entry.description,
      keywords: entry.keywords,
      robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      canonical: `${SITE_ORIGIN}${path === '/' ? '/' : path}`,
      ogImage: OG_IMAGE,
      ogType: path === '/pricing' || path === '/product' ? 'product' : 'website',
      jsonLd,
    };
  }

  const authTitle = AUTH_TITLES[path];
  const isPrivateArea = path.startsWith('/app') || path.startsWith('/org') || path.startsWith('/platform');
  const isAuthArea = path.startsWith('/auth');
  let title = 'Page Not Found — Tessera';
  if (authTitle) title = authTitle;
  else if (path === '/dashboard') title = AUTH_TITLES['/auth/sign-in'] ?? 'Sign In — Tessera';
  else if (isPrivateArea) title = 'Workspace — Tessera';
  else if (isAuthArea) title = 'Account Access — Tessera';

  return {
    title,
    description: isPrivateArea
      ? 'Private Tessera workspace.'
      : 'Tessera mutual-consent relationship intelligence by AI Azimara.',
    keywords: '',
    robots: 'noindex, nofollow, noarchive',
    canonical: null,
    ogImage: OG_IMAGE,
    ogType: 'website',
    jsonLd: [],
  };
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Server-side head tags for crawlers that do not execute JavaScript. */
export function renderSeoHead(pathname: string, pricingPlans?: SeoPricingPlan[]): string {
  const seo = getSeoDocument(pathname, pricingPlans);
  const tags: string[] = [
    `<title>${escapeText(seo.title)}</title>`,
    `<meta name="description" content="${escapeAttr(seo.description)}" />`,
    seo.keywords ? `<meta name="keywords" content="${escapeAttr(seo.keywords)}" />` : '',
    `<meta name="robots" content="${escapeAttr(seo.robots)}" />`,
    `<meta name="author" content="AI Azimara" />`,
    seo.canonical ? `<link rel="canonical" href="${escapeAttr(seo.canonical)}" />` : '',
    seo.canonical ? `<link rel="alternate" hreflang="en" href="${escapeAttr(seo.canonical)}" />` : '',
    seo.canonical ? `<link rel="alternate" hreflang="x-default" href="${escapeAttr(seo.canonical)}" />` : '',
    `<meta property="og:site_name" content="${escapeAttr(SITE_NAME)}" />`,
    `<meta property="og:type" content="${escapeAttr(seo.ogType)}" />`,
    `<meta property="og:title" content="${escapeAttr(seo.title)}" />`,
    `<meta property="og:description" content="${escapeAttr(seo.description)}" />`,
    seo.canonical ? `<meta property="og:url" content="${escapeAttr(seo.canonical)}" />` : '',
    `<meta property="og:image" content="${escapeAttr(seo.ogImage)}" />`,
    `<meta property="og:image:secure_url" content="${escapeAttr(seo.ogImage)}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="Tessera by AI Azimara — Agentic Relationship Intelligence" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeAttr(seo.title)}" />`,
    `<meta name="twitter:description" content="${escapeAttr(seo.description)}" />`,
    `<meta name="twitter:image" content="${escapeAttr(seo.ogImage)}" />`,
    `<meta name="twitter:image:alt" content="Tessera by AI Azimara — Agentic Relationship Intelligence" />`,
  ].filter(Boolean);

  for (const block of seo.jsonLd) {
    const json = JSON.stringify(block).replace(/</g, '\\u003c');
    tags.push(`<script type="application/ld+json">${json}</script>`);
  }
  return tags.join('\n    ');
}

export function injectSeoIntoHtml(html: string, pathname: string, pricingPlans?: SeoPricingPlan[]): string {
  const head = renderSeoHead(pathname, pricingPlans);
  const marker = /<!--seo:start-->[\s\S]*?<!--seo:end-->/;
  if (marker.test(html)) return html.replace(marker, `<!--seo:start-->\n    ${head}\n    <!--seo:end-->`);
  return html.replace('</head>', `    ${head}\n  </head>`);
}

/** Inject server-rendered React markup into the empty root shell. */
export function injectAppHtml(html: string, appHtml: string): string {
  if (!appHtml) return html;
  return html.replace(/<div id="root">\s*<\/div>/, () => `<div id="root">${appHtml}</div>`);
}

export function getSitemapXml(lastmod: string = new Date().toISOString().slice(0, 10)): string {
  const urls = Object.entries(PUBLIC_ROUTES)
    .map(([path, entry]) => {
      const loc = `${SITE_ORIGIN}${path === '/' ? '/' : path}`;
      return `  <url>\n    <loc>${escapeText(loc)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${entry.changefreq}</changefreq>\n    <priority>${entry.priority.toFixed(1)}</priority>\n  </url>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
