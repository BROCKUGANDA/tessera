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
  usageBarPercent,
  usageLimitForPlan,
  usageOverLimit,
} from './entitlements.ts';
import { BILLING_PLANS, PUBLIC_PLAN_KEYS } from './billingAndTools.ts';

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
