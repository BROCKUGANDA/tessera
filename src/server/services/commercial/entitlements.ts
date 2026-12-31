import { and, asc, eq, lte, or, isNull, gt } from 'drizzle-orm';
import { db, bypassScope } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import {
  BILLING_PLANS,
  type PlanKey,
} from '../../../domain/billingAndTools.ts';
import {
  PLAN_ACTIVE_STANDING_INTENTS,
  PLAN_FEATURE_MIN_PLAN,
  PLAN_RETENTION_DAY_CAPS,
  PLAN_USAGE_LIMITS,
  USAGE_METRIC_KEYS,
  planFeatureAvailable,
  planFeatureNotInPlanMessage,
  usageLimitForPlan,
  type PlanFeature,
} from '../../../domain/entitlements.ts';
import { subscriptionKeepsAccess, trialActive, trialEntitlementPlanKey } from '../../../domain/subscriptionAccess.ts';
import { defaultPlanName, getActivePlanVersion, type PlanVersionWithFeatures } from './catalog.ts';

export interface ResolvedFeature {
  enabled: boolean;
  limitValue: number | null;
  unit: string;
  source: 'plan' | 'addon' | 'contract' | 'admin' | 'promotion';
}

export interface ResolvedEntitlements {
  planKey: PlanKey;
  planName: string;
  planVersionId: string | null;
  subscriptionStatus: string;
  addons: string[];
  seatLimit: number;
  extraSeats: number;
  features: Record<string, ResolvedFeature>;
}

function staticFeatures(planKey: PlanKey): Record<string, ResolvedFeature> {
  const out: Record<string, ResolvedFeature> = {};
  for (const metric of USAGE_METRIC_KEYS) {
    out[metric] = {
      enabled: (PLAN_USAGE_LIMITS[planKey]?.[metric] ?? 0) > 0,
      limitValue: PLAN_USAGE_LIMITS[planKey]?.[metric] ?? 0,
      unit: 'units/month',
      source: 'plan',
    };
  }
  out['max_seats'] = { enabled: true, limitValue: (BILLING_PLANS[planKey]?.includedSeats ?? 0) + (BILLING_PLANS[planKey]?.maxExtraSeats ?? 0), unit: 'seats', source: 'plan' };
  out['active_standing_intents'] = {
    enabled: true,
    limitValue: Number.isFinite(PLAN_ACTIVE_STANDING_INTENTS[planKey]) ? PLAN_ACTIVE_STANDING_INTENTS[planKey] : null,
    unit: 'intents',
    source: 'plan',
  };
  out['retention_days'] = { enabled: true, limitValue: PLAN_RETENTION_DAY_CAPS[planKey] ?? 365, unit: 'days', source: 'plan' };
  for (const feature of Object.keys(PLAN_FEATURE_MIN_PLAN) as PlanFeature[]) {
    out[feature] = { enabled: planFeatureAvailable(planKey, feature), limitValue: null, unit: '', source: 'plan' };
  }
  return out;
}

