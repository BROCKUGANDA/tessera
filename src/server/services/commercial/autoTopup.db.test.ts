import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool, withSystemDb } from '../../../db/index.ts';
import type { PaymentProvider } from './paymentProvider.ts';
import { executeAutoTopupForOrganization, resolveAutoTopupAttempt, saveAutoTopupMandate } from './autoTopup.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('auto top-up requires explicit consent, charges once at threshold, and posts credits and ledger atomically', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_topup_${suffix}`;
  const userId = `usr_test_topup_${suffix}`;
  const packageId = `pkg_test_topup_${suffix}`;
  const methodId = `pm_test_topup_${suffix}`;
  let calls = 0;
  let mode: 'success' | 'unknown' = 'success';
  const provider = {
    async chargeStoredMethod() {
      calls += 1;
      return mode === 'success' ? { status: 'succeeded' as const, feeMinor: 75 } : { status: 'unknown' as const, message: 'Provider timed out after sending the charge' };
    },
  } as unknown as PaymentProvider;
  try {
    await pool.query(`INSERT INTO users (id, uid, email, display_name) VALUES ($1, $1, $2, 'Top-up Admin')`, [userId, `topup-${suffix}@example.test`]);
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Auto top-up test', 'pro')`, [orgId]);
    await pool.query(
      `INSERT INTO credit_packages (id, name, credits, price_minor, currency, active, expires_in_days, sort_order) VALUES ($1, 'Starter top-up', 50, 5000, 'USD', true, NULL, 1)`,
      [packageId],
    );
    await pool.query(
      `INSERT INTO payment_methods (id, organization_id, provider, provider_method_ref, brand, last4, is_default, status)
       VALUES ($1, $2, 'paystack', $3, 'Visa', '4081', true, 'active')`,
      [methodId, orgId, `paystack:${orgId}:AUTH_test_${suffix}`],
    );
    const base = {
      organizationId: orgId,
      actorUserId: userId,
      enabled: true,
      packageId,
      paymentMethodId: methodId,
      thresholdCredits: 20,
      monthlyMaxCharges: 1,
      monthlyMaxSpendMinor: 5000,
      contactEmail: `billing-${suffix}@example.test`,
    };
    await assert.rejects(
      () => withSystemDb(() => saveAutoTopupMandate({ ...base, consent: false })),
      /Explicit consent is required/,
    );
    await withSystemDb(() => saveAutoTopupMandate({ ...base, consent: true }));

    const outcome = await executeAutoTopupForOrganization(orgId, { provider, now: new Date('2026-12-31T10:00:00.000Z') });
    assert.equal(outcome.status, 'succeeded');
    assert.equal(calls, 1);
    const wallet = await pool.query(`SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1`, [orgId]);
    assert.equal(wallet.rows[0]?.purchased_balance, 50);
    const attempt = await pool.query(`SELECT status, credits, amount_minor::text AS amount, provider_fee_minor::text AS fee, reference FROM credit_auto_topup_attempts WHERE organization_id = $1`, [orgId]);
    assert.equal(attempt.rows[0]?.status, 'succeeded');
    assert.equal(attempt.rows[0]?.credits, 50);
    assert.equal(attempt.rows[0]?.amount, '5000');
    assert.equal(attempt.rows[0]?.fee, '75');
    const credits = await pool.query(`SELECT count(*)::text AS count FROM credit_transactions WHERE organization_id = $1 AND idempotency_key = $2`, [orgId, `auto-topup:${attempt.rows[0]?.reference}`]);
    assert.equal(credits.rows[0]?.count, '1');
    const creditSchedule = await pool.query(
      `SELECT crs.total_credits::text AS credits, crs.total_deferred_minor::text AS deferred, crs.recognized_minor::text AS recognized
       FROM credit_recognition_schedules crs
       JOIN credit_transactions ct ON ct.id = crs.credit_transaction_id
       WHERE ct.organization_id = $1 AND ct.idempotency_key = $2`,
      [orgId, `auto-topup:${attempt.rows[0]?.reference}`],
    );
    assert.deepEqual(creditSchedule.rows, [{ credits: '50', deferred: '5000', recognized: '0' }]);
    const ledger = await pool.query(
      `SELECT account, debit_minor::text AS debit, credit_minor::text AS credit FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'payment' ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(ledger.rows, [
      { account: 'cash', debit: '5000', credit: '0' },
      { account: 'deferred_revenue', debit: '0', credit: '5000' },
    ]);
    const feeLedger = await pool.query(
      `SELECT account, debit_minor::text AS debit, credit_minor::text AS credit FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'payment_fee' ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(feeLedger.rows, [
      { account: 'cash', debit: '0', credit: '75' },
      { account: 'provider_fees', debit: '75', credit: '0' },
    ]);

    // The single allowed monthly attempt is spent, and the new balance is above
    // the threshold, so a second sweep must not charge again.
    const again = await executeAutoTopupForOrganization(orgId, { provider, now: new Date('2026-12-31T10:05:00.000Z') });
    assert.equal(again.status, 'skipped');
    assert.ok(['monthly_attempt_limit', 'threshold_not_reached'].includes(again.reason || ''));
    assert.equal(calls, 1);

    // An ambiguous outcome must grant no credits and block any further
    // automatic charge even when limits/threshold would otherwise allow one.
    await pool.query(
      `UPDATE credit_auto_topup_mandates SET threshold_credits = 100, monthly_max_charges = 2, monthly_max_spend_minor = 10000 WHERE organization_id = $1`,
      [orgId],
    );
    mode = 'unknown';
    const unknown = await executeAutoTopupForOrganization(orgId, { provider, now: new Date('2026-12-31T10:06:00.000Z') });
    assert.equal(unknown.status, 'unknown');
    assert.equal(calls, 2);
    const walletAfterUnknown = await pool.query(`SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1`, [orgId]);
    assert.equal(walletAfterUnknown.rows[0]?.purchased_balance, 50, 'an unknown charge must not grant credits automatically');
    const blocked = await executeAutoTopupForOrganization(orgId, { provider, now: new Date('2026-12-31T10:07:00.000Z') });
    assert.equal(blocked.status, 'skipped');
    assert.equal(blocked.reason, 'unresolved_attempt_exists');
    assert.equal(calls, 2, 'an unresolved attempt must block a second automatic charge');
    const unknownAttempt = await pool.query(`SELECT id FROM credit_auto_topup_attempts WHERE organization_id = $1 AND status = 'unknown'`, [orgId]);
    const resolved = await withSystemDb(() => resolveAutoTopupAttempt({
      attemptId: unknownAttempt.rows[0]?.id,
      action: 'confirm_succeeded',
      evidenceRef: `provider-ref-${suffix}`,
      note: 'Verified successful charge in provider dashboard',
      actorUserId: null,
      actorLabel: 'Finance test',
      providerFeeMinor: 50,
    }));
    assert.equal(resolved.status, 'succeeded');
    assert.equal(resolved.evidenceRef, `provider-ref-${suffix}`);
    const walletAfterResolution = await pool.query(`SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1`, [orgId]);
    assert.equal(walletAfterResolution.rows[0]?.purchased_balance, 100, 'confirmed unknown charge grants exactly its snapshotted credits');
    const grants = await pool.query(`SELECT count(*)::text AS count FROM credit_transactions WHERE organization_id = $1 AND kind = 'purchase'`, [orgId]);
    assert.equal(grants.rows[0]?.count, '2');
    assert.equal(calls, 2, 'resolution must not call the provider again');
    const resolvedFee = await pool.query(`SELECT provider_fee_minor::text AS fee FROM credit_auto_topup_attempts WHERE id = $1`, [unknownAttempt.rows[0]?.id]);
    assert.equal(resolvedFee.rows[0]?.fee, '50');
    const feeRows = await pool.query(`SELECT count(*)::text AS count, SUM(debit_minor)::text AS debit FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'payment_fee'`, [orgId]);
    assert.deepEqual(feeRows.rows[0], { count: '4', debit: '125' });

    // Disabling revokes consent for future attempts without deleting history.
    const disabled = await withSystemDb(() => saveAutoTopupMandate({ organizationId: orgId, actorUserId: userId, enabled: false, consent: false }));
    assert.equal(disabled.enabled, false);
    const afterDisable = await executeAutoTopupForOrganization(orgId, { provider, now: new Date('2026-12-31T10:10:00.000Z') });
    assert.equal(afterDisable.reason, 'disabled');
    assert.equal(calls, 2);
  } finally {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE credit_transactions DISABLE TRIGGER trg_credit_transactions_immutable');
      await client.query('ALTER TABLE financial_ledger_entries DISABLE TRIGGER trg_financial_ledger_immutable');
      await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
      await client.query('ALTER TABLE credit_transactions ENABLE TRIGGER trg_credit_transactions_immutable');
      await client.query('ALTER TABLE financial_ledger_entries ENABLE TRIGGER trg_financial_ledger_immutable');
      await client.query('DELETE FROM credit_packages WHERE id = $1', [packageId]);
      await client.query('DELETE FROM users WHERE id = $1', [userId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
});
