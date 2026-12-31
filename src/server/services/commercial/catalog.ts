import { and, asc, desc, eq, lte, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import {
  BILLING_ADDONS,
  BILLING_PLANS,
  CURRENCIES,
  PLAN_COMMERCIAL_TERMS,
  type BillingAddonDef,
  type BillingPlanDef,
  type CurrencyCode,
  type CurrencyDef,
  type PlanEntitlement,
  type PlanEntitlementCategory,
  type PlanKey,
} from '../../../domain/billingAndTools.ts';
import {
  PLAN_ACTIVE_STANDING_INTENTS,
  PLAN_FEATURE_MIN_PLAN,
  PLAN_RETENTION_DAY_CAPS,
  PLAN_USAGE_LIMITS,
  USAGE_METRIC_KEYS,
  USAGE_METRIC_LABELS,
  planFeatureAvailable,
  type PlanFeature,
  type UsageMetricKey,
} from '../../../domain/entitlements.ts';

export interface PlanFeatureValue {
  enabled: boolean;
  limitValue: number | null;
  unit: string;
}

export interface PlanVersionWithFeatures {
  id: string;
  planKey: PlanKey;
  planName: string;
  version: number;
  monthlyPriceUsd: number | null;
  annualDiscountPercent: number;
  includedSeats: number;
  extraSeatMonthlyUsd: number;
  maxExtraSeats: number;
  trialDays: number;
  features: Record<string, PlanFeatureValue>;
}

export interface PublicPlan extends BillingPlanDef {
  description: string;
  annualDiscountPercent: number;
  trialDays: number;
  features: Record<string, PlanFeatureValue>;
  usageLimits: Record<string, number | null>;
  /**
   * Normalized values for every enforced limit/feature gate plus the shared
   * all-plan baseline. Derived from the active plan version (`features`) with
   * the same fallbacks enforcement uses; additive to `features`/`usageLimits`.
   */
  entitlements: PlanEntitlement[];
  /** Non-gated commercial/support terms (kept out of enforced entitlements). */
  commercialTerms: string[];
}

export function defaultPlanName(planKey: string): string {
  switch (planKey) {
    case 'free':
      return 'Free';
    case 'professional':
      return 'Pro';
    case 'team':
      return 'Business';
    case 'network':
      return 'Network';
    case 'enterprise':
      return 'Enterprise';
    default:
      return planKey ? planKey[0].toUpperCase() + planKey.slice(1) : 'Plan';
  }
}

function planDefFromVersion(version: PlanVersionWithFeatures, name?: string): BillingPlanDef {
  const free = version.planKey === 'free';
  return {
    key: version.planKey,
    name: name ?? defaultPlanName(version.planKey),
    tagline: free ? 'A private discovery workspace for evaluating Tessera.' : '',
    bestFor: BILLING_PLANS[version.planKey]?.bestFor ?? '',
    monthlyUsd: version.monthlyPriceUsd,
    includedSeats: version.includedSeats,
    extraSeatMonthlyUsd: version.extraSeatMonthlyUsd,
    maxExtraSeats: version.maxExtraSeats,
    activeIntentsLimit: '',
    retentionLabel: '',
    highlights: [],
  };
}

async function loadFeatures(planVersionId: string): Promise<Record<string, PlanFeatureValue>> {
  const rows = await db.select().from(s.planFeatures).where(eq(s.planFeatures.planVersionId, planVersionId));
  return Object.fromEntries(
    rows.map((r) => [r.featureKey, { enabled: r.enabled, limitValue: r.limitValue, unit: r.unit }]),
  );
}

// ---------------------------------------------------------------------------
// Public plan entitlements (derived from enforced plan_features + shared baseline)
// ---------------------------------------------------------------------------

/** Input needed to derive public entitlements; satisfied by `PlanVersionWithFeatures`. */
export interface PlanEntitlementSource {
  planKey: PlanKey;
  monthlyPriceUsd: number | null;
  annualDiscountPercent: number;
  includedSeats: number;
  extraSeatMonthlyUsd: number;
  maxExtraSeats: number;
  features: Record<string, PlanFeatureValue>;
}

const PLAN_FEATURE_META: Record<PlanFeature, { label: string; category: PlanEntitlementCategory }> = {
  oidcSso: { label: 'OIDC SSO readiness', category: 'governance' },
  samlScim: { label: 'SAML 2.0 + SCIM 2.0 provisioning', category: 'governance' },
  complianceWorkbench: { label: 'Compliance readiness workbench', category: 'governance' },
  csvVcardImport: { label: 'Shared org graph & CSV/vCard import', category: 'integrations' },
  apiKeysWebhooks: { label: 'API keys & signed webhooks', category: 'integrations' },
  a2aGatewayAllowlist: { label: 'Allowlisted A2A gateway', category: 'integrations' },
  curatedSalonsReferrals: { label: 'Curated salons, referrals & endorsements', category: 'integrations' },
};

/** Preferred display order for gated features; any future gate is appended automatically. */
const PLAN_FEATURE_DISPLAY_ORDER: readonly PlanFeature[] = [
  'oidcSso',
  'samlScim',
  'complianceWorkbench',
  'csvVcardImport',
  'apiKeysWebhooks',
  'a2aGatewayAllowlist',
  'curatedSalonsReferrals',
];

/**
 * Platform rights every public plan includes. They are never feature-gated and
 * are surfaced on each plan so the UI cannot present them as paid-only extras.
 */
export const PLAN_SHARED_BASELINE: ReadonlyArray<{ key: string; label: string; value: string }> = [
  { key: 'mutual_consent_rooms', label: 'Mutual-consent rooms', value: 'Included' },
  { key: 'templates_meetings_ics', label: 'Templates, meetings & .ics export', value: 'Included' },
  { key: 'autonomy_levels', label: 'Agent autonomy ceiling', value: 'Levels 0–3' },
  { key: 'no_paid_introduction_priority', label: 'Paid introduction priority', value: 'Never' },
];

const USAGE_UNITS: Record<UsageMetricKey, string> = {
  active_agents: 'agents',
  discovery_runs: 'runs/month',
  mutual_intros: 'intros/month',
  a2a_requests: 'requests/month',
  ai_tasks: 'tasks/month',
};

export function orderedPlanFeatureKeys(): PlanFeature[] {
  const all = Object.keys(PLAN_FEATURE_MIN_PLAN) as PlanFeature[];
  const known = PLAN_FEATURE_DISPLAY_ORDER.filter((key) => all.includes(key));
  const extra = all.filter((key) => !known.includes(key)).sort();
  return [...known, ...extra];
}

function finiteLimit(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatCount(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString('en-US');
}

/** Mirrors resolvedUsageLimit(): present rows with a null limit are unlimited; missing rows fall back to static enforcement. */
function resolveUsageLimit(version: PlanEntitlementSource, metric: UsageMetricKey): number {
  const feature = version.features[metric];
  if (feature) {
    if (feature.limitValue == null) return Infinity;
    const finite = finiteLimit(feature.limitValue);
    return finite == null ? Infinity : Math.max(0, Math.floor(finite));
  }
  return PLAN_USAGE_LIMITS[version.planKey]?.[metric] ?? 0;
}

/** Mirrors requireIntentRoom(): finite value wins, null/missing falls back to the static plan limit. */
function resolveIntentLimit(version: PlanEntitlementSource): number {
  const raw = version.features['active_standing_intents']?.limitValue;
  if (typeof raw === 'number') {
    if (raw === Infinity) return Infinity;
    if (Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  }
  return PLAN_ACTIVE_STANDING_INTENTS[version.planKey] ?? Infinity;
}

/** Mirrors plan activation/downgrade retention: positive feature value wins, otherwise static plan cap. */
function resolveRetentionDays(version: PlanEntitlementSource): number {
  const raw = finiteLimit(version.features['retention_days']?.limitValue);
  if (raw != null && raw > 0) return Math.floor(raw);
  return PLAN_RETENTION_DAY_CAPS[version.planKey] ?? 365;
}

/** Mirrors requireEntitlement(): a present row wins; a missing row falls back to the static tier gate. */
function resolveFeatureEnabled(version: PlanEntitlementSource, feature: PlanFeature): boolean {
  const row = version.features[feature];
  if (row) return Boolean(row.enabled);
  return planFeatureAvailable(version.planKey, feature);
}

function resolveMaxSeats(version: PlanEntitlementSource): number {
  const included = Math.max(0, Math.floor(version.includedSeats));
  const raw = finiteLimit(version.features['max_seats']?.limitValue);
  if (raw != null && raw > 0) return Math.max(included, Math.floor(raw));
  return included + Math.max(0, Math.floor(version.maxExtraSeats));
}

/**
 * Extra seats purchasable within both the quoted `maxExtraSeats` cap and the
 * enforced `max_seats` ceiling. Subscription seatLimit is also clamped to
 * `max_seats`, so the smaller of the two is what a customer can actually use.
 */
function resolveExtraSeatCap(version: PlanEntitlementSource): number {
  const included = Math.max(0, Math.floor(version.includedSeats));
  const maxSeats = resolveMaxSeats(version);
  return Math.max(0, Math.min(Math.max(0, Math.floor(version.maxExtraSeats)), maxSeats - included));
}

function retentionDisplay(planKey: PlanKey, days: number): { value: string; custom: boolean } {
  const custom = planKey === 'enterprise' || days >= 3650;
  if (!custom) return { value: `${days} days`, custom: false };
  if (days >= 3650) return { value: 'Custom retention — up to 10 years', custom: true };
  const years = Math.floor(days / 365);
  if (years >= 1) return { value: `Custom retention — up to ${years} ${years === 1 ? 'year' : 'years'}`, custom: true };
  return { value: `Custom retention — up to ${days} days`, custom: true };
}

function usageEntitlement(metric: UsageMetricKey, limit: number): PlanEntitlement {
  const unlimited = !Number.isFinite(limit);
  const included = unlimited || limit > 0;
  let value: string;
  if (unlimited) value = 'Unlimited';
  else if (limit <= 0) value = 'Not included';
  else if (metric === 'active_agents') value = `${formatCount(limit)} active ${limit === 1 ? 'agent' : 'agents'}`;
  else value = `${formatCount(limit)} / month`;
  return {
    key: metric,
    label: USAGE_METRIC_LABELS[metric]?.label ?? metric,
    value,
    category: 'discovery',
    kind: 'limit',
    featureKey: metric,
    included,
    limit: unlimited ? null : Math.floor(limit),
    unlimited,
    shared: false,
    unit: USAGE_UNITS[metric],
  };
}

/**
 * Build the normalized public entitlement list for one plan version.
 * Every `limit`/`feature` entry points at an enforced `plan_features` key;
 * `baseline` entries are the all-plan rights from PLAN_SHARED_BASELINE.
 */
export function buildPlanEntitlements(version: PlanEntitlementSource): PlanEntitlement[] {
  const includedSeats = Math.max(0, Math.floor(version.includedSeats));
  const extraSeats = resolveExtraSeatCap(version);
  const entries: PlanEntitlement[] = [];

  entries.push({
    key: 'seats',
    label: 'Included seats',
    value: `${formatCount(includedSeats)} ${includedSeats === 1 ? 'seat' : 'seats'}`,
    category: 'capacity',
    kind: 'limit',
    featureKey: 'max_seats',
    included: true,
    limit: includedSeats,
    unlimited: false,
    shared: false,
    unit: 'seats',
  });
  entries.push({
    key: 'extra_seats',
    label: 'Extra seats',
    value: extraSeats > 0 ? `Up to ${formatCount(extraSeats)} extra seats` : 'Not available',
    category: 'capacity',
    kind: 'limit',
    featureKey: 'max_seats',
    included: extraSeats > 0,
    limit: extraSeats,
    unlimited: false,
    shared: false,
    unit: 'seats',
  });

  const intentLimit = resolveIntentLimit(version);
  const intentUnlimited = !Number.isFinite(intentLimit);
  entries.push({
    key: 'active_standing_intents',
    label: 'Active standing intentions',
    value: intentUnlimited ? 'Unlimited' : intentLimit > 0 ? `${formatCount(intentLimit)} active` : 'None',
    category: 'capacity',
    kind: 'limit',
    featureKey: 'active_standing_intents',
    included: intentUnlimited || intentLimit > 0,
    limit: intentUnlimited ? null : Math.floor(intentLimit),
    unlimited: intentUnlimited,
    shared: false,
    unit: 'intents',
  });

  for (const metric of USAGE_METRIC_KEYS) entries.push(usageEntitlement(metric, resolveUsageLimit(version, metric)));

  const retentionDays = resolveRetentionDays(version);
  const retention = retentionDisplay(version.planKey, retentionDays);
  entries.push({
    key: 'retention_days',
    label: 'Audit log retention',
    value: retention.value,
    category: 'governance',
    kind: 'limit',
    featureKey: 'retention_days',
    included: true,
    limit: retentionDays,
    unlimited: false,
    shared: false,
    unit: 'days',
  });

  for (const key of orderedPlanFeatureKeys()) {
    const meta = PLAN_FEATURE_META[key] ?? { label: key, category: 'integrations' as const };
    const enabled = resolveFeatureEnabled(version, key);
    entries.push({
      key,
      label: meta.label,
      value: enabled ? 'Included' : 'Not included',
      category: meta.category,
      kind: 'feature',
      featureKey: key,
      included: enabled,
      limit: null,
      unlimited: false,
      shared: false,
      unit: '',
    });
  }

  for (const baseline of PLAN_SHARED_BASELINE) {
    entries.push({
      ...baseline,
      category: 'baseline',
      kind: 'baseline',
      featureKey: null,
      included: true,
      limit: null,
      unlimited: false,
      shared: true,
      unit: '',
    });
  }

  return entries;
}

/** Concise card/checkout highlights derived from live entitlements (fallback for `entitlements`). */
export function buildPlanHighlights(version: PlanEntitlementSource, entitlements: PlanEntitlement[]): string[] {
  const byKey = new Map(entitlements.map((entry) => [entry.key, entry]));
  const entry = (key: string) => byKey.get(key);
  const count = (key: string): string => {
    const item = entry(key);
    if (!item) return '';
    if (item.unlimited) return 'Unlimited';
    return item.included ? formatCount(item.limit ?? 0) : '0';
  };
  const enabledLabels = (keys: PlanFeature[]): string[] =>
    keys.filter((key) => entry(key)?.included).map((key) => entry(key)?.label ?? key);
  const intents = (): string => {
    const item = entry('active_standing_intents');
    if (!item) return '';
    if (item.unlimited) return 'Unlimited standing intentions';
    const n = item.limit ?? 0;
    return `${formatCount(n)} active standing ${n === 1 ? 'intention' : 'intentions'}`;
  };
  const agents = (): string => {
    const item = entry('active_agents');
    if (!item) return '';
    if (item.unlimited) return 'Unlimited active agents';
    if (!item.included) return 'No active agents';
    const n = item.limit ?? 0;
    return `${formatCount(n)} active ${n === 1 ? 'agent' : 'agents'}`;
  };
  const retentionPhrase = (): string => {
    const item = entry('retention_days');
    if (!item) return '';
    return item.value.startsWith('Custom retention') ? item.value : `${item.value} audit retention`;
  };

  switch (version.planKey) {
    case 'free':
      return [
        `${entry('seats')?.value ?? ''} · ${intents()}`,
        `${count('discovery_runs')} discovery runs/mo · ${count('mutual_intros')} introductions/mo · ${count('ai_tasks')} AI tasks/mo`,
        'Mutual-consent rooms, templates/meetings/.ics export included',
      ];
    case 'professional':
      return [
        `${agents()} · ${intents()}`,
        `${count('discovery_runs')} discovery runs/mo · ${count('mutual_intros')} introductions/mo · ${count('ai_tasks')} AI tasks/mo`,
        `${retentionPhrase()} · ${entry('extra_seats')?.value ?? ''}`,
      ];
    case 'team': {
      const features = [...enabledLabels(['csvVcardImport']), ...enabledLabels(['apiKeysWebhooks', 'a2aGatewayAllowlist'])];
      return [
        `${entry('seats')?.value ?? ''} · ${agents()} · ${intents()}`,
        `${count('discovery_runs')} discovery runs/mo · ${count('a2a_requests')} A2A requests/mo · ${count('ai_tasks')} AI tasks/mo`,
        features.join(' · ') || 'Team collaboration features',
      ];
    }
    case 'network': {
      const features = [...enabledLabels(['oidcSso', 'complianceWorkbench']), ...enabledLabels(['curatedSalonsReferrals'])];
      return [
        `${entry('seats')?.value ?? ''} · ${agents()} · ${intents()}`,
        `${count('discovery_runs')} discovery runs/mo · ${count('a2a_requests')} A2A requests/mo · ${count('ai_tasks')} AI tasks/mo`,
        features.join(' · ') || 'Network governance features',
      ];
    }
    case 'enterprise': {
      const commercial = PLAN_COMMERCIAL_TERMS.enterprise?.[0];
      return [
        `${entry('seats')?.value ?? ''} · ${intents()}`,
        `${agents()} · ${count('discovery_runs')} discovery runs/mo · ${count('ai_tasks')} AI tasks/mo`,
        [...enabledLabels(['samlScim']), retentionPhrase(), ...(commercial ? [commercial] : [])].filter(Boolean).join(' · '),
      ];
    }
    default:
      return [...(BILLING_PLANS[version.planKey as PlanKey]?.highlights ?? [])];
  }
}

export async function getPlanVersionById(id: string): Promise<PlanVersionWithFeatures | null> {
  const [version] = await db.select().from(s.planVersions).where(eq(s.planVersions.id, id)).limit(1);
  if (!version) return null;
  const [plan] = await db.select({ name: s.plans.name }).from(s.plans).where(eq(s.plans.key, version.planKey)).limit(1);
  return {
    id: version.id,
    planKey: version.planKey as PlanKey,
    planName: plan?.name ?? defaultPlanName(version.planKey),
    version: version.version,
    monthlyPriceUsd: version.monthlyPriceUsd,
    annualDiscountPercent: version.annualDiscountPercent,
    includedSeats: version.includedSeats,
    extraSeatMonthlyUsd: version.extraSeatMonthlyUsd,
    maxExtraSeats: version.maxExtraSeats,
    trialDays: version.trialDays,
    features: await loadFeatures(version.id),
  };
}

export async function getActivePlanVersion(planKey: string): Promise<PlanVersionWithFeatures | null> {
  const [version] = await db
    .select()
    .from(s.planVersions)
    .where(and(eq(s.planVersions.planKey, planKey), eq(s.planVersions.active, true)))
    .orderBy(desc(s.planVersions.version))
    .limit(1);
  if (!version) return null;
  const [plan] = await db.select({ name: s.plans.name }).from(s.plans).where(eq(s.plans.key, version.planKey)).limit(1);
  return {
    id: version.id,
    planKey: version.planKey as PlanKey,
    planName: plan?.name ?? defaultPlanName(version.planKey),
    version: version.version,
    monthlyPriceUsd: version.monthlyPriceUsd,
    annualDiscountPercent: version.annualDiscountPercent,
    includedSeats: version.includedSeats,
    extraSeatMonthlyUsd: version.extraSeatMonthlyUsd,
    maxExtraSeats: version.maxExtraSeats,
    trialDays: version.trialDays,
    features: await loadFeatures(version.id),
  };
}

export async function listPublicPlans(): Promise<PublicPlan[]> {
  const planRows = await db
    .select()
    .from(s.plans)
    .where(and(eq(s.plans.active, true), eq(s.plans.isPublic, true)))
    .orderBy(s.plans.sortOrder);
  const out: PublicPlan[] = [];
  for (const row of planRows) {
    const version = await getActivePlanVersion(row.key);
    if (!version) continue;
    const base = planDefFromVersion(version, row.name);
    const entitlements = buildPlanEntitlements(version);
    const usageLimits = Object.fromEntries(
      Object.entries(version.features)
        .filter(([, f]) => f.unit.endsWith('/month') || f.unit === 'agents')
        .map(([k, f]) => [k, f.limitValue]),
    );
    const maxSeats = resolveMaxSeats(version);
    const intents = entitlements.find((entry) => entry.key === 'active_standing_intents');
    const retention = entitlements.find((entry) => entry.key === 'retention_days');
    out.push({
      ...base,
      description: row.description,
      tagline: row.description || base.tagline,
      activeIntentsLimit:
        intents?.unlimited
          ? 'Unlimited standing intentions'
          : `${formatCount(intents?.limit ?? 0)} active standing ${intents?.limit === 1 ? 'intention' : 'intentions'}`,
      retentionLabel:
        retention == null
          ? 'Custom retention'
          : retention.value.startsWith('Custom retention')
            ? retention.value
            : `${retention.limit}-day audit retention`,
      highlights: buildPlanHighlights(version, entitlements),
      entitlements,
      commercialTerms: [...(PLAN_COMMERCIAL_TERMS[version.planKey] ?? [])],
      annualDiscountPercent: version.annualDiscountPercent,
      trialDays: version.trialDays,
      features: version.features,
      usageLimits: { ...usageLimits, max_seats: maxSeats },
    });
  }
  return out;
}

export async function resolveCurrency(code: string): Promise<CurrencyDef> {
  const [row] = await db.select().from(s.currencyRates).where(eq(s.currencyRates.currency, code.toUpperCase())).limit(1);
  if (!row) return CURRENCIES[code.toUpperCase() as CurrencyCode] ?? CURRENCIES.USD;
  return {
    code: row.currency as CurrencyCode,
    symbol: (CURRENCIES[row.currency as CurrencyCode]?.symbol) ?? row.currency,
    label: (CURRENCIES[row.currency as CurrencyCode]?.label) ?? row.currency,
    rateFromUsd: Number(row.rateFromUsd),
    minorFactor: row.minorFactor,
    paystackSupported: row.providerSupported,
  };
}

export async function listCurrencyRates(): Promise<CurrencyDef[]> {
  const rows = await db.select().from(s.currencyRates).where(eq(s.currencyRates.active, true));
  return rows.map((row) => ({
    code: row.currency as CurrencyCode,
    symbol: (CURRENCIES[row.currency as CurrencyCode]?.symbol) ?? row.currency,
    label: (CURRENCIES[row.currency as CurrencyCode]?.label) ?? row.currency,
    rateFromUsd: Number(row.rateFromUsd),
    minorFactor: row.minorFactor,
    paystackSupported: row.providerSupported,
  }));
}

export function billingPlanFromVersion(version: PlanVersionWithFeatures, name?: string): BillingPlanDef {
  return planDefFromVersion(version, name);
}

export async function getAddonCatalog(): Promise<BillingAddonDef[]> {
  const rows = await db.select().from(s.addOns).where(eq(s.addOns.active, true)).orderBy(asc(s.addOns.sortOrder));
  if (rows.length === 0) return BILLING_ADDONS;
  return rows.map((row) => ({
    key: row.key,
    name: row.name,
    description: row.description,
    monthlyUsd: row.monthlyPriceUsd,
  }));
}

export async function listAllAddons(): Promise<Array<typeof s.addOns.$inferSelect>> {
  return db.select().from(s.addOns).orderBy(asc(s.addOns.sortOrder));
}

export async function getPricingRule(scope: string, ruleKey: string): Promise<Record<string, unknown> | null> {
  const [row] = await db
    .select({ value: s.pricingRules.value })
    .from(s.pricingRules)
    .where(and(eq(s.pricingRules.scope, scope), eq(s.pricingRules.ruleKey, ruleKey), eq(s.pricingRules.active, true), lte(s.pricingRules.effectiveFrom, new Date())))
    .orderBy(desc(s.pricingRules.effectiveFrom))
    .limit(1);
  return row?.value ?? null;
}

export interface CreatePlanVersionInput {
  planKey: PlanKey;
  monthlyPriceUsd: number | null;
  annualDiscountPercent: number;
  includedSeats: number;
  extraSeatMonthlyUsd: number;
  maxExtraSeats: number;
  trialDays: number;
  features: Array<{ featureKey: string; enabled?: boolean; limitValue?: number | null; unit?: string }>;
}

/** Inserts a new immutable plan version and deactivates the previous active version. */
export async function createPlanVersion(input: CreatePlanVersionInput): Promise<PlanVersionWithFeatures> {
  return db.transaction(async (tx) => {
    const [plan] = await tx.select().from(s.plans).where(eq(s.plans.key, input.planKey)).limit(1);
    if (!plan) throw new Error('Unknown plan key.');
    const [{ maxVersion }] = await tx
      .select({ maxVersion: sql<number>`coalesce(max(${s.planVersions.version}), 0)::int` })
      .from(s.planVersions)
      .where(eq(s.planVersions.planKey, input.planKey));
    const version = Number(maxVersion) + 1;
    const id = `pv_${input.planKey}_v${version}`;
    const [previousActive] = await tx
      .select({ id: s.planVersions.id })
      .from(s.planVersions)
      .where(and(eq(s.planVersions.planKey, input.planKey), eq(s.planVersions.active, true)))
      .orderBy(desc(s.planVersions.version))
      .limit(1);
    const inherited = input.features.length > 0
      ? input.features
      : previousActive
        ? (await tx.select().from(s.planFeatures).where(eq(s.planFeatures.planVersionId, previousActive.id))).map((f) => ({
            featureKey: f.featureKey,
            enabled: f.enabled,
            limitValue: f.limitValue,
            unit: f.unit,
          }))
        : [];
    await tx.update(s.planVersions).set({ active: false }).where(and(eq(s.planVersions.planKey, input.planKey), eq(s.planVersions.active, true)));
    await tx.insert(s.planVersions).values({
      id,
      planKey: input.planKey,
      version,
      monthlyPriceUsd: input.monthlyPriceUsd,
      annualDiscountPercent: input.annualDiscountPercent,
      includedSeats: input.includedSeats,
      extraSeatMonthlyUsd: input.extraSeatMonthlyUsd,
      maxExtraSeats: input.maxExtraSeats,
      trialDays: input.trialDays,
      active: true,
    });
    if (inherited.length > 0) {
      await tx.insert(s.planFeatures).values(
        inherited.map((f) => ({
          planVersionId: id,
          featureKey: f.featureKey,
          enabled: f.enabled ?? true,
          limitValue: f.limitValue ?? null,
          unit: f.unit ?? '',
        })),
      );
    }
    return {
      id,
      planKey: input.planKey,
      planName: plan.name,
      version,
      monthlyPriceUsd: input.monthlyPriceUsd,
      annualDiscountPercent: input.annualDiscountPercent,
      includedSeats: input.includedSeats,
      extraSeatMonthlyUsd: input.extraSeatMonthlyUsd,
      maxExtraSeats: input.maxExtraSeats,
      trialDays: input.trialDays,
      features: Object.fromEntries(inherited.map((f) => [f.featureKey, { enabled: f.enabled ?? true, limitValue: f.limitValue ?? null, unit: f.unit ?? '' }])),
    };
  });
}
