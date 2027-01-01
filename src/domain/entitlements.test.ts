import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAN_ACTIVE_STANDING_INTENTS,
  PLAN_RETENTION_DAY_CAPS,
  PLAN_USAGE_LIMITS,
  USAGE_METRIC_KEYS,
  clampRetentionDays,
  formatUsageLimit,
  planRetentionCapDays,
  planFeatureAvailable,
  buildFeatureAccessMap,
  effectivePlanFeatureAvailable,
  usageBarPercent,
  usageLimitForPlan,
  usageOverLimit,
} from './entitlements.ts';
import {
  BILLING_PLANS,
  PLAN_COMMERCIAL_TERMS,
  PUBLIC_PLAN_KEYS,
  calculateBillingQuote,
  cycleEquivalentMonthlyUsd,
  perSeatMonthlyUsd,
  planPriceMath,
} from './billingAndTools.ts';

test('usage allowances are defined for every metric on every plan and rise with plan tier', () => {
  const tiers = ['free', 'professional', 'team', 'network', 'enterprise'] as const;
  for (const metric of USAGE_METRIC_KEYS) {
    for (const tier of tiers) {
      assert.equal(typeof PLAN_USAGE_LIMITS[tier][metric], 'number');
    }
    for (let i = 1; i < tiers.length; i += 1) {
      assert.ok(
        PLAN_USAGE_LIMITS[tiers[i]][metric] >= PLAN_USAGE_LIMITS[tiers[i - 1]][metric],
        `${metric} should not shrink from ${tiers[i - 1]} to ${tiers[i]}`,
      );
    }
  }
  assert.equal(usageLimitForPlan('professional', 'a2a_requests'), 0);
  assert.ok(usageLimitForPlan('team', 'a2a_requests') > 0);
});

test('usage limits fall back to Professional for unknown plans and format cleanly', () => {
  assert.equal(usageLimitForPlan('mystery', 'discovery_runs'), PLAN_USAGE_LIMITS.professional.discovery_runs);
  assert.equal(formatUsageLimit(1000), '1,000');
  assert.equal(formatUsageLimit(0), 'Not included');
  assert.equal(formatUsageLimit(Infinity), 'Unlimited');
});

test('usage gates treat a zero allowance as not included and finite caps as inclusive limits', () => {
  assert.equal(usageOverLimit(0, 0), false);
  assert.equal(usageOverLimit(1, 0), true);
  assert.equal(usageOverLimit(49, 50), false);
  assert.equal(usageOverLimit(50, 50), true);
  assert.equal(usageOverLimit(50000, Infinity), false);
  assert.equal(usageBarPercent(25, 100), 25);
  assert.equal(usageBarPercent(200, 100), 100);
});

test('plan features, seat counts and retention match the public billing catalog', () => {
  assert.equal(planFeatureAvailable('professional', 'apiKeysWebhooks'), false);
  assert.equal(planFeatureAvailable('team', 'apiKeysWebhooks'), true);
  assert.equal(planFeatureAvailable('network', 'oidcSso'), true);
  assert.equal(planFeatureAvailable('network', 'samlScim'), false);
  assert.equal(planFeatureAvailable('enterprise', 'samlScim'), true);
  assert.equal(BILLING_PLANS.professional.includedSeats, 1);
  assert.equal(BILLING_PLANS.team.includedSeats, 15);
  assert.equal(BILLING_PLANS.network.includedSeats, 50);
  assert.equal(BILLING_PLANS.enterprise.includedSeats, 250);
  assert.equal(PLAN_RETENTION_DAY_CAPS.professional, 90);
  assert.equal(PLAN_RETENTION_DAY_CAPS.network, 730);
  assert.equal(PLAN_ACTIVE_STANDING_INTENTS.team, 40);
});

test('effective UI feature access honors server grants and revocations before static plan fallback', () => {
  const granted = buildFeatureAccessMap('professional', {
    apiKeysWebhooks: { enabled: true },
    internalOnlyFeature: { enabled: true },
  });
  assert.equal(granted.apiKeysWebhooks, true);
  assert.equal(granted.csvVcardImport, false);
  assert.equal('internalOnlyFeature' in granted, false);

  const revoked = buildFeatureAccessMap('team', { apiKeysWebhooks: { enabled: false } });
  assert.equal(revoked.apiKeysWebhooks, false);
  assert.equal(revoked.csvVcardImport, true);

  assert.equal(effectivePlanFeatureAvailable('professional', 'apiKeysWebhooks', granted), true);
  assert.equal(effectivePlanFeatureAvailable('team', 'apiKeysWebhooks', revoked), false);
  assert.equal(effectivePlanFeatureAvailable('team', 'csvVcardImport'), true);
  assert.equal(effectivePlanFeatureAvailable('unknown', 'samlScim'), false);
});

test('public plan catalog exposes every commercial tier including Network', () => {
  assert.deepEqual([...PUBLIC_PLAN_KEYS], ['free', 'professional', 'team', 'network', 'enterprise']);
  assert.equal(BILLING_PLANS.free.monthlyUsd, 0);
  assert.equal(BILLING_PLANS.professional.name, 'Pro');
  assert.equal(BILLING_PLANS.team.name, 'Business');
  assert.equal(BILLING_PLANS.network.name, 'Network');
  assert.equal(BILLING_PLANS.network.monthlyUsd, 1400);
  assert.equal(BILLING_PLANS.network.includedSeats, 50);
  assert.equal(BILLING_PLANS.enterprise.monthlyUsd, null);
  assert.equal(planFeatureAvailable('network', 'complianceWorkbench'), true);
  assert.equal(planFeatureAvailable('network', 'curatedSalonsReferrals'), true);
  assert.equal(planFeatureAvailable('network', 'samlScim'), false);
});

