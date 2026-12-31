import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool, withSystemDb } from '../../../db/index.ts';
import { processDunningAttempts, scheduleDunning } from './dunning.ts';
import { transitionSubscription } from './subscriptionEngine.ts';
import { runLifecycleJobs } from '../lifecycle.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

async function insertOrgWithAdmin(suffix: string, label: string): Promise<{ orgId: string; userId: string }> {
  const orgId = `org_test_dunning_${label}_${suffix}`;
  const userId = `usr_test_dunning_${label}_${suffix}`;
  await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $2, 'pro')`, [orgId, `Dunning E2E ${label}`]);
  await pool.query(`INSERT INTO users (id, uid, email, display_name) VALUES ($1, $1, $2, 'Dunning Admin')`, [userId, `dunning-${label}-${suffix}@example.test`]);
  await pool.query(
    `INSERT INTO organization_members (id, organization_id, user_id, role_key, status) VALUES ($1, $2, $3, 'org_admin', 'active')`,
    [`mem_test_dunning_${label}_${suffix}`, orgId, userId],
  );
  return { orgId, userId };
}

async function cleanup(orgId: string, userId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('DELETE FROM users WHERE id = $1', [userId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function attemptStates(orgId: string): Promise<Array<{ attemptNo: number; status: string }>> {
  const { rows } = await pool.query(
    `SELECT attempt_no, status FROM dunning_attempts WHERE organization_id = $1 ORDER BY attempt_no`,
    [orgId],
  );
  return rows;
}

async function billingNotificationCount(orgId: string): Promise<number> {
  const { rows } = await pool.query(`SELECT count(*)::text AS count FROM notifications WHERE organization_id = $1 AND kind = 'billing'`, [orgId]);
  return Number(rows[0]?.count ?? 0);
}

test('renewal failure schedules dunning, reminders fire while past_due, and recovery resolves the rest silently', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const { orgId, userId } = await insertOrgWithAdmin(suffix, 'recover');
  const subId = `sub_test_dunning_recover_${suffix}`;
  const now = new Date();
  const day = 86_400_000;
  try {
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used, renews_at, is_demo)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 100, 'USD', 5, 1, $3, false)`,
      [subId, orgId, new Date(now.getTime() - day)],
    );

    // Period ended without a recorded renewal: the lifecycle worker moves the
    // subscription to past_due AND schedules the dunning cadence.
    await withSystemDb(() => runLifecycleJobs(now, false));
    const afterFailure = await pool.query(`SELECT status FROM subscriptions WHERE id = $1`, [subId]);
    assert.equal(afterFailure.rows[0]?.status, 'past_due');
    const scheduled = await attemptStates(orgId);
    assert.ok(scheduled.length >= 3, `dunning cadence scheduled, got ${scheduled.length} attempts`);
    assert.ok(scheduled.every((a) => a.status === 'scheduled'));

    // First retry instant (+1d): provider cannot retry → awaiting_customer + one reminder.
    const t1 = new Date(now.getTime() + day + 3_600_000);
    await withSystemDb((sys) => processDunningAttempts(t1, sys));
    const afterFirst = await attemptStates(orgId);
    assert.equal(afterFirst[0]?.status, 'awaiting_customer');
    assert.equal(await billingNotificationCount(orgId), 1, 'exactly one recovery reminder to admins');

    // Recovery: renewal payment lands, subscription reactivates, and the
    // remaining scheduled attempts resolve immediately in the same transition.
    await withSystemDb(() => transitionSubscription({
      subscriptionId: subId,
      to: 'active',
      reason: 'Renewal payment recovered (E2E)',
      actorLabel: 'E2E test',
    }));
    const afterRecovery = await attemptStates(orgId);
    assert.equal(afterRecovery[0]?.status, 'awaiting_customer', 'already-executed attempt is history');
    assert.ok(afterRecovery.slice(1).every((a) => a.status === 'resolved'), `pending attempts resolve on recovery: ${JSON.stringify(afterRecovery)}`);

    // Later retry instants must not nag a recovered customer.
    await withSystemDb((sys) => processDunningAttempts(new Date(now.getTime() + 4 * day), sys));
    assert.equal(await billingNotificationCount(orgId), 1, 'no reminders after recovery');

    const movements = await pool.query(`SELECT movement_type FROM subscription_movements WHERE subscription_id = $1 ORDER BY occurred_at`, [subId]);
    assert.equal(movements.rows.length, 0, 'active→past_due→active is MRR-neutral (past_due counts in MRR), so no movement rows are recorded');
  } finally {
    await cleanup(orgId, userId);
  }
});

test('past_due beyond the grace window expires to unpaid and pending attempts resolve without reminders', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const { orgId, userId } = await insertOrgWithAdmin(suffix, 'expire');
  const subId = `sub_test_dunning_expire_${suffix}`;
  const now = new Date();
  const day = 86_400_000;
  try {
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used, renews_at, is_demo)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'past_due', 100, 'USD', 5, 1, $3, false)`,
      [subId, orgId, new Date(now.getTime() - 8 * day)],
    );
    await withSystemDb(() => scheduleDunning({ organizationId: orgId, subscriptionId: subId, invoiceId: null, now: new Date(now.getTime() - 8 * day) }));

    await withSystemDb(() => runLifecycleJobs(now, false));
    const afterGrace = await pool.query(`SELECT status FROM subscriptions WHERE id = $1`, [subId]);
    assert.equal(afterGrace.rows[0]?.status, 'unpaid', 'past_due beyond dunning grace expires to unpaid');

    await withSystemDb((sys) => processDunningAttempts(now, sys));
    const attempts = await attemptStates(orgId);
    assert.ok(attempts.length >= 1);
    assert.ok(attempts.every((a) => a.status === 'resolved'), `attempts resolve once expired, no customer-action reminders: ${JSON.stringify(attempts)}`);
    assert.equal(await billingNotificationCount(orgId), 0);
  } finally {
    await cleanup(orgId, userId);
  }
});
