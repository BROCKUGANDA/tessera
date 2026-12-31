import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool, withSystemDb } from '../../../db/index.ts';
import { consumeCredits, expireCredits, grantCredits, refundUsageCreditsInTransaction } from './credits.ts';
import { createCreditRecognitionScheduleInTransaction } from './creditRecognition.ts';
import { db } from '../../../db/index.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

async function cleanupOrganization(orgId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE credit_transactions DISABLE TRIGGER trg_credit_transactions_immutable');
    await client.query('ALTER TABLE financial_ledger_entries DISABLE TRIGGER trg_financial_ledger_immutable');
    await client.query('DELETE FROM credit_recognition_schedules WHERE organization_id = $1', [orgId]);
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('ALTER TABLE financial_ledger_entries ENABLE TRIGGER trg_financial_ledger_immutable');
    await client.query('ALTER TABLE credit_transactions ENABLE TRIGGER trg_credit_transactions_immutable');
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

test('credit revenue is recognized on consumption, reversed on usage refund, and recognized again on re-consumption', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_creditrec_${suffix}`;
  const expiresAt = new Date(Date.now() + 30 * 86_400_000);
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, 'Credit recognition test')`, [orgId]);
    const grant = await withSystemDb(() => grantCredits({
      organizationId: orgId,
      category: 'purchased',
      amount: 100,
      reason: 'Purchased test credits',
      expiresAt,
      idempotencyKey: `purchase:test-${suffix}`,
      kind: 'purchase',
      referenceType: 'paystack_transaction',
      referenceId: `TSR-CREDIT-${suffix}`,
    }));
    const schedule = await withSystemDb(() => db.transaction((tx) => createCreditRecognitionScheduleInTransaction(tx, {
      organizationId: orgId,
      creditTransactionId: grant.id,
      totalCredits: 100,
      totalDeferredMinor: 10000,
      currency: 'USD',
    })));
    assert.ok(schedule);
    assert.equal(schedule.totalDeferredMinor, 10000);

    const consumed = await withSystemDb(() => consumeCredits({
      organizationId: orgId,
      amount: 30,
      idempotencyKey: `usage:test-use-1-${suffix}`,
      reason: 'Test consumption',
    }));
    assert.equal(consumed.consumed, 30);
    let state = await pool.query(`SELECT total_credits::text AS credits, total_deferred_minor::text AS deferred, recognized_credits::text AS recognized_credits, recognized_minor::text AS recognized, status FROM credit_recognition_schedules WHERE id = $1`, [schedule.id]);
    assert.deepEqual(state.rows[0], { credits: '100', deferred: '10000', recognized_credits: '30', recognized: '3000', status: 'active' });
    let ledger = await pool.query(
      `SELECT account, coalesce(sum(debit_minor), 0)::text AS debit, coalesce(sum(credit_minor), 0)::text AS credit FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_recognition' GROUP BY account ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(ledger.rows, [
      { account: 'credit_revenue', debit: '0', credit: '3000' },
      { account: 'deferred_revenue', debit: '3000', credit: '0' },
    ]);

    const refunded = await withSystemDb(() => db.transaction((tx) => refundUsageCreditsInTransaction(tx, {
      organizationId: orgId,
      usageEventId: `use_test_${suffix}`,
      usageIdempotencyKey: `test-use-1-${suffix}`,
      reason: 'Released test usage',
    })));
    assert.equal(refunded, 30);
    state = await pool.query(`SELECT total_credits::text AS credits, total_deferred_minor::text AS deferred, recognized_credits::text AS recognized_credits, recognized_minor::text AS recognized, status FROM credit_recognition_schedules WHERE id = $1`, [schedule.id]);
    assert.deepEqual(state.rows[0], { credits: '70', deferred: '7000', recognized_credits: '0', recognized: '0', status: 'active' });
    const refundSchedule = await pool.query(`SELECT total_credits::text AS credits, total_deferred_minor::text AS deferred, recognized_minor::text AS recognized, status FROM credit_recognition_schedules WHERE organization_id = $1 AND id <> $2`, [orgId, schedule.id]);
    assert.deepEqual(refundSchedule.rows, [{ credits: '30', deferred: '3000', recognized: '0', status: 'active' }]);
    ledger = await pool.query(
      `SELECT account, coalesce(sum(debit_minor), 0)::text AS debit, coalesce(sum(credit_minor), 0)::text AS credit FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_recognition' GROUP BY account ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(ledger.rows, [
      { account: 'credit_revenue', debit: '3000', credit: '3000' },
      { account: 'deferred_revenue', debit: '3000', credit: '3000' },
    ]);

    await withSystemDb(() => consumeCredits({ organizationId: orgId, amount: 70, idempotencyKey: `usage:test-use-2-${suffix}`, reason: 'Consume original remainder' }));
    await withSystemDb(() => consumeCredits({ organizationId: orgId, amount: 30, idempotencyKey: `usage:test-use-3-${suffix}`, reason: 'Consume refunded credits' }));
    const allSchedules = await pool.query(`SELECT status, count(*)::text AS count FROM credit_recognition_schedules WHERE organization_id = $1 GROUP BY status`, [orgId]);
    assert.deepEqual(allSchedules.rows, [{ status: 'completed', count: '2' }]);
    ledger = await pool.query(
      `SELECT account, coalesce(sum(debit_minor), 0)::text AS debit, coalesce(sum(credit_minor), 0)::text AS credit FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_recognition' GROUP BY account ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(ledger.rows, [
      { account: 'credit_revenue', debit: '3000', credit: '13000' },
      { account: 'deferred_revenue', debit: '13000', credit: '3000' },
    ]);
  } finally {
    await cleanupOrganization(orgId);
  }
});

test('unconsumed purchased recognition is released at credit expiry', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_creditexp_${suffix}`;
  const grantAt = new Date();
  const expiresAt = new Date(grantAt.getTime() + 30 * 86_400_000);
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, 'Credit expiry recognition test')`, [orgId]);
    const grant = await withSystemDb(() => grantCredits({
      organizationId: orgId,
      category: 'purchased',
      amount: 10,
      reason: 'Purchased expiring credits',
      expiresAt,
      idempotencyKey: `purchase:expiry-${suffix}`,
      kind: 'purchase',
      referenceType: 'paystack_transaction',
      referenceId: `TSR-CREDIT-EXP-${suffix}`,
    }));
    const schedule = await withSystemDb(() => db.transaction((tx) => createCreditRecognitionScheduleInTransaction(tx, {
      organizationId: orgId,
      creditTransactionId: grant.id,
      totalCredits: 10,
      totalDeferredMinor: 1000,
      currency: 'USD',
    })));
    assert.ok(schedule);
    await withSystemDb(() => consumeCredits({ organizationId: orgId, amount: 4, idempotencyKey: `usage:expiry-${suffix}`, reason: 'Consume before expiry' }));
    const expiredCount = await withSystemDb(() => expireCredits(new Date(grantAt.getTime() + 31 * 86_400_000)));
    assert.ok(expiredCount >= 1);
    const state = await pool.query(`SELECT recognized_credits::text AS credits, recognized_minor::text AS recognized, status FROM credit_recognition_schedules WHERE id = $1`, [schedule.id]);
    assert.deepEqual(state.rows[0], { credits: '10', recognized: '1000', status: 'completed' });
    const ledger = await pool.query(
      `SELECT account, coalesce(sum(debit_minor), 0)::text AS debit, coalesce(sum(credit_minor), 0)::text AS credit FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_recognition' GROUP BY account ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(ledger.rows, [
      { account: 'credit_revenue', debit: '0', credit: '1000' },
      { account: 'deferred_revenue', debit: '1000', credit: '0' },
    ]);
  } finally {
    await cleanupOrganization(orgId);
  }
});
