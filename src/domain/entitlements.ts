
import type { PlanKey } from './billingAndTools';

// ---------------------------------------------------------------------------
// Entitlement contract: every gate below maps to a priced row on the public
// pricing page (src/pages/public/SubPages.tsx PricingPage `rows`) or to a
// BILLING_PLANS highlight in src/domain/billingAndTools.ts.
// ---------------------------------------------------------------------------

/** Features sold per plan. `minPlan` = cheapest plan that includes the feature. */
export type PlanFeature =
  | 'csvVcardImport' // pricing row "Shared org graph & CSV/vCard import" (Team+)
  | 'apiKeysWebhooks' // pricing row "API keys & signed webhooks" (Team+)
  | 'a2aGatewayAllowlist' // BILLING_PLANS.team highlight "Allowlisted A2A gateway"
  | 'complianceWorkbench' // pricing row "Compliance readiness workbench" (Network+)
  | 'oidcSso' // pricing row SSO/OIDC/SCIM "OIDC ready" (Network+)
  | 'samlScim' // pricing row SSO/OIDC/SCIM "SAML + SCIM 2.0" (Enterprise)
  | 'curatedSalonsReferrals'; // BILLING_PLANS.network highlight "Curated salons & referral links"

export const PLAN_FEATURE_MIN_PLAN: Record<PlanFeature, PlanKey> = {
  csvVcardImport: 'team',
  apiKeysWebhooks: 'team',
  a2aGatewayAllowlist: 'team',
  complianceWorkbench: 'network',
  oidcSso: 'network',
  samlScim: 'enterprise',
  curatedSalonsReferrals: 'network',
};

/** Only known plan-level features may be granted as a marketplace entitlement. */
export function isMarketplaceGrantableFeatureKey(key: string): key is PlanFeature {
  return Object.prototype.hasOwnProperty.call(PLAN_FEATURE_MIN_PLAN, key);
}

const PLAN_RANK: Record<PlanKey, number> = { free: 0, professional: 1, team: 2, network: 3, enterprise: 4 };

export function planFeatureAvailable(planKey: PlanKey | string | null | undefined, feature: PlanFeature): boolean {
  const plan = planKey as PlanKey;
  if (!(plan in PLAN_RANK)) return false;
  return PLAN_RANK[plan] >= PLAN_RANK[PLAN_FEATURE_MIN_PLAN[feature]];
}

export type PlanFeatureAccess = Partial<Record<PlanFeature, boolean>>;

/** Resolve the known UI feature map from effective server features and plan defaults. */
export function buildFeatureAccessMap(
  planKey: PlanKey | string | null | undefined,
  features?: Readonly<Record<string, { enabled: boolean }>> | null,
): Record<PlanFeature, boolean> {
  const entries = (Object.keys(PLAN_FEATURE_MIN_PLAN) as PlanFeature[]).map((feature) => {
    const resolved = features?.[feature]?.enabled;
    return [feature, typeof resolved === 'boolean' ? resolved : planFeatureAvailable(planKey, feature)] as const;
  });
  return Object.fromEntries(entries) as Record<PlanFeature, boolean>;
}

/** Prefer effective server access when present; static plan checks remain a compatibility fallback. */
export function effectivePlanFeatureAvailable(
  planKey: PlanKey | string | null | undefined,
  feature: PlanFeature,
  featureAccess?: PlanFeatureAccess | null,
): boolean {
  const resolved = featureAccess?.[feature];
  return typeof resolved === 'boolean' ? resolved : planFeatureAvailable(planKey, feature);
}

export function planFeatureNotInPlanMessage(planName: string | null | undefined, feature: PlanFeature): string {
  const needed = PLAN_FEATURE_MIN_PLAN[feature];
  return `Feature not included in your ${planName ?? 'current'} plan (requires ${needed}). Upgrade to unlock ${feature === 'samlScim' ? 'SAML + SCIM provisioning' : feature === 'oidcSso' ? 'OIDC SSO' : 'this feature'}.`;
}

// ---------------------------------------------------------------------------
// Audit log retention (pricing row "Audit log retention"): 90 / 365 / 730 days,
// Enterprise custom up to 10 years.
// ---------------------------------------------------------------------------
export const PLAN_RETENTION_DAY_CAPS: Record<PlanKey, number> = {
  free: 30,
  professional: 90,
  team: 365,
  network: 730,
  // Enterprise: 10 calendar years. A fixed 3650 days falls up to three days
  // short across leap years, so the cap is derived calendar-aware below.
  enterprise: 3653,
};

export function planRetentionCapDays(planKey: PlanKey | string | null | undefined, from: Date = new Date()): number {
  const plan = planKey as PlanKey;
  if (plan in PLAN_RETENTION_DAY_CAPS) {
    if (plan !== 'enterprise') return PLAN_RETENTION_DAY_CAPS[plan];
    const end = new Date(from.getTime());
    const startMonth = from.getMonth();
    const startDay = from.getDate();
    end.setFullYear(end.getFullYear() + 10);
    // Feb 29 + 10 non-leap years rolls to Mar 1; cap at Feb 28 instead of adding a day.
    if (startMonth === 1 && startDay === 29 && end.getMonth() !== 1) {
      end.setMonth(1);
      end.setDate(28);
    }
    return Math.max(3650, Math.round((end.getTime() - from.getTime()) / 86_400_000));
  }
  return 365;
}

export function clampRetentionDays(planKey: PlanKey | string | null | undefined, days: number, from: Date = new Date()): number {
  if (!Number.isFinite(days)) return 30;
  const cap = planRetentionCapDays(planKey, from);
  return Math.max(30, Math.min(cap, Math.floor(days)));
}

