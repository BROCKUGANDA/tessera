import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildPlanCardBullets,
  buildComparisonGroups,
  buildSharedBaselineText,
  formatUsdCompact,
  planCtaLabel,
  planSignupHref,
} from '../../../components/billing/PlanValueList.tsx';
import {
  BILLING_PLANS,
  PLAN_COMMERCIAL_TERMS,
  PUBLIC_PLAN_KEYS,
  planPriceMath,
  cycleEquivalentMonthlyUsd,
  perSeatMonthlyUsd,
  type PlanEntitlement,
  type PlanKey,
} from '../../../domain/billingAndTools.ts';
import {
  PLAN_ACTIVE_STANDING_INTENTS,
  PLAN_FEATURE_MIN_PLAN,
  PLAN_RETENTION_DAY_CAPS,
  PLAN_USAGE_LIMITS,
  USAGE_METRIC_KEYS,
  planFeatureAvailable,
  type PlanFeature,
  type UsageMetricKey,
} from '../../../domain/entitlements.ts';
import {
  PLAN_SHARED_BASELINE,
  buildPlanEntitlements,
  buildPlanHighlights,
  orderedPlanFeatureKeys,
  type PlanEntitlementSource,
  type PlanFeatureValue,
  type PlanVersionWithFeatures,
} from './catalog.ts';

// ---------------------------------------------------------------------------
// Fixtures: parse the real catalog seed so the tests run without a database and
// catch drift between migrations, domain enforcement constants and UI copy.
// ---------------------------------------------------------------------------

const SEED_PATH = new URL('../../../../scripts/migrations/20261231_z_commercial_catalog_seed.sql', import.meta.url);

interface ParsedSeedVersion {
  id: string;
  planKey: PlanKey;
  version: number;
  monthlyPriceUsd: number | null;
  annualDiscountPercent: number;
  includedSeats: number;
  extraSeatMonthlyUsd: number;
  maxExtraSeats: number;
  trialDays: number;
}

function parseSeed(): { versions: Map<PlanKey, PlanVersionWithFeatures>; raw: Map<PlanKey, ParsedSeedVersion> } {
  const sql = readFileSync(SEED_PATH, 'utf8');
  const featuresByVersion = new Map<string, Record<string, PlanFeatureValue>>();
  for (const match of sql.matchAll(
    /^\s*\('(pv_[a-z]+_v\d+)', '([A-Za-z0-9_]+)', (true|false), (NULL|-?\d+), '([^']*)'\),?\s*$/gm,
  )) {
    const [, versionId, featureKey, enabled, limitRaw, unit] = match;
    const features = featuresByVersion.get(versionId) ?? {};
    features[featureKey] = {
      enabled: enabled === 'true',
      limitValue: limitRaw === 'NULL' ? null : Number(limitRaw),
      unit,
    };
    featuresByVersion.set(versionId, features);
  }

  const raw = new Map<PlanKey, ParsedSeedVersion>();
  const versions = new Map<PlanKey, PlanVersionWithFeatures>();
  for (const match of sql.matchAll(
    /^\s*\('(pv_([a-z]+)_v(\d+))', '([a-z]+)', (\d+), (NULL|\d+), (\d+), (\d+), (\d+), (\d+), (\d+), (true|false)\),?\s*$/gm,
  )) {
    const [
      ,
      id,
      planKeyFromId,
      versionFromId,
      keyValue,
      versionValue,
      monthlyRaw,
      annualRaw,
      includedRaw,
      extraSeatRaw,
      maxExtraRaw,
      trialRaw,
      active,
    ] = match;
    if (active !== 'true') continue;
    const planKey = keyValue as PlanKey;
    assert.equal(planKeyFromId, planKey, `seed version id ${id} should match plan key`);
    const parsed: ParsedSeedVersion = {
      id,
      planKey,
      version: Number(versionFromId),
      monthlyPriceUsd: monthlyRaw === 'NULL' ? null : Number(monthlyRaw),
      annualDiscountPercent: Number(annualRaw),
      includedSeats: Number(includedRaw),
      extraSeatMonthlyUsd: Number(extraSeatRaw),
      maxExtraSeats: Number(maxExtraRaw),
      trialDays: Number(trialRaw),
    };
    raw.set(planKey, parsed);
    versions.set(planKey, {
      id: parsed.id,
      planKey,
      planName: BILLING_PLANS[planKey].name,
      version: Number(versionValue),
      monthlyPriceUsd: parsed.monthlyPriceUsd,
      annualDiscountPercent: parsed.annualDiscountPercent,
      includedSeats: parsed.includedSeats,
      extraSeatMonthlyUsd: parsed.extraSeatMonthlyUsd,
      maxExtraSeats: parsed.maxExtraSeats,
      trialDays: parsed.trialDays,
      features: featuresByVersion.get(id) ?? {},
    });
  }
  return { versions, raw };
}

const seed = parseSeed();

function seededVersion(planKey: PlanKey): PlanVersionWithFeatures {
  const version = seed.versions.get(planKey);
  assert.ok(version, `seed is missing plan version for ${planKey}`);
  return version;
}

