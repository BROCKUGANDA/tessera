import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool, withSystemDb } from '../../../db/index.ts';
import { activateSubscriptionFromTransaction } from '../paystack.ts';
import { processDueRevenueRecognition } from './revenueRecognition.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('verified checkout fee is stored and posted as a separate idempotent expense journal', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_subfee_${suffix}`;
  const txId = `ptx_test_subfee_${suffix}`;
  const reference = `TSR-PAY-SUBFEE-${suffix}`;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Subscription fee test', 'pro')`, [orgId]);
    await pool.query(
      `INSERT INTO paystack_transactions (id, organization_id, reference, plan_key, billing_cycle, currency, amount_minor, amount_usd, status, mode, gateway_response)
       VALUES ($1, $2, $3, 'professional', 'monthly', 'USD', 10000, 100, 'initialized', 'live', 'initialized')`,
      [txId, orgId, reference],
    );

    const first = await withSystemDb(() => activateSubscriptionFromTransaction(txId, { providerFeeMinor: 250, actorLabel: 'Fee test' }));
    assert.equal(first.alreadyProcessed, false);
    assert.equal(Number(first.transaction.providerFeeMinor), 250);
    const row = await pool.query(`SELECT provider_fee_minor::text AS fee, status FROM paystack_transactions WHERE id = $1`, [txId]);
    assert.deepEqual(row.rows[0], { fee: '250', status: 'success' });

    const ledger = await pool.query(
      `SELECT account, reference_type, COALESCE(SUM(debit_minor), 0)::text AS debit, COALESCE(SUM(credit_minor), 0)::text AS credit, count(*)::text AS count
       FROM financial_ledger_entries WHERE organization_id = $1 GROUP BY account, reference_type ORDER BY reference_type, account`,
      [orgId],
    );
    assert.deepEqual(ledger.rows, [
      { account: 'cash', reference_type: 'payment', debit: '10000', credit: '0', count: '1' },
      { account: 'deferred_revenue', reference_type: 'payment', debit: '0', credit: '10000', count: '1' },
      { account: 'cash', reference_type: 'payment_fee', debit: '0', credit: '250', count: '1' },
      { account: 'provider_fees', reference_type: 'payment_fee', debit: '250', credit: '0', count: '1' },
    ]);
    const balance = await pool.query(
      `SELECT COALESCE(SUM(debit_minor), 0)::text AS debit, COALESCE(SUM(credit_minor), 0)::text AS credit FROM financial_ledger_entries WHERE organization_id = $1`,
      [orgId],
    );
    assert.deepEqual(balance.rows[0], { debit: '10250', credit: '10250' });
    const schedule = await pool.query(`SELECT id, total_deferred_minor::text AS total, recognized_minor::text AS recognized, status, period_start, period_end FROM revenue_recognition_schedules WHERE invoice_id = $1`, [first.invoice?.id]);
    assert.equal(schedule.rows[0]?.total, '10000');
    assert.equal(schedule.rows[0]?.recognized, '0');
    assert.equal(schedule.rows[0]?.status, 'active');
    const start = new Date(schedule.rows[0]?.period_start).getTime();
    const end = new Date(schedule.rows[0]?.period_end).getTime();
    const midpoint = new Date(start + Math.floor((end - start) / 2));
    await withSystemDb(() => processDueRevenueRecognition(midpoint));
    const afterMid = await pool.query(`SELECT recognized_minor::text AS recognized, status FROM revenue_recognition_schedules WHERE id = $1`, [schedule.rows[0]?.id]);
    const midRecognized = Number(afterMid.rows[0]?.recognized);
    assert.ok(midRecognized > 4500 && midRecognized < 5500, `halfway recognition should be near half of the deferral, got ${midRecognized}`);
    await withSystemDb(() => processDueRevenueRecognition(midpoint));
    const afterReplay = await pool.query(`SELECT recognized_minor::text AS recognized FROM revenue_recognition_schedules WHERE id = $1`, [schedule.rows[0]?.id]);
    assert.equal(afterReplay.rows[0]?.recognized, String(midRecognized), 're-running recognition at the same time must not recognize twice');
    await withSystemDb(() => processDueRevenueRecognition(new Date(end + 86_400_000)));
    const afterEnd = await pool.query(`SELECT recognized_minor::text AS recognized, status FROM revenue_recognition_schedules WHERE id = $1`, [schedule.rows[0]?.id]);
    assert.equal(afterEnd.rows[0]?.recognized, '10000');
    assert.equal(afterEnd.rows[0]?.status, 'completed');
    const recognizedLedger = await pool.query(
      `SELECT account, COALESCE(SUM(debit_minor), 0)::text AS debit, COALESCE(SUM(credit_minor), 0)::text AS credit
       FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'revenue_recognition' GROUP BY account ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(recognizedLedger.rows, [
      { account: 'deferred_revenue', debit: '10000', credit: '0' },
      { account: 'subscription_revenue', debit: '0', credit: '10000' },
    ]);

    // A duplicate verify/webhook call must not post the fee journal again.
    const second = await withSystemDb(() => activateSubscriptionFromTransaction(txId, { providerFeeMinor: 250, actorLabel: 'Fee test' }));
    assert.equal(second.alreadyProcessed, true);
    const feeRows = await pool.query(`SELECT count(*)::text AS count FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'payment_fee'`, [orgId]);
    assert.equal(feeRows.rows[0]?.count, '2');
    const txCount = await pool.query(`SELECT count(*)::text AS count FROM paystack_transactions WHERE organization_id = $1`, [orgId]);
    assert.equal(txCount.rows[0]?.count, '1');
  } finally {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE financial_ledger_entries DISABLE TRIGGER trg_financial_ledger_immutable');
      await client.query('ALTER TABLE invoices DISABLE TRIGGER trg_invoices_immutable');
      await client.query('ALTER TABLE usage_events DISABLE TRIGGER trg_usage_events_immutable');
      await client.query('DELETE FROM revenue_recognition_schedules WHERE organization_id = $1', [orgId]);
      await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
      await client.query('ALTER TABLE financial_ledger_entries ENABLE TRIGGER trg_financial_ledger_immutable');
      await client.query('ALTER TABLE invoices ENABLE TRIGGER trg_invoices_immutable');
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
