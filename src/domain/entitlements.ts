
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
  | 'curatedSalonsReferrals' // BILLING_PLANS.network highlight "Curated salons & referral links"
  | 'dedicatedA2aTrustReview'; // BILLING_PLANS.enterprise highlight "Dedicated A2A trust review"

export const PLAN_FEATURE_MIN_PLAN: Record<PlanFeature, PlanKey> = {
  csvVcardImport: 'team',
  apiKeysWebhooks: 'team',
  a2aGatewayAllowlist: 'team',
  complianceWorkbench: 'network',
  oidcSso: 'network',
  samlScim: 'enterprise',
  curatedSalonsReferrals: 'network',
  dedicatedA2aTrustReview: 'enterprise',
};

const PLAN_RANK: Record<PlanKey, number> = { professional: 0, team: 1, network: 2, enterprise: 3 };

export function planFeatureAvailable(planKey: PlanKey | string | null | undefined, feature: PlanFeature): boolean {
  const plan = planKey as PlanKey;
  if (!(plan in PLAN_RANK)) return false;
  return PLAN_RANK[plan] >= PLAN_RANK[PLAN_FEATURE_MIN_PLAN[feature]];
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
  professional: 90,
  team: 365,
  network: 730,
  enterprise: 3650,
};

export function planRetentionCapDays(planKey: PlanKey | string | null | undefined): number {
  const plan = planKey as PlanKey;
  if (plan in PLAN_RETENTION_DAY_CAPS) return PLAN_RETENTION_DAY_CAPS[plan];
  return 365;
}

export function clampRetentionDays(planKey: PlanKey | string | null | undefined, days: number): number {
  const cap = planRetentionCapDays(planKey);
  return Math.max(30, Math.min(cap, Math.floor(days)));
}

// ---------------------------------------------------------------------------
// Active standing intentions (pricing row "Active standing intentions").
// Count = intents with status 'active' AND cadence 'standing'.
// ---------------------------------------------------------------------------
export const PLAN_ACTIVE_STANDING_INTENTS: Record<PlanKey, number> = {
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
export const USAGE_METRIC_LABELS: Record<string, { label: string; unit: string }> = {
  active_agents: { label: 'Active agents', unit: 'agents' },
  discovery_runs: { label: 'Discovery runs', unit: 'runs' },
  mutual_intros: { label: 'Mutual introductions', unit: 'intros' },
  a2a_requests: { label: 'A2A requests', unit: 'requests' },
  ai_tasks: { label: 'AI tasks', unit: 'tasks' },
};

export function usageMetricLabel(metricKey: string): { label: string; unit: string } {
  return USAGE_METRIC_LABELS[metricKey] ?? { label: metricKey.replace(/_/g, ' '), unit: 'units' };
}

export function usageBarPercent(quantity: number, limitValue: number): number {
  if (!(limitValue > 0)) return 0;
  return Math.max(0, Math.min(100, Math.round((quantity / limitValue) * 100)));
}

export function usageOverLimit(quantity: number, limitValue: number): boolean {
  return limitValue > 0 && quantity >= limitValue;
}