function withFeatures(planKey: PlanKey, mutate: (features: Record<string, PlanFeatureValue>) => void): PlanEntitlementSource {
  const base = seededVersion(planKey);
  const features: Record<string, PlanFeatureValue> = structuredClone(base.features);
  mutate(features);
  return { ...base, features };
}

interface PresentationPlan {
  key: PlanKey;
  name: string;
  monthlyUsd: number | null;
  includedSeats: number;
  extraSeatMonthlyUsd: number;
  maxExtraSeats: number;
  annualDiscountPercent: number;
  bestFor: string;
  tagline: string;
  highlights: string[];
  entitlements: PlanEntitlement[];
  commercialTerms: string[];
}

function presentationPlans(): PresentationPlan[] {
  return PUBLIC_PLAN_KEYS.map((key) => {
    const version = seededVersion(key);
    const entitlements = buildPlanEntitlements(version);
    const def = BILLING_PLANS[key];
    return {
      key,
      name: def.name,
      monthlyUsd: version.monthlyPriceUsd,
      includedSeats: version.includedSeats,
      extraSeatMonthlyUsd: version.extraSeatMonthlyUsd,
      maxExtraSeats: version.maxExtraSeats,
      annualDiscountPercent: version.annualDiscountPercent,
      bestFor: def.bestFor,
      tagline: def.tagline,
      highlights: buildPlanHighlights(version, entitlements),
      entitlements,
      commercialTerms: [...PLAN_COMMERCIAL_TERMS[key]],
    };
  });
}

function entitlementMap(planKey: PlanKey): Map<string, PlanEntitlement> {
  return new Map(buildPlanEntitlements(seededVersion(planKey)).map((entry) => [entry.key, entry]));
}

// Expected values are independently written from the approved plan brief so a
// silent limit change in the seed fails the test.
const EXPECTED = {
  free: {
    seats: 1,
    extraSeats: 0,
    intents: 1,
    agents: 0,
    runs: 10,
    intros: 2,
    a2a: 0,
    aiTasks: 10,
    retention: 30,
    gates: [] as PlanFeature[],
  },
  professional: {
    seats: 1,
    extraSeats: 4,
    intents: 5,
    agents: 1,
    runs: 50,
    intros: 10,
    a2a: 0,
    aiTasks: 100,
    retention: 90,
    gates: [] as PlanFeature[],
  },
  team: {
    seats: 15,
    extraSeats: 35,
    intents: 40,
    agents: 5,
    runs: 250,
    intros: 50,
    a2a: 250,
    aiTasks: 500,
    retention: 365,
    gates: ['csvVcardImport', 'apiKeysWebhooks', 'a2aGatewayAllowlist'] as PlanFeature[],
  },
  network: {
    seats: 50,
    extraSeats: 150,
    intents: 150,
    agents: 25,
    runs: 1000,
    intros: 200,
    a2a: 1000,
    aiTasks: 2000,
    retention: 730,
    gates: [
      'oidcSso',
      'complianceWorkbench',
      'csvVcardImport',
      'apiKeysWebhooks',
      'a2aGatewayAllowlist',
      'curatedSalonsReferrals',
    ] as PlanFeature[],
  },
  enterprise: {
    seats: 250,
    extraSeats: 750,
    intents: null,
    agents: 50,
    runs: 5000,
    intros: 1000,
    a2a: 5000,
    aiTasks: 10000,
    retention: 3653,
    gates: [
      'oidcSso',
      'samlScim',
      'complianceWorkbench',
      'csvVcardImport',
      'apiKeysWebhooks',
      'a2aGatewayAllowlist',
      'curatedSalonsReferrals',
    ] as PlanFeature[],
  },
} as const;

// ---------------------------------------------------------------------------
// Seed / static enforcement consistency
// ---------------------------------------------------------------------------

