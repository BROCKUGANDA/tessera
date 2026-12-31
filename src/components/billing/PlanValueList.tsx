import { Check, ShieldCheck } from 'lucide-react';
import {
  PUBLIC_PLAN_KEYS,
  cycleEquivalentMonthlyUsd,
  type BillingCycle,
  type PlanEntitlement,
  type PlanEntitlementCategory,
} from '../../domain/billingAndTools';
import { PLAN_FEATURE_MIN_PLAN, type PlanFeature } from '../../domain/entitlements';

// ---------------------------------------------------------------------------
// Shared public-plan value presentation.
//
// All numbers, gates and baseline values shown here come from the catalog's
// normalized `entitlements` array (derived from active plan_features). The
// helpers in this module only arrange those values; they never invent limits.
// ---------------------------------------------------------------------------

/** Minimal PublicPlan-like shape accepted by the reusable list. */
export interface PlanValuePlan {
  key?: string;
  name?: string;
  monthlyUsd?: number | null;
  includedSeats?: number;
  extraSeatMonthlyUsd?: number;
  maxExtraSeats?: number;
  annualDiscountPercent?: number;
  trialDays?: number;
  bestFor?: string;
  entitlements?: readonly PlanEntitlement[] | null;
  highlights?: readonly string[] | null;
  commercialTerms?: readonly string[] | null;
}

export type PlanValueListVariant = 'card' | 'compact' | 'full';
export type PlanValueListTone = 'light' | 'dark';

export interface PlanValueListProps {
  /** Public plan object (e.g. a plan from /api/public/plans or the billing overview). */
  plan?: PlanValuePlan | null;
  /** Explicit entitlement list; overrides plan.entitlements when provided. */
  entitlements?: readonly PlanEntitlement[] | null;
  /** `card` = pricing-card bullets + shared baseline note; `compact` = short list; `full` = grouped detail. */
  variant?: PlanValueListVariant;
  /** Selected billing cycle, used only for cycle-adjusted extra-seat prices in card bullets. */
  billingCycle?: BillingCycle;
  /** Light or dark palette (dark matches the featured Business card). */
  tone?: PlanValueListTone;
  /** Currency formatter for extra-seat prices; defaults to compact USD. */
  formatUsd?: (usd: number) => string;
  /** Maximum bullets for card/compact variants; 0 shows every bullet. */
  limit?: number;
  /** Show the all-plan shared baseline (default: true for card/full, false for compact). */
  showShared?: boolean;
  className?: string;
  ariaLabel?: string;
}

export const PLAN_VALUE_GROUPS: ReadonlyArray<{ category: PlanEntitlementCategory; label: string }> = [
  { category: 'capacity', label: 'Capacity & seats' },
  { category: 'discovery', label: 'Discovery & AI allowances' },
  { category: 'governance', label: 'Governance & security' },
  { category: 'integrations', label: 'Integrations & terms' },
];

export const PLAN_COMPARISON_GROUPS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'capacity', label: 'Capacity & seats' },
  { key: 'discovery', label: 'Discovery & AI allowances' },
  { key: 'governance', label: 'Governance & security' },
  { key: 'integrations', label: 'Integrations & terms' },
];

/** Short labels used only in the "no advanced features" summary bullet. */
const FEATURE_SHORT_LABELS: Record<PlanFeature, string> = {
  csvVcardImport: 'CSV/vCard',
  apiKeysWebhooks: 'API keys/webhooks',
  a2aGatewayAllowlist: 'A2A gateway',
  complianceWorkbench: 'compliance workbench',
  oidcSso: 'OIDC SSO',
  samlScim: 'SAML/SCIM',
  curatedSalonsReferrals: 'curated salons',
};

const DEFAULT_CARD_LIMIT = 7;
const DEFAULT_COMPACT_LIMIT = 3;

const PLAN_RANK: Record<string, number> = {};
PUBLIC_PLAN_KEYS.forEach((key, index) => {
  PLAN_RANK[key] = index;
});

