import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import {
  BILLING_ADDONS,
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

function planDefFromVersion(version: PlanVersionWithFeatures, name?: string): BillingPlanDef {
  const free = version.planKey === 'free';
  return {
    key: version.planKey,
    name: name ?? (version.planKey === 'professional' ? 'Pro' : version.planKey === 'team' ? 'Business' : version.planKey[0].toUpperCase() + version.planKey.slice(1)),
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
    planName: plan?.name ?? (version.planKey === 'professional' ? 'Pro' : version.planKey === 'team' ? 'Business' : version.planKey),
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
      activeIntentsLimit: intents == null ? 'Unlimited standing intentions' : `${intents} active standing intentions`,
      retentionLabel: retention == null ? 'Custom retention' : `${retention}-day audit retention`,
      highlights: [
        `${version.includedSeats} included ${version.includedSeats === 1 ? 'seat' : 'seats'}`,
        intents == null ? 'Unlimited standing intentions' : `${intents} active standing intentions`,
        retention == null ? 'Custom audit retention' : `${retention}-day audit retention`,
      ],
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
  return BILLING_ADDONS;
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
    if (input.features.length > 0) {
      await tx.insert(s.planFeatures).values(
        input.features.map((f) => ({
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
      features: Object.fromEntries(input.features.map((f) => [f.featureKey, { enabled: f.enabled ?? true, limitValue: f.limitValue ?? null, unit: f.unit ?? '' }])),
    };
  });
}