test('seeded catalog matches published plan prices, seats and enforced static limits', () => {
  for (const key of PUBLIC_PLAN_KEYS) {
    const version = seededVersion(key);
    const raw = seed.raw.get(key);
    const def = BILLING_PLANS[key];
    assert.ok(raw, `seed missing raw version for ${key}`);
    assert.equal(version.monthlyPriceUsd, def.monthlyUsd, `${key} monthly price`);
    assert.equal(version.includedSeats, def.includedSeats, `${key} included seats`);
    assert.equal(version.extraSeatMonthlyUsd, def.extraSeatMonthlyUsd, `${key} extra seat price`);
    assert.equal(version.maxExtraSeats, def.maxExtraSeats, `${key} max extra seats`);
    assert.equal(version.annualDiscountPercent, key === 'free' || key === 'enterprise' ? 0 : 20, `${key} annual discount`);
    assert.equal(version.trialDays, def.key === 'professional' ? 2 : 0, `${key} trial days`);

    assert.equal(
      version.features['max_seats']?.limitValue,
      def.includedSeats + def.maxExtraSeats,
      `${key} max_seats equals included + extra cap`,
    );
    assert.equal(
      version.features['retention_days']?.limitValue,
      PLAN_RETENTION_DAY_CAPS[key],
      `${key} retention seed matches enforcement cap`,
    );
    const seededIntents = version.features['active_standing_intents']?.limitValue;
    const expectedIntents = Number.isFinite(PLAN_ACTIVE_STANDING_INTENTS[key]) ? PLAN_ACTIVE_STANDING_INTENTS[key] : null;
    assert.equal(seededIntents, expectedIntents, `${key} standing intention seed matches enforcement`);

    for (const metric of USAGE_METRIC_KEYS) {
      assert.equal(
        version.features[metric]?.limitValue,
        PLAN_USAGE_LIMITS[key][metric],
        `${key}.${metric} seed matches enforcement`,
      );
    }
    for (const gate of orderedPlanFeatureKeys()) {
      assert.equal(
        version.features[gate]?.enabled,
        planFeatureAvailable(key, gate),
        `${key}.${gate} seed matches static feature gate`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// Entitlement mapping
// ---------------------------------------------------------------------------

test('every displayed entitlement maps to an enforced plan_features row or the declared shared baseline', () => {
  for (const key of PUBLIC_PLAN_KEYS) {
    const version = seededVersion(key);
    const entries = buildPlanEntitlements(version);
    const byKey = new Map(entries.map((entry) => [entry.key, entry]));
    assert.equal(byKey.size, entries.length, `${key} entitlement keys must be unique`);

    const baseline = entries.filter((entry) => entry.kind === 'baseline');
    assert.deepEqual(
      baseline.map((entry) => entry.key),
      PLAN_SHARED_BASELINE.map((entry) => entry.key),
      `${key} includes the shared all-plan baseline`,
    );

    for (const entry of entries) {
      assert.ok(
        ['capacity', 'discovery', 'governance', 'integrations', 'baseline'].includes(entry.category),
        `${key}.${entry.key} has a known category`,
      );
      assert.ok(entry.label.length > 0, `${key}.${entry.key} has a label`);
      assert.ok(entry.value.length > 0, `${key}.${entry.key} has a value`);

      if (entry.kind === 'baseline') {
        assert.equal(entry.shared, true, `${key}.${entry.key} baseline is shared`);
        assert.equal(entry.included, true, `${key}.${entry.key} baseline is included`);
        assert.equal(entry.featureKey, null, `${key}.${entry.key} baseline is not gated`);
        assert.equal(entry.category, 'baseline');
        continue;
      }

      assert.equal(entry.shared, false, `${key}.${entry.key} non-baseline entry is plan-specific`);
      assert.ok(entry.featureKey, `${key}.${entry.key} names an enforced feature key`);
      assert.ok(
        entry.featureKey in version.features,
        `${key}.${entry.key} maps to plan_features.${entry.featureKey}`,
      );

      if (entry.kind === 'feature') {
        assert.equal(entry.key, entry.featureKey, `${key}.${entry.key} gate key equals feature key`);
        assert.ok(entry.featureKey in PLAN_FEATURE_MIN_PLAN, `${key}.${entry.key} is a known gate`);
        assert.equal(
          entry.included,
          Boolean(version.features[entry.featureKey]?.enabled),
          `${key}.${entry.key} gate mirrors plan_features.enabled`,
        );
        assert.equal(entry.value, entry.included ? 'Included' : 'Not included');
        continue;
      }

      assert.equal(entry.kind, 'limit', `${key}.${entry.key} is a limit`);
      if (entry.key === 'seats') {
        assert.equal(entry.limit, version.includedSeats);
        assert.equal(entry.featureKey, 'max_seats');
      } else if (entry.key === 'extra_seats') {
        const cap = version.features['max_seats']?.limitValue ?? version.includedSeats + version.maxExtraSeats;
        assert.equal(entry.limit, Math.min(version.maxExtraSeats, Math.max(0, cap - version.includedSeats)));
        assert.equal(entry.featureKey, 'max_seats');
      } else if (entry.key === 'active_standing_intents') {
        const seeded = version.features['active_standing_intents']?.limitValue;
        assert.equal(entry.limit, seeded == null ? null : seeded);
        assert.equal(entry.unlimited, seeded == null);
      } else if (entry.key === 'retention_days') {
        assert.equal(entry.limit, version.features['retention_days']?.limitValue);
      } else {
        assert.ok(
          (USAGE_METRIC_KEYS as readonly string[]).includes(entry.key),
          `${key}.${entry.key} is a metered allowance`,
        );
        assert.equal(entry.limit, version.features[entry.key]?.limitValue);
        assert.equal(entry.unlimited, false);
      }
    }
  }
});

test('Free and paid gates are accurate and no plan-only or paid-only claim contradicts Free', () => {
  for (const key of PUBLIC_PLAN_KEYS) {
    const expected = EXPECTED[key];
    const byKey = entitlementMap(key);

    assert.equal(byKey.get('seats')?.limit, expected.seats, `${key} seats`);
    assert.equal(byKey.get('seats')?.value, `${expected.seats} ${expected.seats === 1 ? 'seat' : 'seats'}`);
    assert.equal(byKey.get('extra_seats')?.limit, expected.extraSeats, `${key} extra seats`);
    assert.equal(byKey.get('extra_seats')?.included, expected.extraSeats > 0, `${key} extra seat availability`);
    assert.equal(byKey.get('active_standing_intents')?.limit, expected.intents, `${key} standing intentions`);
    assert.equal(byKey.get('active_standing_intents')?.unlimited, expected.intents == null);
    assert.equal(byKey.get('active_agents')?.limit, expected.agents, `${key} active agents`);
    assert.equal(byKey.get('active_agents')?.included, expected.agents > 0);
    assert.equal(byKey.get('discovery_runs')?.limit, expected.runs, `${key} discovery runs`);
    assert.equal(byKey.get('mutual_intros')?.limit, expected.intros, `${key} mutual introductions`);
    assert.equal(byKey.get('a2a_requests')?.limit, expected.a2a, `${key} A2A requests`);
    assert.equal(byKey.get('a2a_requests')?.included, expected.a2a > 0);
    assert.equal(byKey.get('ai_tasks')?.limit, expected.aiTasks, `${key} AI tasks`);
    assert.equal(byKey.get('retention_days')?.limit, expected.retention, `${key} retention days`);

    const actualGates = orderedPlanFeatureKeys().filter((gate) => byKey.get(gate)?.included);
    assert.deepEqual(actualGates, expected.gates, `${key} enabled feature gates`);

    for (const gate of orderedPlanFeatureKeys()) {
      assert.equal(
        byKey.get(gate)?.included,
        planFeatureAvailable(key, gate),
        `${key}.${gate} agrees with PLAN_FEATURE_MIN_PLAN`,
      );
      if (gate in PLAN_FEATURE_MIN_PLAN) {
        assert.equal(byKey.get(gate)?.included, planFeatureAvailable(key, gate));
        assert.equal(byKey.get(gate)?.kind, 'feature');
      }
    }
  }

  // Free must show every shared baseline item and no paid-only claim: every
  // gated capability is off on Free, and baseline entries are on every plan.
  const free = entitlementMap('free');
  for (const baseline of PLAN_SHARED_BASELINE) {
    assert.equal(free.get(baseline.key)?.included, true, `Free includes ${baseline.key}`);
    for (const key of PUBLIC_PLAN_KEYS) {
      const entry = entitlementMap(key).get(baseline.key);
      assert.equal(entry?.included, true, `${key} includes baseline ${baseline.key}`);
      assert.equal(entry?.value, baseline.value, `${key} baseline ${baseline.key} value`);
    }
  }
  for (const gate of orderedPlanFeatureKeys()) {
    assert.equal(free.get(gate)?.included, false, `Free must not be charged for gate ${gate}`);
  }
});

test('plan labels and commercial terms stay accurate and non-gated', () => {
  const free = entitlementMap('free');
  assert.equal(free.get('active_agents')?.value, 'Not included');
  assert.equal(free.get('a2a_requests')?.value, 'Not included');
  assert.equal(free.get('discovery_runs')?.value, '10 / month');
  assert.equal(free.get('mutual_intros')?.value, '2 / month');
  assert.equal(free.get('ai_tasks')?.value, '10 / month');
  assert.equal(free.get('retention_days')?.value, '30 days');

  const pro = entitlementMap('professional');
  assert.equal(pro.get('active_agents')?.value, '1 active agent');
  assert.equal(pro.get('discovery_runs')?.value, '50 / month');
  assert.equal(pro.get('retention_days')?.value, '90 days');

  const team = entitlementMap('team');
  assert.equal(team.get('active_agents')?.value, '5 active agents');
  assert.equal(team.get('a2a_requests')?.value, '250 / month');

  const network = entitlementMap('network');
  assert.equal(network.get('oidcSso')?.included, true);
  assert.equal(network.get('samlScim')?.included, false);
  assert.equal(network.get('curatedSalonsReferrals')?.value, 'Included');

  const enterprise = entitlementMap('enterprise');
  assert.equal(enterprise.get('active_standing_intents')?.value, 'Unlimited');
  assert.equal(enterprise.get('active_standing_intents')?.unlimited, true);
  assert.equal(enterprise.get('active_standing_intents')?.limit, null);
  assert.equal(enterprise.get('retention_days')?.value, 'Custom retention — up to 10 years');
  assert.equal(enterprise.get('samlScim')?.included, true);

  // Commercial terms (DPA/custom contracting) are additive plan data, never
  // part of the enforced entitlement matrix.
  for (const key of PUBLIC_PLAN_KEYS) {
    assert.equal(
      buildPlanEntitlements(seededVersion(key)).some((entry) => /dpa/i.test(entry.key)),
      false,
      `${key} must not present DPA as an enforced entitlement`,
    );
    if (key === 'enterprise') {
      assert.ok(PLAN_COMMERCIAL_TERMS[key].some((term) => /DPA/i.test(term)));
    } else {
      assert.deepEqual([...PLAN_COMMERCIAL_TERMS[key]], []);
    }
  }
  // Enterprise public baseline figures are still actual seeded allowances.
  assert.equal(enterprise.get('active_agents')?.limit, 50);
  assert.equal(enterprise.get('discovery_runs')?.limit, 5000);
  assert.equal(enterprise.get('mutual_intros')?.limit, 1000);
  assert.equal(enterprise.get('a2a_requests')?.limit, 5000);
  assert.equal(enterprise.get('ai_tasks')?.limit, 10000);
});

// ---------------------------------------------------------------------------
// Value normalization (Infinity / null / missing / custom)
// ---------------------------------------------------------------------------

test('unlimited, null, missing and custom values normalize consistently with enforcement', () => {
  // Present row with NULL standing intentions falls back to the static plan
  // limit (requireIntentRoom), not to unlimited.
  let intents = entitlementMap('team').get('active_standing_intents');
  const nullIntentTeam = buildPlanEntitlements(
    withFeatures('team', (features) => {
      features['active_standing_intents'] = { enabled: true, limitValue: null, unit: 'intents' };
    }),
  ).find((entry) => entry.key === 'active_standing_intents');
  assert.ok(nullIntentTeam);
  assert.equal(nullIntentTeam.value, '40 active');
  assert.equal(nullIntentTeam.limit, 40);
  assert.equal(nullIntentTeam.unlimited, false);
  assert.ok(intents);

  // An explicit Infinity limit is unlimited (Number.isFinite guard in requireIntentRoom).
  const infiniteIntent = buildPlanEntitlements(
    withFeatures('team', (features) => {
      features['active_standing_intents'] = { enabled: true, limitValue: Infinity, unit: 'intents' };
    }),
  ).find((entry) => entry.key === 'active_standing_intents');
  assert.equal(infiniteIntent?.value, 'Unlimited');
  assert.equal(infiniteIntent?.limit, null);
  assert.equal(infiniteIntent?.unlimited, true);
  assert.equal(infiniteIntent?.included, true);

  // Enterprise NULL falls back to its unlimited static allowance.
  const enterpriseNullIntents = buildPlanEntitlements(
    withFeatures('enterprise', (features) => {
      features['active_standing_intents'] = { enabled: true, limitValue: null, unit: 'intents' };
    }),
  ).find((entry) => entry.key === 'active_standing_intents');
  assert.equal(enterpriseNullIntents?.value, 'Unlimited');
  assert.equal(enterpriseNullIntents?.unlimited, true);

  // Present metered row with NULL is unlimited (resolvedUsageLimit).
  const unlimitedRuns = buildPlanEntitlements(
    withFeatures('team', (features) => {
      features['discovery_runs'] = { enabled: true, limitValue: null, unit: 'runs/month' };
    }),
  ).find((entry) => entry.key === 'discovery_runs');
  assert.equal(unlimitedRuns?.value, 'Unlimited');
  assert.equal(unlimitedRuns?.limit, null);
  assert.equal(unlimitedRuns?.unlimited, true);
  assert.equal(unlimitedRuns?.included, true);

  // Missing metered row falls back to the static plan allowance.
  const missingRuns = buildPlanEntitlements(
    withFeatures('team', (features) => {
      delete features['discovery_runs'];
    }),
  ).find((entry) => entry.key === 'discovery_runs');
  assert.equal(missingRuns?.value, '250 / month');
  assert.equal(missingRuns?.limit, 250);

  // Zero allowance is "Not included" and flagged not included.
  const zeroRuns = buildPlanEntitlements(
    withFeatures('team', (features) => {
      features['discovery_runs'] = { enabled: true, limitValue: 0, unit: 'runs/month' };
    }),
  ).find((entry) => entry.key === 'discovery_runs');
  assert.equal(zeroRuns?.value, 'Not included');
  assert.equal(zeroRuns?.limit, 0);
  assert.equal(zeroRuns?.included, false);
  assert.equal(zeroRuns?.unlimited, false);

  // Missing/non-positive retention falls back to the static plan cap.
  const missingRetention = buildPlanEntitlements(
    withFeatures('team', (features) => {
      delete features['retention_days'];
    }),
  ).find((entry) => entry.key === 'retention_days');
  assert.equal(missingRetention?.value, '365 days');
  assert.equal(missingRetention?.limit, 365);

  const enterpriseRetention = buildPlanEntitlements(
    withFeatures('enterprise', (features) => {
      features['retention_days'] = { enabled: true, limitValue: null, unit: 'days' };
    }),
  ).find((entry) => entry.key === 'retention_days');
  assert.equal(enterpriseRetention?.value, 'Custom retention — up to 10 years');
  assert.equal(enterpriseRetention?.limit, 3653);
  assert.equal(enterpriseRetention?.unlimited, false);

  // max_seats caps purchasable extras; maxExtraSeats cannot exceed it.
  const cappedExtras = buildPlanEntitlements(
    withFeatures('team', (features) => {
      features['max_seats'] = { enabled: true, limitValue: 20, unit: 'seats' };
    }),
  ).find((entry) => entry.key === 'extra_seats');
  assert.equal(cappedExtras?.limit, 5);
  assert.equal(cappedExtras?.value, 'Up to 5 extra seats');

  const noExtras = buildPlanEntitlements(
    withFeatures('team', (features) => {
      features['max_seats'] = { enabled: true, limitValue: 15, unit: 'seats' };
    }),
  ).find((entry) => entry.key === 'extra_seats');
  assert.equal(noExtras?.value, 'Not available');
  assert.equal(noExtras?.included, false);
  assert.equal(noExtras?.limit, 0);

  // Missing feature rows entirely fall back to static enforcement values.
  const bare = buildPlanEntitlements({
    planKey: 'team',
    monthlyPriceUsd: 490,
    annualDiscountPercent: 20,
    includedSeats: 15,
    extraSeatMonthlyUsd: 35,
    maxExtraSeats: 35,
    features: {},
  });
  const bareByKey = new Map(bare.map((entry) => [entry.key, entry]));
  assert.equal(bareByKey.get('seats')?.value, '15 seats');
  assert.equal(bareByKey.get('extra_seats')?.value, 'Up to 35 extra seats');
  assert.equal(bareByKey.get('active_standing_intents')?.value, '40 active');
  assert.equal(bareByKey.get('active_agents')?.value, '5 active agents');
  assert.equal(bareByKey.get('discovery_runs')?.value, '250 / month');
  assert.equal(bareByKey.get('retention_days')?.value, '365 days');
  assert.equal(bareByKey.get('csvVcardImport')?.included, true);
  assert.equal(bareByKey.get('samlScim')?.included, false);
});

// ---------------------------------------------------------------------------
// PlanValueList presentation (cards, shared baseline, comparison)
// ---------------------------------------------------------------------------

test('card bullets render 6-7 concrete values per plan from live entitlements', () => {
  const plans = presentationPlans();
  const byKey = new Map(plans.map((plan) => [plan.key, plan]));
  const expectedBullets: Record<PlanKey, number> = { free: 6, professional: 6, team: 7, network: 7, enterprise: 7 };
  const expectedText: Record<PlanKey, string[]> = {
    free: [
      '1 seat included',
      'extra seats not available',
      'No active agents',
      '1 active standing intention',
      '10 discovery runs/mo',
      '2 mutual introductions/mo',
      'No A2A requests',
      '10 AI tasks/mo',
      '30-day audit retention',
      'No advanced features',
    ],
    professional: [
      '1 seat included',
      'up to 4 extra seats at $65/mo each',
      '1 active agent',
      '5 active standing intentions',
      '50 discovery runs/mo',
      '10 mutual introductions/mo',
      'No A2A requests',
      '100 AI tasks/mo',
      '90-day audit retention',
      'No advanced features',
    ],
    team: [
      '15 seats included',
      'up to 35 extra seats at $35/mo each',
      '5 active agents',
      '40 active standing intentions',
      '250 discovery runs/mo',
      '50 mutual introductions/mo',
      '250 A2A requests/mo',
      '500 AI tasks/mo',
      '365-day audit retention',
      'Shared org graph & CSV/vCard import',
      'API keys & signed webhooks · Allowlisted A2A gateway',
    ],
    network: [
      '50 seats included',
      'up to 150 extra seats at $28/mo each',
      '25 active agents',
      '150 active standing intentions',
      '1,000 discovery runs/mo',
      '200 mutual introductions/mo',
      '1,000 A2A requests/mo',
      '2,000 AI tasks/mo',
      '730-day audit retention',
      'OIDC SSO readiness · Compliance readiness workbench',
      'Curated salons, referrals & endorsements',
    ],
    enterprise: [
      '250 seats included',
      'up to 750 extra seats at custom quote',
      '50 active agents',
      'Unlimited standing intentions',
      '5,000 discovery runs/mo',
      '1,000 mutual introductions/mo',
      '5,000 A2A requests/mo',
      '10,000 AI tasks/mo',
      'Custom retention — up to 10 years',
      'SAML 2.0 + SCIM 2.0 provisioning',
      'DPA support & security review',
    ],
  };

  for (const key of PUBLIC_PLAN_KEYS) {
    const bullets = buildPlanCardBullets(byKey.get(key), { billingCycle: 'monthly', formatUsd: formatUsdCompact });
    assert.equal(bullets.length, expectedBullets[key], `${key} bullet count`);
    const joined = bullets.map((bullet) => bullet.text).join('\n');
    for (const fragment of expectedText[key]) {
      assert.ok(joined.includes(fragment), `${key} bullets should include "${fragment}"\n${joined}`);
    }
  }

  // Annual cycle applies the plan discount to extra-seat prices and marks them annual.
  const annual = (key: PlanKey) => buildPlanCardBullets(byKey.get(key), { billingCycle: 'annual', formatUsd: formatUsdCompact }).map((b) => b.text).join('\n');
  assert.ok(annual('professional').includes('up to 4 extra seats at $52/mo each (annual)'));
  assert.ok(annual('team').includes('up to 35 extra seats at $28/mo each (annual)'));
  assert.ok(annual('network').includes('up to 150 extra seats at $22.40/mo each (annual)'));
  assert.ok(annual('enterprise').includes('up to 750 extra seats at custom quote'));
});

test('card bullets are derived from live entitlements, not hardcoded copy', () => {
  const plans = presentationPlans();
  const business = structuredClone(plans.find((plan) => plan.key === 'team')!);
  const entry = (key: string) => business.entitlements.find((item) => item.key === key)!;

  entry('seats').value = '27 seats';
  entry('seats').limit = 27;
  entry('discovery_runs').value = '333 / month';
  entry('discovery_runs').limit = 333;
  entry('active_standing_intents').value = '88 active';
  entry('active_standing_intents').limit = 88;
  entry('retention_days').value = '444 days';
  entry('retention_days').limit = 444;
  entry('csvVcardImport').value = 'Not included';
  entry('csvVcardImport').included = false;

  const bullets = buildPlanCardBullets(business, { billingCycle: 'monthly', formatUsd: formatUsdCompact });
  const text = bullets.map((bullet) => bullet.text).join('\n');
  assert.ok(text.includes('27 seats included'));
  assert.ok(text.includes('333 discovery runs/mo'));
  assert.ok(text.includes('88 active standing intentions'));
  assert.ok(text.includes('444-day audit retention'));
  assert.ok(!text.includes('Shared org graph & CSV/vCard import'));
  assert.ok(text.includes('API keys & signed webhooks · Allowlisted A2A gateway'));

  // Fallback: an older cached plan without entitlements renders highlights.
  const legacy = buildPlanCardBullets({
    key: 'team',
    name: 'Business',
    monthlyUsd: 490,
    highlights: ['Shared org graph & CSV import', 'API keys & signed webhooks'],
  });
  assert.deepEqual(legacy.map((bullet) => bullet.text), ['Shared org graph & CSV import', 'API keys & signed webhooks']);
});

test('shared baseline is present on every plan and never presented as paid-only', () => {
  for (const key of PUBLIC_PLAN_KEYS) {
    const list = buildPlanEntitlements(seededVersion(key));
    const text = buildSharedBaselineText(list);
    assert.ok(text, `${key} baseline text`);
    assert.ok(text.includes('Every plan includes'), `${key} baseline framing`);
    assert.ok(text.includes('mutual-consent rooms'), `${key} mutual-consent rooms`);
    assert.ok(text.includes('templates/meetings/.ics export'), `${key} .ics export`);
    assert.ok(text.includes('agent autonomy Levels 0–3'), `${key} autonomy levels`);
    assert.ok(text.includes('no paid introduction priority'), `${key} no paid priority`);
  }
  assert.equal(buildSharedBaselineText([]), null);
});

test('comparison matrix groups all enforced values and universal policy rows accurately', () => {
  const plans = presentationPlans();
  const groups = buildComparisonGroups(plans, { billingCycle: 'monthly', formatUsd: formatUsdCompact });
  assert.deepEqual(
    groups.map((group) => group.label),
    ['Capacity & seats', 'Discovery & AI allowances', 'Governance & security', 'Integrations & terms'],
  );

  const rowMap = new Map(groups.flatMap((group) => group.rows.map((row) => [row.key, row] as const)));
  assert.equal(rowMap.size, 23);
  const cells = (key: string) => rowMap.get(key)?.cells;

  assert.deepEqual(cells('seats'), ['1 seat', '1 seat', '15 seats', '50 seats', '250 seats']);
  assert.deepEqual(cells('extra_seats'), [
    'Not available',
    'Up to 4 extra seats · $65/mo each',
    'Up to 35 extra seats · $35/mo each',
    'Up to 150 extra seats · $28/mo each',
    'Up to 750 extra seats · custom quote',
  ]);
  assert.deepEqual(cells('active_standing_intents'), ['1 active', '5 active', '40 active', '150 active', 'Unlimited']);
  assert.deepEqual(cells('active_agents'), ['Not included', '1 active agent', '5 active agents', '25 active agents', '50 active agents']);
  assert.deepEqual(cells('discovery_runs'), ['10 / month', '50 / month', '250 / month', '1,000 / month', '5,000 / month']);
  assert.deepEqual(cells('mutual_intros'), ['2 / month', '10 / month', '50 / month', '200 / month', '1,000 / month']);
  assert.deepEqual(cells('a2a_requests'), ['Not included', 'Not included', '250 / month', '1,000 / month', '5,000 / month']);
  assert.deepEqual(cells('ai_tasks'), ['10 / month', '100 / month', '500 / month', '2,000 / month', '10,000 / month']);
  assert.deepEqual(cells('retention_days'), ['30 days', '90 days', '365 days', '730 days', 'Custom retention — up to 10 years']);

  // Conditional gates: only ever "Included" when the entitlement is included.
  for (const gate of orderedPlanFeatureKeys()) {
    const cellsForGate = cells(gate);
    assert.ok(cellsForGate, `${gate} row present`);
    plans.forEach((plan, index) => {
      const entry = plan.entitlements.find((item) => item.key === gate);
      assert.equal(cellsForGate[index], entry?.included ? 'Included' : '—', `${plan.key}.${gate} cell`);
    });
  }
  assert.deepEqual(cells('oidcSso'), ['—', '—', '—', 'Included', 'Included']);
  assert.deepEqual(cells('samlScim'), ['—', '—', '—', '—', 'Included']);
  assert.deepEqual(cells('complianceWorkbench'), ['—', '—', '—', 'Included', 'Included']);
  assert.deepEqual(cells('csvVcardImport'), ['—', '—', 'Included', 'Included', 'Included']);
  assert.deepEqual(cells('apiKeysWebhooks'), ['—', '—', 'Included', 'Included', 'Included']);
  assert.deepEqual(cells('a2aGatewayAllowlist'), ['—', '—', 'Included', 'Included', 'Included']);
  assert.deepEqual(cells('curatedSalonsReferrals'), ['—', '—', '—', 'Included', 'Included']);

  // Shared baseline and commercial terms are represented for every plan.
  assert.deepEqual(cells('autonomy_levels'), ['Levels 0–3', 'Levels 0–3', 'Levels 0–3', 'Levels 0–3', 'Levels 0–3']);
  assert.deepEqual(cells('mutual_consent_rooms'), ['Included', 'Included', 'Included', 'Included', 'Included']);
  assert.deepEqual(cells('templates_meetings_ics'), ['Included', 'Included', 'Included', 'Included', 'Included']);
  assert.deepEqual(cells('no_paid_introduction_priority'), ['Never', 'Never', 'Never', 'Never', 'Never']);
  assert.deepEqual(cells('refunds'), Array(5).fill('Not offered — no-refund policy'));
  assert.deepEqual(cells('dpa_security_pack'), Array(5).fill('Available on request'));
  assert.deepEqual(cells('enterprise_terms'), [
    '—',
    '—',
    '—',
    '—',
    'DPA support & security review · Custom contract & procurement terms',
  ]);

  // Every "limit" row except extra seats displays the entitlement value verbatim.
  for (const key of ['seats', 'active_standing_intents', 'active_agents', 'discovery_runs', 'mutual_intros', 'a2a_requests', 'ai_tasks', 'retention_days']) {
    const cellsForKey = cells(key);
    assert.ok(cellsForKey);
    plans.forEach((plan, index) => {
      const entry = plan.entitlements.find((item) => item.key === key);
      assert.equal(cellsForKey[index], entry?.value, `${plan.key}.${key} cell mirrors entitlement value`);
    });
  }

  // Annual cycle discounts extra seats pro-rata and labels the cycle.
  const annual = buildComparisonGroups(plans, { billingCycle: 'annual', formatUsd: formatUsdCompact });
  const annualExtras = annual.flatMap((group) => group.rows).find((row) => row.key === 'extra_seats');
  assert.deepEqual(annualExtras?.cells, [
    'Not available',
    'Up to 4 extra seats · $52/mo each (annual)',
    'Up to 35 extra seats · $28/mo each (annual)',
    'Up to 150 extra seats · $22.40/mo each (annual)',
    'Up to 750 extra seats · custom quote',
  ]);

  // Stale cached plans without entitlements fall back to highlights, not a broken matrix.
  assert.deepEqual(buildComparisonGroups([{ key: 'free', name: 'Free', monthlyUsd: 0 }]), []);
});

test('public signup CTAs preserve plan, cycle and currency intent', () => {
  assert.equal(planSignupHref({ key: 'free', monthlyUsd: 0 }, 'annual', 'NGN'), '/auth/sign-up?plan=free');
  assert.equal(
    planSignupHref({ key: 'professional', monthlyUsd: 95 }, 'monthly', 'USD'),
    '/auth/sign-up?plan=professional&cycle=monthly&currency=USD',
  );
  assert.equal(
    planSignupHref({ key: 'team', monthlyUsd: 490 }, 'annual', 'NGN'),
    '/auth/sign-up?plan=team&cycle=annual&currency=NGN',
  );
  assert.equal(
    planSignupHref({ key: 'network', monthlyUsd: 1400 }, 'annual', 'eur'),
    '/auth/sign-up?plan=network&cycle=annual&currency=EUR',
  );
  assert.equal(planSignupHref({ key: 'enterprise', monthlyUsd: null }, 'annual', 'USD'), '/request-demo');
  assert.equal(planCtaLabel({ name: 'Free', monthlyUsd: 0 }), 'Start Free');
  assert.equal(planCtaLabel({ name: 'Pro', monthlyUsd: 95 }), 'Choose Pro');
  assert.equal(planCtaLabel({ name: 'Enterprise', monthlyUsd: null }), 'Request briefing / custom');
});

test('display price math matches the server quote and per-seat framing', () => {
  const pro = planPriceMath(95, 20, 'annual');
  assert.equal(pro.effectiveMonthlyUsd, 76);
  assert.equal(pro.annualTotalUsd, 912);
  assert.equal(pro.annualSavingsUsd, 228);
  assert.equal(pro.annualDiscountPercent, 20);

  const business = planPriceMath(490, 20, 'annual');
  assert.equal(business.effectiveMonthlyUsd, 392);
  assert.equal(business.annualTotalUsd, 4704);
  assert.equal(business.annualSavingsUsd, 1176);

  const network = planPriceMath(1400, 20, 'annual');
  assert.equal(network.effectiveMonthlyUsd, 1120);
  assert.equal(network.annualTotalUsd, 13440);
  assert.equal(network.annualSavingsUsd, 3360);

  assert.equal(planPriceMath(95, 20, 'monthly').effectiveMonthlyUsd, 95);
  assert.equal(cycleEquivalentMonthlyUsd(65, 20, 'annual'), 52);
  assert.equal(cycleEquivalentMonthlyUsd(28, 20, 'annual'), 22.4);
  assert.equal(cycleEquivalentMonthlyUsd(35, 20, 'monthly'), 35);
  assert.equal(cycleEquivalentMonthlyUsd(35, 200, 'annual'), 3.5);

  assert.ok(Math.abs((perSeatMonthlyUsd(392, 15) ?? 0) - 26.1333333333) < 0.0001);
  assert.equal(perSeatMonthlyUsd(76, 1), 76);
  assert.equal(perSeatMonthlyUsd(76, 0), null);
  assert.equal(perSeatMonthlyUsd(76, -3), null);
});

// Keep unused type imports referenced for future fixture extensions.
export type { PlanVersionWithFeatures, UsageMetricKey };
