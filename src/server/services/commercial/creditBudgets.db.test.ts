import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { db, pool, withSystemDb } from '../../../db/index.ts';
import {
  applicableCreditBudgets,
  consumeCredits,
  grantCredits,
  InsufficientCreditsError,
  refundUsageCreditsInTransaction,
} from './credits.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

async function cleanup(orgId: string, userIds: string[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE credit_transactions DISABLE TRIGGER trg_credit_transactions_immutable');
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('ALTER TABLE credit_transactions ENABLE TRIGGER trg_credit_transactions_immutable');
    await client.query('DELETE FROM users WHERE id = ANY($1::text[])', [userIds]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

test('user and team credit budgets enforce atomically, release on refund, and ignore unrelated spenders', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_budget_${suffix}`;
  const teamId = `team_test_budget_${suffix}`;
  const memberId = `usr_test_budget_member_${suffix}`;
  const otherId = `usr_test_budget_other_${suffix}`;
  const userAllocationId = `ca_test_user_${suffix}`;
  const teamAllocationId = `ca_test_team_${suffix}`;
  try {
    await pool.query(
      `INSERT INTO users (id, uid, email, display_name) VALUES ($1, $1, $2, 'Budget Member'), ($3, $3, $4, 'Unbudgeted Member')`,
      [memberId, `budget-member-${suffix}@example.test`, otherId, `budget-other-${suffix}@example.test`],
    );
    await pool.query(
      `INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $2, 'free')`,
      [orgId, `Budget test ${suffix}`],
    );
    await pool.query(`INSERT INTO teams (id, organization_id, name) VALUES ($1, $2, 'Revenue')`, [teamId, orgId]);
    await pool.query(
      `INSERT INTO organization_members (id, organization_id, user_id, team_id, role_key, status)
       VALUES ($1, $2, $3, $4, 'member', 'active')`,
      [`mem_test_budget_${suffix}`, orgId, memberId, teamId],
    );
    await pool.query(
      `INSERT INTO credit_allocations (id, organization_id, user_id, amount) VALUES ($1, $2, $3, 5)`,
      [userAllocationId, orgId, memberId],
    );
    await pool.query(
      `INSERT INTO credit_allocations (id, organization_id, team_id, amount) VALUES ($1, $2, $3, 10)`,
      [teamAllocationId, orgId, teamId],
    );

    await withSystemDb(() => grantCredits({
      organizationId: orgId,
      category: 'purchased',
      amount: 100,
      reason: 'Budget test wallet',
      idempotencyKey: `budget-wallet-${suffix}`,
    }));
    const remainingByAllocation = (rows: Array<{ allocationId: string; remaining: number }>) =>
      Object.fromEntries(rows.map((row) => [row.allocationId, row.remaining]));
    const initialBudgets = await withSystemDb(() => applicableCreditBudgets(db, orgId, memberId));
    assert.deepEqual(remainingByAllocation(initialBudgets), {
      [userAllocationId]: 5,
      [teamAllocationId]: 10,
    });

    // A single debit must fit every applicable cap. The member has only 5 in
    // their personal budget even though the team and wallet have more.
    await assert.rejects(
      () => withSystemDb(() => consumeCredits({
        organizationId: orgId,
        amount: 6,
        idempotencyKey: `usage:budget-over-${suffix}`,
        actorUserId: memberId,
      })),
      (err: unknown) => err instanceof InsufficientCreditsError && /Credit budget exceeded/.test(err.message),
    );
    const afterBlocked = await pool.query(`SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1`, [orgId]);
    assert.equal(afterBlocked.rows[0]?.purchased_balance, 100, 'a blocked budget must not debit the wallet');
    const noUsage = await pool.query(`SELECT count(*)::text AS count FROM credit_allocation_usages WHERE organization_id = $1`, [orgId]);
    assert.equal(noUsage.rows[0]?.count, '0');

    const firstInput = {
      organizationId: orgId,
      amount: 4,
      idempotencyKey: `usage:budget-ok-${suffix}`,
      actorUserId: memberId,
    };
    const first = await withSystemDb(() => consumeCredits(firstInput));
    assert.equal(first.consumed, 4);
    const replay = await withSystemDb(() => consumeCredits(firstInput));
    assert.equal(replay.consumed, 4);
    assert.deepEqual(replay.transactions.map((tx) => tx.id), first.transactions.map((tx) => tx.id));
    const usageRows = await pool.query(`SELECT allocation_id, amount::text AS amount FROM credit_allocation_usages WHERE organization_id = $1 ORDER BY allocation_id`, [orgId]);
    assert.deepEqual(usageRows.rows, [
      { allocation_id: teamAllocationId, amount: '4' },
      { allocation_id: userAllocationId, amount: '4' },
    ], 'one debit consumes each applicable budget once and a replay does not charge it again');
    const afterFirst = await withSystemDb(() => applicableCreditBudgets(db, orgId, memberId));
    assert.deepEqual(remainingByAllocation(afterFirst), {
      [userAllocationId]: 1,
      [teamAllocationId]: 6,
    });
    const walletAfterFirst = await pool.query(`SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1`, [orgId]);
    assert.equal(walletAfterFirst.rows[0]?.purchased_balance, 96);

    await assert.rejects(
      () => withSystemDb(() => consumeCredits({
        organizationId: orgId,
        amount: 2,
        idempotencyKey: `usage:budget-second-${suffix}`,
        actorUserId: memberId,
      })),
      (err: unknown) => err instanceof InsufficientCreditsError && /remaining, but 2 are required/.test(err.message),
    );

    // Releasing the usage restores the wallet credit and both budget counters in
    // the same transaction. The same usage key can then be consumed again.
    await withSystemDb(() => db.transaction((tx) => refundUsageCreditsInTransaction(tx, {
      organizationId: orgId,
      usageEventId: `use-budget-${suffix}`,
      usageIdempotencyKey: `budget-ok-${suffix}`,
      reason: 'Budget test release',
    })));
    const afterRefund = await withSystemDb(() => applicableCreditBudgets(db, orgId, memberId));
    assert.deepEqual(remainingByAllocation(afterRefund), {
      [userAllocationId]: 5,
      [teamAllocationId]: 10,
    });
    const walletAfterRefund = await pool.query(`SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1`, [orgId]);
    assert.equal(walletAfterRefund.rows[0]?.purchased_balance, 100);
    await withSystemDb(() => consumeCredits({ ...firstInput, idempotencyKey: `usage:budget-reuse-${suffix}` }));

    // A spender with no active budget is constrained only by the shared wallet.
    const unbudgeted = await withSystemDb(() => consumeCredits({
      organizationId: orgId,
      amount: 20,
      idempotencyKey: `usage:budget-unrelated-${suffix}`,
      actorUserId: otherId,
    }));
    assert.equal(unbudgeted.consumed, 20);
    const counts = await pool.query(`SELECT allocation_id, count(*)::text AS count FROM credit_allocation_usages WHERE organization_id = $1 GROUP BY allocation_id ORDER BY allocation_id`, [orgId]);
    assert.deepEqual(counts.rows, [
      { allocation_id: teamAllocationId, count: '1' },
      { allocation_id: userAllocationId, count: '1' },
    ], 'unbudgeted spenders do not consume a member/team budget');
  } finally {
    await cleanup(orgId, [memberId, otherId]);
  }
});