// ---------------------------------------------------------------------------
// Active standing intentions (pricing row "Active standing intentions").
// Count = intents with status 'active' AND cadence 'standing'.
// ---------------------------------------------------------------------------
export const PLAN_ACTIVE_STANDING_INTENTS: Record<PlanKey, number> = {
  free: 1,
  professional: 5,
  team: 40,
  network: 150,
  enterprise: Infinity,
};

export function planActiveStandingIntentLimit(planKey: PlanKey | string | null | undefined): number {
  const plan = planKey as PlanKey;
  if (plan in PLAN_ACTIVE_STANDING_INTENTS) return PLAN_ACTIVE_STANDING_INTENTS[plan];
  return Infinity;
}

export function intentLimitMessage(planName: string | null | undefined, limit: number): string {
  return limit === Infinity
    ? 'Standing intention limit reached.'
    : `Your ${planName ?? 'current'} plan allows ${limit} active standing intentions. Upgrade your plan or pause an existing intention.`;
}

// ---------------------------------------------------------------------------
// Seats (pricing rows "Included seats"). Seat-consuming roles are the priced
// directory roles; external participants review anonymized proposals and do
// not consume a paid seat.
// ---------------------------------------------------------------------------
export const SEAT_CONSUMING_ROLES: readonly string[] = ['member', 'relationship_manager', 'org_admin'];

export function roleConsumesSeat(roleKey: string | null | undefined): boolean {
  return typeof roleKey === 'string' && SEAT_CONSUMING_ROLES.includes(roleKey);
}

export function seatLimitMessage(limit: number, used: number): string {
  return `Seat limit reached (${used}/${limit} seats in use). Purchase extra seats or upgrade your plan to invite more members.`;
}

// ---------------------------------------------------------------------------
// Usage bars (usage_records.metric_key rows on the pricing-adjacent metering).
// ---------------------------------------------------------------------------
export const USAGE_METRIC_KEYS = ['active_agents', 'discovery_runs', 'mutual_intros', 'a2a_requests', 'ai_tasks'] as const;
export type UsageMetricKey = (typeof USAGE_METRIC_KEYS)[number];

export const USAGE_METRIC_LABELS: Record<string, { label: string; unit: string; description: string }> = {
  active_agents: { label: 'Active agents', unit: 'agents', description: 'Agents currently switched on in this workspace' },
  discovery_runs: { label: 'Discovery runs', unit: 'runs / month', description: 'Private matching runs across active intentions' },
  mutual_intros: { label: 'Mutual introductions', unit: 'intros / month', description: 'Proposals that reach coordinated mutual reveal' },
  a2a_requests: { label: 'A2A requests', unit: 'requests / month', description: 'Allowlisted agent-to-agent overlap queries' },
  ai_tasks: { label: 'AI tasks', unit: 'tasks / month', description: 'Structured AI drafts, summaries and briefs' },
};

/**
 * Plan-level usage allowances. These are enforced server-side by
 * usageGate()/usageLimitForPlan() and mirrored in the public pricing table,
 * the org overview entitlement meters, and the billing tab. Infinity means
 * unlimited for that metric.
 */
export const PLAN_USAGE_LIMITS: Record<PlanKey, Record<UsageMetricKey, number>> = {
  free: {
    active_agents: 0,
    discovery_runs: 10,
    mutual_intros: 2,
    a2a_requests: 0,
    ai_tasks: 10,
  },
  professional: {
    active_agents: 1,
    discovery_runs: 50,
    mutual_intros: 10,
    a2a_requests: 0,
    ai_tasks: 100,
  },
  team: {
    active_agents: 5,
    discovery_runs: 250,
    mutual_intros: 50,
    a2a_requests: 250,
    ai_tasks: 500,
  },
  network: {
    active_agents: 25,
    discovery_runs: 1000,
    mutual_intros: 200,
    a2a_requests: 1000,
    ai_tasks: 2000,
  },
  enterprise: {
    active_agents: 50,
    discovery_runs: 5000,
    mutual_intros: 1000,
    a2a_requests: 5000,
    ai_tasks: 10000,
  },
};

export function usageLimitForPlan(planKey: PlanKey | string | null | undefined, metricKey: string, addons: readonly string[] = []): number {
  const plan = (planKey && planKey in PLAN_USAGE_LIMITS ? planKey : 'professional') as PlanKey;
  const limits = PLAN_USAGE_LIMITS[plan];
  let base = metricKey in limits ? limits[metricKey as UsageMetricKey] : 0;
  if (addons.includes('a2a_relay') && metricKey === 'a2a_requests' && Number.isFinite(base) && base > 0) {
    base = base * ADDON_USAGE_BOOST.a2a_relay;
  }
  return base;
}

/** Paid add-ons lift metered allowances; a2a_relay raises federated overlap query quotas. */
export const ADDON_USAGE_BOOST: Record<string, number> = { a2a_relay: 3 };

export function formatUsageLimit(limit: number): string {
  if (!Number.isFinite(limit)) return 'Unlimited';
  if (limit <= 0) return 'Not included';
  return limit.toLocaleString('en-US');
}

export function usageMetricLabel(metricKey: string): { label: string; unit: string; description: string } {
  return USAGE_METRIC_LABELS[metricKey] ?? { label: metricKey.replace(/_/g, ' '), unit: 'units', description: '' };
}

export function usageBarPercent(quantity: number, limitValue: number): number {
  if (!(limitValue > 0)) return 0;
  return Math.max(0, Math.min(100, Math.round((quantity / limitValue) * 100)));
}

export function usageOverLimit(quantity: number, limitValue: number): boolean {
  if (!Number.isFinite(limitValue)) return false;
  // Zero allowance: over limit only once something is actually used; zero usage
  // on a not-included meter must not render over-limit (display-only flag).
  return limitValue <= 0 ? quantity > 0 : quantity >= limitValue;
}