test('every plan resolves its entitlement matrix without leaking higher-tier features', () => {
  const matrix = {
    free: { csv: false, api: false, a2a: false, compliance: false, oidc: false, saml: false, salons: false },
    professional: { csv: false, api: false, a2a: false, compliance: false, oidc: false, saml: false, salons: false },
    team: { csv: true, api: true, a2a: true, compliance: false, oidc: false, saml: false, salons: false },
    network: { csv: true, api: true, a2a: true, compliance: true, oidc: true, saml: false, salons: true },
    enterprise: { csv: true, api: true, a2a: true, compliance: true, oidc: true, saml: true, salons: true },
  } as const;
  for (const [plan, expected] of Object.entries(matrix)) {
    assert.equal(planFeatureAvailable(plan, 'csvVcardImport'), expected.csv, `${plan} csv`);
    assert.equal(planFeatureAvailable(plan, 'apiKeysWebhooks'), expected.api, `${plan} api`);
    assert.equal(planFeatureAvailable(plan, 'a2aGatewayAllowlist'), expected.a2a, `${plan} a2a`);
    assert.equal(planFeatureAvailable(plan, 'complianceWorkbench'), expected.compliance, `${plan} compliance`);
    assert.equal(planFeatureAvailable(plan, 'oidcSso'), expected.oidc, `${plan} oidc`);
    assert.equal(planFeatureAvailable(plan, 'samlScim'), expected.saml, `${plan} saml`);
    assert.equal(planFeatureAvailable(plan, 'curatedSalonsReferrals'), expected.salons, `${plan} salons`);
  }
  assert.equal(usageLimitForPlan('free', 'active_agents'), 0);
  assert.equal(usageLimitForPlan('free', 'ai_tasks'), 10);
  assert.equal(usageLimitForPlan('network', 'ai_tasks'), 2000);
  assert.equal(PLAN_ACTIVE_STANDING_INTENTS.free, 1);
  assert.equal(PLAN_ACTIVE_STANDING_INTENTS.network, 150);
});

test('enterprise retention cap handles leap-day starts and non-finite input (R3-D-17)', () => {
  const leapDay = new Date(Date.UTC(2024, 1, 29));
  const cap = planRetentionCapDays('enterprise', leapDay);
  assert.ok(cap <= 3652, `leap-day 10-year cap should not add a day (got ${cap})`);
  assert.equal(clampRetentionDays('enterprise', Number.NaN), 30);
  assert.equal(clampRetentionDays('enterprise', Number.POSITIVE_INFINITY), 30);
});

test('plan display price math mirrors the server quote for base plans and annual discounts', () => {
  for (const key of ['professional', 'team', 'network'] as const) {
    const plan = BILLING_PLANS[key];
    for (const cycle of ['monthly', 'annual'] as const) {
      const math = planPriceMath(plan.monthlyUsd!, 20, cycle);
      const quote = calculateBillingQuote({
        planKey: key,
        billingCycle: cycle,
        currency: 'USD',
        addonsCatalog: [],
        annualDiscountPercent: 20,
      });
      assert.equal(math.effectiveMonthlyUsd, quote.effectiveMonthlyUsd, `${key} ${cycle} effective monthly`);
      if (cycle === 'annual') {
        assert.equal(math.annualTotalUsd, quote.totalUsd, `${key} annual total matches the quote`);
      } else {
        assert.equal(quote.totalUsd, math.listMonthlyUsd, `${key} monthly total matches the list price`);
        assert.equal(math.annualTotalUsd, math.listMonthlyUsd * 12 - math.annualSavingsUsd);
      }
    }
  }
  const pro = planPriceMath(95, 20, 'annual');
  assert.equal(pro.effectiveMonthlyUsd, 76);
  assert.equal(pro.annualTotalUsd, 912);
  assert.equal(pro.annualSavingsUsd, 228);
  assert.equal(planPriceMath(490, 20, 'annual').effectiveMonthlyUsd, 392);
  assert.equal(planPriceMath(1400, 20, 'annual').effectiveMonthlyUsd, 1120);
  assert.equal(planPriceMath(95, 20, 'monthly').effectiveMonthlyUsd, 95);
  assert.equal(planPriceMath(95, 20, 'annual').annualDiscountPercent, 20);

  assert.equal(cycleEquivalentMonthlyUsd(65, 20, 'annual'), 52);
  assert.equal(cycleEquivalentMonthlyUsd(28, 20, 'annual'), 22.4);
  assert.equal(cycleEquivalentMonthlyUsd(35, 20, 'monthly'), 35);
  assert.equal(cycleEquivalentMonthlyUsd(35, 200, 'annual'), 3.5);
  assert.ok(Math.abs((perSeatMonthlyUsd(392, 15) ?? 0) - 26.1333333333) < 0.0001);
  assert.equal(perSeatMonthlyUsd(76, 0), null);
});

test('every plan exposes best-for guidance and commercial terms remain non-gated Enterprise context', () => {
  for (const key of PUBLIC_PLAN_KEYS) {
    assert.ok(BILLING_PLANS[key].bestFor.length > 10, `${key} bestFor`);
    assert.ok(BILLING_PLANS[key].highlights.length >= 3, `${key} highlights`);
  }
  assert.ok(PLAN_COMMERCIAL_TERMS.enterprise.some((term) => /DPA/i.test(term)));
  assert.ok(PLAN_COMMERCIAL_TERMS.enterprise.some((term) => /contract/i.test(term)));
  for (const key of ['free', 'professional', 'team', 'network'] as const) {
    assert.deepEqual([...PLAN_COMMERCIAL_TERMS[key]], [], `${key} has no gated commercial terms`);
  }
  assert.ok(BILLING_PLANS.enterprise.highlights.some((highlight) => /DPA/i.test(highlight)));
});
