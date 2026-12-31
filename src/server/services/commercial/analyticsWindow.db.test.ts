import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../../../db/index.ts';
import { getCommercialAnalytics } from './analytics.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('revenue intelligence excludes demo usage and aligns feature adoption and cost to the same 30-day window', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const realOrg = `org_test_analytics_real_${suffix}`;
  const demoOrg = `org_test_analytics_demo_${suffix}`;
  const now = new Date('2026-12-31T12:00:00.000Z');
  const recent = new Date('2026-12-30T12:00:00.000Z');
  const old = new Date('2026-10-01T12:00:00.000Z');
  const featureKey = `test_feature_${suffix}`;
  const discoveryKey = `test_discovery_${suffix}`;
  const baseline = await getCommercialAnalytics(now);
  try {
    await pool.query(
      `INSERT INTO organizations (id, slug, name, plan_tier, is_demo) VALUES
       ($1, $1, 'Analytics real', 'pro', false),
       ($2, $2, 'Analytics demo', 'pro', true)`,
      [realOrg, demoOrg],
    );
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used, is_demo) VALUES
       ($1, $2, 'pro', 'Pro', 'monthly', 'active', 100, 'USD', 5, 1, false),
       ($3, $4, 'pro', 'Pro', 'monthly', 'active', 999, 'USD', 5, 1, true)`,
      [`sub_test_an_real_${suffix}`, realOrg, `sub_test_an_demo_${suffix}`, demoOrg],
    );
    await pool.query(
      `INSERT INTO usage_events (id, organization_id, feature_key, quantity, unit, status, idempotency_key, billable, occurred_at, committed_at) VALUES
       ($1, $2, $10, 2, 'tasks', 'committed', $3, true, $4, $4),
       ($5, $2, $11, 1, 'runs', 'committed', $6, true, $4, $4),
       ($7, $8, $10, 5, 'tasks', 'committed', $9, true, $4, $4)`,
      [`use_test_an_1_${suffix}`, realOrg, `use_an_1_${suffix}`, recent, `use_test_an_2_${suffix}`, `use_an_2_${suffix}`, `use_test_an_3_${suffix}`, demoOrg, `use_an_3_${suffix}`, featureKey, discoveryKey],
    );
    await pool.query(
      `INSERT INTO ai_cost_events (id, organization_id, feature, model, cost_usd, is_demo, created_at) VALUES
       ($1, $2, $8, 'test-model', 2.5, false, $3),
       ($4, $2, $8, 'test-model', 10, false, $5),
       ($6, $7, $8, 'test-model', 100, true, $3)`,
      [`aice_test_an_1_${suffix}`, realOrg, recent, `aice_test_an_2_${suffix}`, old, `aice_test_an_3_${suffix}`, demoOrg, featureKey],
    );
    const analytics = await getCommercialAnalytics(now);
    assert.equal(analytics.activeCustomerOrganizations, baseline.activeCustomerOrganizations + 1);
    assert.equal(analytics.mrrUsd, baseline.mrrUsd + 100);
    assert.equal(analytics.arpaUsd, analytics.mrrUsd / analytics.activeCustomerOrganizations);
    assert.equal(analytics.arpaUsdMinor, Math.round((analytics.mrrUsd / analytics.activeCustomerOrganizations) * 100));
    assert.equal(analytics.totalAiCostUsd, baseline.totalAiCostUsd + 12.5);
    assert.equal(analytics.aiCostUsdLast30Days, baseline.aiCostUsdLast30Days + 2.5);
    const aiRow = analytics.featureProfitability.find((row) => row.featureKey === featureKey);
    assert.ok(aiRow);
    assert.equal(aiRow.usageCount, 2, 'demo-workspace usage must be excluded');
    assert.equal(aiRow.uniqueOrganizations, 1);
    assert.equal(aiRow.adoptionRatePercent, Number(((1 / analytics.activeCustomerOrganizations) * 100).toFixed(1)));
    assert.equal(aiRow.directCostUsd, 2.5, 'only 30-day real cost belongs in the feature row');
    assert.equal(aiRow.directCostPerUseUsd, 1.25);
    assert.equal(aiRow.directCostPerOrganizationUsd, 2.5);
    const discovery = analytics.featureProfitability.find((row) => row.featureKey === discoveryKey);
    assert.equal(discovery?.directCostUsd, 0);
    assert.equal(discovery?.directCostPerUseUsd, 0);
    assert.equal(analytics.featureProfitabilityWindowDays, 30);
  } finally {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE usage_events DISABLE TRIGGER trg_usage_events_immutable');
      await client.query('DELETE FROM organizations WHERE id = ANY($1::text[])', [[realOrg, demoOrg]]);
      await client.query('ALTER TABLE usage_events ENABLE TRIGGER trg_usage_events_immutable');
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
});
