import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool, withSystemDb } from '../../../db/index.ts';
import { getCommercialAnalytics } from './analytics.ts';
import { classifySubscriptionMovement } from './subscriptionMovements.ts';
import { transitionSubscription } from './subscriptionEngine.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('subscription movement classification covers new, expansion, contraction, churn, pause and reactivation', () => {
  const c = (previousStatus: string, previous: number, newStatus: string, next: number) =>
    classifySubscriptionMovement({ previousStatus, previousMrrUsdMinor: previous, newStatus, newMrrUsdMinor: next });
  assert.equal(c('none', 0, 'active', 9500), 'new');
  assert.equal(c('trialing', 0, 'active', 9500), 'new');
  assert.equal(c('cancelled', 0, 'active', 9500), 'reactivation');
  assert.equal(c('paused', 0, 'active', 9500), 'reactivation');
  assert.equal(c('active', 9500, 'active', 19000), 'expansion');
  assert.equal(c('active', 19000, 'active', 9500), 'contraction');
  assert.equal(c('active', 9500, 'cancelled', 0), 'churn');
  assert.equal(c('active', 9500, 'paused', 0), 'paused');
  assert.equal(c('past_due', 9500, 'active', 9500), null);
  assert.equal(c('active', 9500, 'past_due', 9500), null);
});

test('subscription state transitions record MRR movements and analytics reports the monthly waterfall', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_submov_${suffix}`;
  const subId = `sub_test_submov_${suffix}`;
  const now = new Date();
  const baseline = await getCommercialAnalytics(now);
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Movement test', 'pro')`, [orgId]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 100, 'USD', 5, 1)`,
      [subId, orgId],
    );
    await withSystemDb(() => transitionSubscription({ subscriptionId: subId, to: 'paused', reason: 'Movement test pause' }));
    await withSystemDb(() => transitionSubscription({ subscriptionId: subId, to: 'active', reason: 'Movement test resume' }));
    await withSystemDb(() => transitionSubscription({ subscriptionId: subId, to: 'cancelled', reason: 'Movement test cancel' }));

    const rows = await pool.query(
      `SELECT movement_type, previous_mrr_usd_minor AS previous, new_mrr_usd_minor AS next, previous_status, new_status
       FROM subscription_movements WHERE organization_id = $1 ORDER BY movement_type`,
      [orgId],
    );
    assert.deepEqual(rows.rows, [
      { movement_type: 'churn', previous: 10000, next: 0, previous_status: 'active', new_status: 'cancelled' },
      { movement_type: 'paused', previous: 10000, next: 0, previous_status: 'active', new_status: 'paused' },
      { movement_type: 'reactivation', previous: 0, next: 10000, previous_status: 'paused', new_status: 'active' },
    ]);
    const afterNow = new Date();
    const after = await getCommercialAnalytics(afterNow);
    const delta = {
      paused: after.mrrMovements.pausedMrrUsdMinor - baseline.mrrMovements.pausedMrrUsdMinor,
      reactivation: after.mrrMovements.reactivationMrrUsdMinor - baseline.mrrMovements.reactivationMrrUsdMinor,
      churn: after.mrrMovements.churnedMrrUsdMinor - baseline.mrrMovements.churnedMrrUsdMinor,
      net: after.mrrMovements.netMrrMovementUsdMinor - baseline.mrrMovements.netMrrMovementUsdMinor,
      count: after.mrrMovements.movementCount - baseline.mrrMovements.movementCount,
    };
    assert.deepEqual(delta, { paused: 10000, reactivation: 10000, churn: 10000, net: -10000, count: 3 });
    assert.equal(after.mrrMovements.historyCoversPeriodStart, Boolean(after.mrrMovements.historyStart && new Date(after.mrrMovements.historyStart) <= new Date(Date.UTC(afterNow.getUTCFullYear(), afterNow.getUTCMonth(), 1))));
  } finally {
    await pool.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
  }
});
