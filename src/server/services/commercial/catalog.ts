import { and, asc, desc, eq, lte, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import {
  BILLING_ADDONS,
  BILLING_PLANS,
  CURRENCIES,
  type BillingAddonDef,
  type BillingPlanDef,
  type CurrencyCode,
  type CurrencyDef,
  type PlanKey,
} from '../../../domain/billingAndTools.ts';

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

function highlightsForVersion(version: PlanVersionWithFeatures): string[] {
  const f = version.features;
  const has = (key: string) => Boolean(f[key]?.enabled);
  const out: string[] = [];
  if (version.planKey === 'free') {
    out.push('Private relationship workspace', 'Limited discovery and AI tasks', 'Basic insights');
  } else if (version.planKey === 'professional') {
    out.push('Blind mutual-consent rooms', '7-signal explainable matching', 'Templates, meetings & .ics export');
  }
  if (has('samlScim')) out.push('SAML 2.0 + SCIM 2.0 provisioning');
  if (has('oidcSso')) out.push('OIDC SSO readiness');
  if (has('complianceWorkbench')) out.push('Compliance readiness workbench');
  if (has('curatedSalonsReferrals')) out.push('Curated salons & referral links');
  if (has('csvVcardImport')) out.push('Shared org graph & CSV/vCard import');
  if (has('a2aGatewayAllowlist')) out.push('Allowlisted A2A gateway');
  if (has('apiKeysWebhooks')) out.push('API keys & signed webhooks');
  if (out.length === 0) {
    return [...(BILLING_PLANS[version.planKey]?.highlights ?? [])];
  }
  return out.slice(0, 4);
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
    const usageLimits = Object.fromEntries(
      Object.entries(version.features)
        .filter(([, f]) => f.unit.endsWith('/month') || f.unit === 'agents')
        .map(([k, f]) => [k, f.limitValue]),
    );
    const maxSeats = version.features['max_seats']?.limitValue ?? version.includedSeats;
    const intents = version.features['active_standing_intents']?.limitValue;
    const retention = version.features['retention_days']?.limitValue;
    out.push({
      ...base,
      description: row.description,
      tagline: row.description || base.tagline,
      activeIntentsLimit:
        intents == null
          ? 'Unlimited standing intentions'
          : `${intents} active standing ${intents === 1 ? 'intention' : 'intentions'}`,
      retentionLabel: retention == null ? 'Custom retention' : `${retention}-day audit retention`,
      highlights: highlightsForVersion(version),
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