export function formatUsdCompact(usd: number): string {
  const rounded = Math.round(usd * 100) / 100;
  return `$${rounded.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(rounded) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Public signup CTA target for a plan. Free starts with plan=free; paid tiers
 * carry plan/cycle/currency intent through signup into checkout; Enterprise
 * stays on the briefing/request-demo flow.
 */
export function planSignupHref(
  plan: { key?: string; monthlyUsd?: number | null },
  billingCycle: BillingCycle = 'monthly',
  currency = 'USD',
): string {
  if (plan.monthlyUsd == null) return '/request-demo';
  if (plan.monthlyUsd === 0) return '/auth/sign-up?plan=free';
  const params = new URLSearchParams({
    plan: plan.key ?? '',
    cycle: billingCycle,
    currency: currency.toUpperCase(),
  });
  return `/auth/sign-up?${params.toString()}`;
}

/** Public CTA button label matching the plan's commercial motion. */
export function planCtaLabel(plan: { name?: string; monthlyUsd?: number | null }): string {
  if (plan.monthlyUsd == null) return 'Request briefing / custom';
  if (plan.monthlyUsd === 0) return 'Start Free';
  return `Choose ${plan.name ?? 'plan'}`;
}

function formatCount(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString('en-US');
}

function lowerFirst(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** Resolve the entitlement list from explicit props or the plan payload. */
export function listPlanEntitlements(
  plan?: PlanValuePlan | null,
  entitlements?: readonly PlanEntitlement[] | null,
): PlanEntitlement[] {
  const source = entitlements ?? plan?.entitlements ?? [];
  if (!Array.isArray(source)) return [];
  return source.filter(
    (entry): entry is PlanEntitlement =>
      Boolean(entry) && typeof entry === 'object' && typeof (entry as PlanEntitlement).key === 'string',
  );
}

export type PlanCardBulletKey =
  | 'seats_extra_seats'
  | 'agents_intentions'
  | 'discovery_mutual_intros'
  | 'a2a_ai_tasks'
  | 'retention_days'
  | 'advanced_features'
  | 'data_import'
  | 'automation'
  | 'governance'
  | 'curated_salons'
  | 'commercial_terms'
  | 'highlights';

export interface PlanCardBullet {
  key: PlanCardBulletKey | string;
  text: string;
}

export interface PlanCardOptions {
  billingCycle?: BillingCycle;
  formatUsd?: (usd: number) => string;
  limit?: number;
}

function isGateNewInPlan(featureKey: string, planKey?: string): boolean {
  if (!planKey || PLAN_RANK[planKey] == null) return true;
  const minPlan = PLAN_FEATURE_MIN_PLAN[featureKey as PlanFeature];
  if (!minPlan) return true;
  return (PLAN_RANK[minPlan] ?? 0) >= (PLAN_RANK[planKey] ?? 0);
}

function allowancePhrase(
  entry: PlanEntitlement | undefined,
  singular: string,
  plural: string,
): string {
  if (!entry) return '';
  if (entry.unlimited) return `Unlimited ${plural}`;
  if (!entry.included || !entry.limit) return `No ${plural}`;
  return `${formatCount(entry.limit)} ${entry.limit === 1 ? singular : plural}/mo`;
}

/**
 * Compose the 6-7 concrete value bullets for a pricing card from live
 * entitlements. Higher tiers show their own limits plus newly unlocked gates;
 * the "Everything in <previous tier>, plus:" hierarchy carries inherited gates.
 */
export function buildPlanCardBullets(
  plan: PlanValuePlan | null | undefined,
  options: PlanCardOptions = {},
): PlanCardBullet[] {
  const entitlements = listPlanEntitlements(plan);
  if (entitlements.length === 0) {
    return (plan?.highlights ?? []).map((text, index) => ({ key: `highlight_${index}`, text }));
  }

  const byKey = new Map(entitlements.map((entry) => [entry.key, entry]));
  const get = (key: string) => byKey.get(key);
  const bullets: PlanCardBullet[] = [];
  const cycle: BillingCycle = options.billingCycle ?? 'monthly';
  const formatUsd = options.formatUsd ?? formatUsdCompact;
  const planKey = plan?.key;
  const isCustomQuote = plan?.monthlyUsd == null;

  // 1. Seats and extra-seat capacity (price comes from the live plan version).
  const seats = get('seats');
  const extraSeats = get('extra_seats');
  if (seats) {
    let text = `${seats.value} included`;
    if (extraSeats?.included && extraSeats.limit != null && extraSeats.limit > 0) {
      const price = isCustomQuote
        ? 'custom quote'
        : `${formatUsd(
            cycleEquivalentMonthlyUsd(
              plan?.extraSeatMonthlyUsd ?? 0,
              plan?.annualDiscountPercent ?? 0,
              cycle,
            ),
          )}/mo each${cycle === 'annual' ? ' (annual)' : ''}`;
      text += ` · ${lowerFirst(extraSeats.value)} at ${price}`;
    } else {
      text += ' · extra seats not available';
    }
    bullets.push({ key: 'seats_extra_seats', text });
  }

  // 2. Automation capacity: active agents + standing intentions.
  const agents = get('active_agents');
  const intentions = get('active_standing_intents');
  if (agents || intentions) {
    const parts: string[] = [];
    if (agents) {
      const n = agents.limit ?? 0;
      parts.push(
        agents.included
          ? `${formatCount(n)} active ${n === 1 ? 'agent' : 'agents'}`
          : 'No active agents',
      );
    }
    if (intentions) {
      if (intentions.unlimited) {
        parts.push('Unlimited standing intentions');
      } else {
        const n = intentions.limit ?? 0;
        parts.push(`${formatCount(n)} active standing ${n === 1 ? 'intention' : 'intentions'}`);
      }
    }
    bullets.push({ key: 'agents_intentions', text: parts.join(' · ') });
  }

  // 3. Discovery runs + mutual introductions.
  const runs = get('discovery_runs');
  const intros = get('mutual_intros');
  if (runs || intros) {
    bullets.push({
      key: 'discovery_mutual_intros',
      text: [
        allowancePhrase(runs, 'discovery run', 'discovery runs'),
        allowancePhrase(intros, 'mutual introduction', 'mutual introductions'),
      ]
        .filter(Boolean)
        .join(' · '),
    });
  }

  // 4. A2A requests + AI tasks.
  const a2a = get('a2a_requests');
  const aiTasks = get('ai_tasks');
  if (a2a || aiTasks) {
    const a2aText = a2a
      ? a2a.unlimited
        ? 'Unlimited A2A requests'
        : a2a.included && a2a.limit
          ? `${formatCount(a2a.limit)} A2A requests/mo`
          : 'No A2A requests'
      : '';
    const aiText = aiTasks
      ? aiTasks.unlimited
        ? 'Unlimited AI tasks'
        : aiTasks.included && aiTasks.limit
          ? `${formatCount(aiTasks.limit)} AI tasks/mo`
          : 'No AI tasks'
      : '';
    bullets.push({ key: 'a2a_ai_tasks', text: [a2aText, aiText].filter(Boolean).join(' · ') });
  }

  // 5. Audit retention.
  const retention = get('retention_days');
  if (retention) {
    const text = retention.value.startsWith('Custom retention')
      ? retention.value
      : `${formatCount(retention.limit ?? 0)}-day audit retention`;
    bullets.push({ key: 'retention_days', text });
  }

  // 6-7. Newly unlocked feature gates (or an explicit "no advanced features" note).
  const gates = entitlements.filter((entry) => entry.kind === 'feature');
  const enabledGates = gates.filter((entry) => entry.included);
  if (enabledGates.length === 0) {
    if (gates.length > 0) {
      bullets.push({
        key: 'advanced_features',
        text: `No advanced features (${gates
          .map((gate) => FEATURE_SHORT_LABELS[gate.key as PlanFeature] ?? gate.label)
          .join(', ')})`,
      });
    }
  } else {
    const visible = enabledGates.filter((gate) => isGateNewInPlan(gate.key, planKey));
    const gateGroups: ReadonlyArray<{ key: PlanCardBulletKey; keys: readonly PlanFeature[] }> = [
      { key: 'data_import', keys: ['csvVcardImport'] },
      { key: 'automation', keys: ['apiKeysWebhooks', 'a2aGatewayAllowlist'] },
      { key: 'governance', keys: ['oidcSso', 'samlScim', 'complianceWorkbench'] },
      { key: 'curated_salons', keys: ['curatedSalonsReferrals'] },
    ];
    for (const group of gateGroups) {
      const labels = visible
        .filter((gate) => group.keys.includes(gate.key as PlanFeature))
        .map((gate) => gate.label);
      if (labels.length > 0) bullets.push({ key: group.key, text: labels.join(' · ') });
    }
  }

  // Non-gated commercial/support terms (e.g. Enterprise DPA & contracting).
  const commercialTerms = (plan?.commercialTerms ?? []).filter(Boolean);
  if (commercialTerms.length > 0) {
    bullets.push({ key: 'commercial_terms', text: commercialTerms.join(' · ') });
  }

  const limit = options.limit ?? DEFAULT_CARD_LIMIT;
  return limit > 0 ? bullets.slice(0, limit) : bullets;
}

/** One-line baseline shared by every plan, built from the `shared`/`baseline` entitlements. */
export function buildSharedBaselineText(entitlements: readonly PlanEntitlement[]): string | null {
  const shared = entitlements.filter((entry) => entry.kind === 'baseline' || entry.shared);
  if (shared.length === 0) return null;
  const phrases = shared.map((entry) => {
    switch (entry.key) {
      case 'mutual_consent_rooms':
        return 'mutual-consent rooms';
      case 'templates_meetings_ics':
        return 'templates/meetings/.ics export';
      case 'autonomy_levels':
        return `agent autonomy ${entry.value}`;
      case 'no_paid_introduction_priority':
        return 'no paid introduction priority';
      default:
        return entry.label.toLowerCase();
    }
  });
  return `Every plan includes ${phrases.join(' · ')}.`;
}

// ---------------------------------------------------------------------------
// Comparison matrix
// ---------------------------------------------------------------------------

export interface PlanComparisonRow {
  key: string;
  label: string;
  /** One cell per plan, in the same order as the input plans. */
  cells: string[];
}

export interface PlanComparisonGroup {
  key: string;
  label: string;
  rows: PlanComparisonRow[];
}

export interface PlanComparisonOptions {
  billingCycle?: BillingCycle;
  formatUsd?: (usd: number) => string;
}

/**
 * Build the grouped comparison matrix from live entitlements. Capacity,
 * allowances and feature gates all read `entitlements`; extra-seat prices and
 * the Enterprise contracting row read the plan payload; policy rows (refunds,
 * DPA intake) are universal terms.
 */
export function buildComparisonGroups(
  plans: readonly PlanValuePlan[],
  options: PlanComparisonOptions = {},
): PlanComparisonGroup[] {
  if (!Array.isArray(plans) || plans.length === 0) return [];
  const lists = plans.map((plan) => listPlanEntitlements(plan));
  if (!lists.some((list) => list.length > 0)) return [];

  const cycle: BillingCycle = options.billingCycle ?? 'monthly';
  const formatUsd = options.formatUsd ?? formatUsdCompact;
  const maps = lists.map((list) => new Map(list.map((entry) => [entry.key, entry])));

  const buildRow = (
    key: string,
    label: string,
    format: (entry: PlanEntitlement, plan: PlanValuePlan, index: number) => string = (entry) => entry.value,
  ): PlanComparisonRow => ({
    key,
    label,
    cells: plans.map((plan, index) => {
      const entry = maps[index]?.get(key);
      return entry ? format(entry, plan, index) : '—';
    }),
  });

  const gateRow = (key: string, label: string): PlanComparisonRow =>
    buildRow(key, label, (entry) => (entry.included ? 'Included' : '—'));

  const policyRow = (key: string, label: string, cells: string[]): PlanComparisonRow => ({
    key,
    label,
    cells: plans.map((_, index) => cells[index] ?? '—'),
  });

  const capacity: PlanComparisonRow[] = [
    buildRow('seats', 'Included seats'),
    buildRow('extra_seats', 'Extra seats', (entry, plan) => {
      if (!entry.included || entry.limit == null || entry.limit <= 0) return 'Not available';
      if (plan.monthlyUsd == null) return `${entry.value} · custom quote`;
      const effective = cycleEquivalentMonthlyUsd(
        plan.extraSeatMonthlyUsd ?? 0,
        plan.annualDiscountPercent ?? 0,
        cycle,
      );
      return `${entry.value} · ${formatUsd(effective)}/mo each${cycle === 'annual' ? ' (annual)' : ''}`;
    }),
    buildRow('active_standing_intents', 'Active standing intentions'),
  ];

  const discovery: PlanComparisonRow[] = [
    buildRow('active_agents', 'Active agents'),
    buildRow('discovery_runs', 'Discovery runs'),
    buildRow('mutual_intros', 'Mutual introductions'),
    buildRow('a2a_requests', 'A2A requests'),
    buildRow('ai_tasks', 'AI tasks'),
  ];

  const governance: PlanComparisonRow[] = [
    buildRow('retention_days', 'Audit log retention'),
    gateRow('oidcSso', 'OIDC SSO readiness'),
    gateRow('samlScim', 'SAML 2.0 + SCIM 2.0 provisioning'),
    gateRow('complianceWorkbench', 'Compliance readiness workbench'),
    buildRow('autonomy_levels', 'Agent autonomy ceiling'),
    buildRow('mutual_consent_rooms', 'Mutual-consent rooms'),
  ];

  const integrations: PlanComparisonRow[] = [
    gateRow('csvVcardImport', 'Shared org graph & CSV/vCard import'),
    gateRow('apiKeysWebhooks', 'API keys & signed webhooks'),
    gateRow('a2aGatewayAllowlist', 'Allowlisted A2A gateway'),
    gateRow('curatedSalonsReferrals', 'Curated salons, referrals & endorsements'),
    buildRow('templates_meetings_ics', 'Templates, meetings & .ics export'),
    buildRow('no_paid_introduction_priority', 'Paid introduction priority'),
    policyRow('refunds', 'Refunds', plans.map(() => 'Not offered — no-refund policy')),
    policyRow('dpa_security_pack', 'DPA & security pack', plans.map(() => 'Available on request')),
    policyRow(
      'enterprise_terms',
      'Enterprise contracting',
      plans.map((plan) =>
        plan.commercialTerms && plan.commercialTerms.length > 0 ? plan.commercialTerms.join(' · ') : '—',
      ),
    ),
  ];

  return [
    { key: 'capacity', label: 'Capacity & seats', rows: capacity },
    { key: 'discovery', label: 'Discovery & AI allowances', rows: discovery },
    { key: 'governance', label: 'Governance & security', rows: governance },
    { key: 'integrations', label: 'Integrations & terms', rows: integrations },
  ];
}

// ---------------------------------------------------------------------------
// React component
// ---------------------------------------------------------------------------

const TONE = {
  light: {
    body: 'text-[#4E3D41]',
    check: 'text-[#8E623B]',
    muted: 'text-[#614E53]',
    border: 'border-[#E5D9CD]',
    divider: 'divide-[#E5D9CD]',
    heading: 'text-[#8E623B]',
    strong: 'text-[#211B1D]',
  },
  dark: {
    body: 'text-salon-blush',
    check: 'text-salon-gold',
    muted: 'text-salon-blush/75',
    border: 'border-salon-ivory/15',
    divider: 'divide-salon-ivory/10',
    heading: 'text-salon-gold',
    strong: 'text-salon-ivory',
  },
} as const;

export function PlanValueList({
  plan,
  entitlements: entitlementsProp,
  variant = 'card',
  billingCycle = 'monthly',
  tone = 'light',
  formatUsd = formatUsdCompact,
  limit,
  showShared,
  className = '',
  ariaLabel,
}: PlanValueListProps) {
  const entitlements = listPlanEntitlements(plan, entitlementsProp);
  const palette = TONE[tone];
  const resolvedPlan: PlanValuePlan = { ...(plan ?? {}), entitlements };
  const resolvedLabel = ariaLabel ?? `${plan?.name ?? 'Plan'} inclusions`;

  if (variant === 'full') {
    const includeShared = showShared ?? true;
    const groups = PLAN_VALUE_GROUPS.map((group) => ({
      ...group,
      entries: entitlements.filter((entry) => entry.category === group.category),
    })).filter((group) => group.entries.length > 0);
    const shared = entitlements.filter((entry) => entry.category === 'baseline');
    const hasAny = groups.length > 0 || (includeShared && shared.length > 0);
    if (!hasAny) {
      const highlights = plan?.highlights ?? [];
      if (highlights.length === 0) return null;
      return (
        <div className={className} data-plan-value-list="full-fallback">
          <ul className={`space-y-2 text-xs ${palette.body}`} aria-label={resolvedLabel}>
            {highlights.map((text) => (
              <li key={text} className="flex items-start gap-2">
                <Check className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${palette.check}`} aria-hidden="true" />
                <span>{text}</span>
              </li>
            ))}
          </ul>
        </div>
      );
    }
    return (
      <div className={`space-y-5 ${className}`} data-plan-value-list="full">
        {groups.map((group) => (
          <section key={group.category} aria-label={group.label}>
            <h3 className={`text-[11px] font-semibold uppercase tracking-[0.12em] ${palette.heading}`}>
              {group.label}
            </h3>
            <dl className={`mt-2 divide-y border-t text-xs ${palette.divider} ${palette.border}`}>
              {group.entries.map((entry) => (
                <div
                  key={entry.key}
                  className="flex items-start justify-between gap-4 py-2"
                  data-plan-entitlement={entry.key}
                >
                  <dt className={`${entry.kind === 'feature' && !entry.included ? palette.muted : palette.body}`}>
                    {entry.label}
                  </dt>
                  <dd
                    className={`shrink-0 text-right font-medium ${
                      entry.included ? palette.strong : palette.muted
                    }`}
                  >
                    {entry.value}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        {includeShared && shared.length > 0 ? (
          <section aria-label="Included in every plan">
            <h3 className={`text-[11px] font-semibold uppercase tracking-[0.12em] ${palette.heading}`}>
              Included in every plan
            </h3>
            <dl className={`mt-2 divide-y border-t text-xs ${palette.divider} ${palette.border}`}>
              {shared.map((entry) => (
                <div
                  key={entry.key}
                  className="flex items-start justify-between gap-4 py-2"
                  data-plan-entitlement={entry.key}
                >
                  <dt className={palette.body}>{entry.label}</dt>
                  <dd className={`shrink-0 text-right font-medium ${palette.strong}`}>{entry.value}</dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}
      </div>
    );
  }

  // card | compact
  const includeShared = showShared ?? variant === 'card';
  const defaultLimit = variant === 'compact' ? DEFAULT_COMPACT_LIMIT : DEFAULT_CARD_LIMIT;
  const bullets = buildPlanCardBullets(resolvedPlan, {
    billingCycle,
    formatUsd,
    limit: limit ?? defaultLimit,
  });
  const baselineText = includeShared ? buildSharedBaselineText(entitlements) : null;
  if (bullets.length === 0 && !baselineText) return null;

  return (
    <div className={className} data-plan-value-list={variant}>
      <ul className={`space-y-2 text-xs ${palette.body}`} aria-label={resolvedLabel}>
        {bullets.map((bullet) => (
          <li key={bullet.key} className="flex items-start gap-2" data-plan-bullet={bullet.key}>
            <Check className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${palette.check}`} aria-hidden="true" />
            <span>{bullet.text}</span>
          </li>
        ))}
      </ul>
      {baselineText ? (
        <p
          className={`mt-4 flex items-start gap-2 border-t pt-3 text-[11px] leading-relaxed ${palette.border} ${palette.muted}`}
          data-plan-baseline
        >
          <ShieldCheck className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${palette.check}`} aria-hidden="true" />
          <span>{baselineText}</span>
        </p>
      ) : null}
    </div>
  );
}

export default PlanValueList;