export async function resolveEntitlements(organizationId: string): Promise<ResolvedEntitlements | null> {
  return bypassScope(async () => {
    const [sub] = await db
      .select()
      .from(s.subscriptions)
      .where(eq(s.subscriptions.organizationId, organizationId))
      .limit(1);
    if (!sub) return null;

    const effectivePlanKey = trialEntitlementPlanKey(sub);
    let version: PlanVersionWithFeatures | null = null;
    if (sub.planVersionId && !trialActive(sub) && effectivePlanKey === sub.planKey) {
      const [row] = await db.select().from(s.planVersions).where(eq(s.planVersions.id, sub.planVersionId)).limit(1);
      if (row) {
        const featureRows = await db.select().from(s.planFeatures).where(eq(s.planFeatures.planVersionId, row.id));
        version = {
          id: row.id,
          planKey: row.planKey as PlanKey,
          planName: defaultPlanName(row.planKey),
          version: row.version,
          monthlyPriceUsd: row.monthlyPriceUsd,
          annualDiscountPercent: row.annualDiscountPercent,
          includedSeats: row.includedSeats,
          extraSeatMonthlyUsd: row.extraSeatMonthlyUsd,
          maxExtraSeats: row.maxExtraSeats,
          trialDays: row.trialDays,
          features: Object.fromEntries(featureRows.map((f) => [f.featureKey, { enabled: f.enabled, limitValue: f.limitValue, unit: f.unit }])),
        };
      }
    }
    if (!version) version = await getActivePlanVersion(effectivePlanKey);

    const features: Record<string, ResolvedFeature> = version
      ? Object.fromEntries(
          Object.entries(version.features).map(([key, value]) => [
            key,
            { enabled: value.enabled, limitValue: value.limitValue, unit: value.unit, source: 'plan' as const },
          ]),
        )
      : staticFeatures(effectivePlanKey);

    // Explicit contract/admin overrides win over the plan version.
    const now = new Date();
    const overrides = await db
      .select()
      .from(s.entitlements)
      .where(
        and(
          eq(s.entitlements.organizationId, organizationId),
          lte(s.entitlements.effectiveFrom, now),
          or(isNull(s.entitlements.effectiveTo), gt(s.entitlements.effectiveTo, now)),
        ),
      )
      // Apply oldest first so a later grant/revocation for the same feature is
      // the effective override. Reversing this made an older grant win over a
      // newer revocation and defeated marketplace access removal.
      .orderBy(asc(s.entitlements.createdAt), asc(s.entitlements.id));
    for (const override of overrides) {
      features[override.featureKey] = {
        enabled: override.enabled,
        limitValue: override.limitValue,
        unit: features[override.featureKey]?.unit ?? '',
        source: override.source === 'contract' ? 'contract' : override.source === 'promotion' ? 'promotion' : 'admin',
      };
    }

    // Add-on effects that are not plan-version features.
    const addons = Array.isArray(sub.addons) ? sub.addons : [];
    if (addons.includes('a2a_relay') && features['a2a_requests']?.limitValue != null) {
      features['a2a_requests'] = { ...features['a2a_requests'], limitValue: features['a2a_requests'].limitValue * 3, source: 'addon' };
    }

    const maxSeats = features['max_seats']?.limitValue ?? version?.includedSeats ?? 1;
    const seatLimit = typeof sub.seatLimit === 'number' ? Math.min(sub.seatLimit, maxSeats) : maxSeats;
    return {
      planKey: effectivePlanKey,
      planName: trialActive(sub) ? 'Trial - Pro' : (sub.planName || version?.planName || defaultPlanName(effectivePlanKey)),
      planVersionId: version?.id ?? sub.planVersionId ?? null,
      subscriptionStatus: sub.status,
      addons,
      seatLimit,
      extraSeats: typeof sub.extraSeats === 'number' ? sub.extraSeats : 0,
      features,
    };
  });
}

export async function requireEntitlement(organizationId: string, featureKey: string): Promise<{ ok: boolean; status: number; message: string }> {
  const resolved = await resolveEntitlements(organizationId);
  if (!resolved) return { ok: false, status: 403, message: planFeatureNotInPlanMessage(null, featureKey as PlanFeature) };
  const [sub] = await bypassScope(() => db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, organizationId)).limit(1));
  if (!subscriptionKeepsAccess(sub ?? null)) {
    return { ok: false, status: 402, message: 'Your subscription is not active right now; this feature requires an active subscription. Renew or upgrade to continue.' };
  }
  const feature = resolved.features[featureKey];
  if (feature) {
    if (!feature.enabled) {
      return { ok: false, status: 403, message: planFeatureNotInPlanMessage(resolved.planName, featureKey as PlanFeature) };
    }
    return { ok: true, status: 200, message: '' };
  }
  if (featureKey in PLAN_FEATURE_MIN_PLAN && !planFeatureAvailable(resolved.planKey, featureKey as PlanFeature)) {
    return { ok: false, status: 403, message: planFeatureNotInPlanMessage(resolved.planName, featureKey as PlanFeature) };
  }
  return { ok: true, status: 200, message: '' };
}

export function resolvedUsageLimit(
  resolved: { planKey: PlanKey; addons: string[]; features?: Record<string, { limitValue: number | null }> } | null,
  metricKey: string,
): number {
  if (!resolved) return 0;
  const feature = resolved.features?.[metricKey];
  if (feature) return feature.limitValue == null ? Infinity : feature.limitValue;
  return usageLimitForPlan(resolved.planKey, metricKey, resolved.addons);
}
