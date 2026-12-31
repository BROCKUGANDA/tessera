import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../../../db/index.ts';
import { getCommercialAnalytics } from './analytics.ts';
import { captureCohortSnapshot } from './cohortSnapshots.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('cohort capture is first-capture-wins per month and retention needs closed periods', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_cohort_${suffix}`;
  const subId = `sub_test_cohort_${suffix}`;
  // First-capture-wins is global per period, so the test uses dedicated
  // far-future fixture periods and clears them at setup; this keeps every
  // run (including immediate reruns) deterministic.
  const period1 = '2099-01';
  const period2 = '2099-02';
  const period3 = '2099-03';
  try {
    await pool.query(`DELETE FROM customer_cohort_snapshots WHERE period_start IN ('2099-01-01', '2099-02-01')`);
    await pool.query(
      `INSERT INTO organizations (id, slug, name, plan_tier, is_demo) VALUES ($1, $1, 'Cohort test', 'pro', false)`,
      [orgId],
    );
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used, is_demo)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 100, 'USD', 5, 1, false)`,
      [subId, orgId],
    );

    const january = await captureCohortSnapshot(new Date(`${period1}-05T00:00:00.000Z`));
    assert.equal(january.periodStart, `${period1}-01T00:00:00.000Z`);
    assert.ok(january.captured >= 1);
    let rows = await pool.query(`SELECT mrr_usd_minor::text AS mrr FROM customer_cohort_snapshots WHERE organization_id = $1 AND period_start = $2`, [orgId, `${period1}-01`]);
    assert.deepEqual(rows.rows, [{ mrr: '10000' }]);

    // Re-capturing the same month after a price change must not rewrite history.
    await pool.query(`UPDATE subscriptions SET monthly_price_usd = 999 WHERE id = $1`, [subId]);
    const recapture = await captureCohortSnapshot(new Date(`${period1}-20T00:00:00.000Z`));
    assert.equal(recapture.alreadyCaptured, true);
    assert.equal(recapture.captured, 0);
    rows = await pool.query(`SELECT mrr_usd_minor::text AS mrr FROM customer_cohort_snapshots WHERE organization_id = $1 AND period_start = $2`, [orgId, `${period1}-01`]);
    assert.deepEqual(rows.rows, [{ mrr: '10000' }], 'first capture of the month wins');

    await pool.query(`UPDATE subscriptions SET monthly_price_usd = 150 WHERE id = $1`, [subId]);
    await captureCohortSnapshot(new Date(`${period2}-05T00:00:00.000Z`));
    rows = await pool.query(`SELECT mrr_usd_minor::text AS mrr FROM customer_cohort_snapshots WHERE organization_id = $1 AND period_start = $2`, [orgId, `${period2}-01`]);
    assert.deepEqual(rows.rows, [{ mrr: '15000' }]);

    // In mid-second-month that month is still open, so no retention percentages yet.
    const openAnalytics = await getCommercialAnalytics(new Date(`${period2}-15T00:00:00.000Z`));
    assert.equal(openAnalytics.cohortRetention.available, false);
    assert.equal(openAnalytics.nrrPercent, null);
    assert.equal(openAnalytics.grrPercent, null);

    // Once the third month starts, period1->period2 is a consecutive closed pair.
    const closedAnalytics = await getCommercialAnalytics(new Date(`${period3}-01T00:00:00.000Z`));
    assert.equal(closedAnalytics.cohortRetention.available, true);
    assert.equal(closedAnalytics.cohortRetention.baselinePeriodStart, `${period1}-01T00:00:00.000Z`);
    assert.equal(closedAnalytics.cohortRetention.latestPeriodStart, `${period2}-01T00:00:00.000Z`);
    assert.ok(closedAnalytics.cohortRetention.cohortOrganizationCount >= 1);
    assert.equal(closedAnalytics.nrrPercent, closedAnalytics.cohortRetention.nrrPercent);
    assert.equal(closedAnalytics.grrPercent, closedAnalytics.cohortRetention.grrPercent);
    assert.ok((closedAnalytics.nrrPercent as number) >= (closedAnalytics.grrPercent as number), 'NRR is never below GRR for the same cohort');
  } finally {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
});

test('LTV stays null without a configured margin and computes from 90 days of churn history when configured', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgIds = ['a', 'b', 'c', 'd'].map((letter) => `org_test_ltv_${letter}_${suffix}`);
  const previousMargin = process.env['ANALYTICS_GROSS_MARGIN_PERCENT'];
  const now = new Date('2098-05-01T00:00:00.000Z');
  try {
    for (const [index, orgId] of orgIds.entries()) {
      await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier, is_demo) VALUES ($1, $1, $2, 'pro', false)`, [orgId, `LTV fixture ${index}`]);
    }
    // One active subscription so ARPA is positive regardless of other DB state.
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used, is_demo)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 100, 'USD', 5, 1, false)`,
      [`sub_test_ltv_${suffix}`, orgIds[0]],
    );
    // Jan: A-D paying. Feb-Apr: D has churned. => 1 churn over 4+3+3 intervals.
    const snapshotRows: Array<[string, string]> = [];
    for (const orgId of orgIds) snapshotRows.push([orgId, '2098-01-01']);
    for (const orgId of orgIds.slice(0, 3)) {
      snapshotRows.push([orgId, '2098-02-01'], [orgId, '2098-03-01'], [orgId, '2098-04-01']);
    }
    for (const [orgId, periodStart] of snapshotRows) {
      await pool.query(
        `INSERT INTO customer_cohort_snapshots (id, organization_id, period_start, mrr_usd_minor, active_subscription_count, currency)
         VALUES ($1, $2, $3, 10000, 1, 'USD') ON CONFLICT (organization_id, period_start) DO NOTHING`,
        [`cohort_ltv_${orgId}_${periodStart}`, orgId, periodStart],
      );
    }

    delete process.env['ANALYTICS_GROSS_MARGIN_PERCENT'];
    const unconfigured = await getCommercialAnalytics(now);
    assert.equal(unconfigured.ltvMinor, null, 'no margin configured -> no LTV estimate');
    assert.equal(unconfigured.ltvBasis.grossMarginPercent, null);
    assert.equal(unconfigured.ltvBasis.cohortSpanDays, 90);
    assert.match(unconfigured.ltvNote, /gross margin/i);

    process.env['ANALYTICS_GROSS_MARGIN_PERCENT'] = '80';
    const configured = await getCommercialAnalytics(now);
    assert.equal(configured.ltvBasis.grossMarginPercent, 80);
    assert.equal(configured.ltvBasis.monthlyChurnPercent, 10);
    assert.equal(configured.ltvBasis.averageLifetimeMonths, 10);
    assert.equal(configured.ltvBasis.cohortSpanDays, 90);
    assert.deepEqual(configured.ltvBasis.closedRunPeriods, ['2098-01', '2098-02', '2098-03', '2098-04']);
    assert.ok(configured.arpaUsdMinor !== null && configured.arpaUsdMinor > 0);
    assert.equal(configured.ltvMinor, Math.round((configured.arpaUsdMinor as number) * 0.8 * 10), 'LTV = ARPA x margin x lifetime');
  } finally {
    if (previousMargin === undefined) delete process.env['ANALYTICS_GROSS_MARGIN_PERCENT'];
    else process.env['ANALYTICS_GROSS_MARGIN_PERCENT'] = previousMargin;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM organizations WHERE id = ANY($1::text[])', [orgIds]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
});
