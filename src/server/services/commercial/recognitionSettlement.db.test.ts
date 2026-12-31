import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool, withSystemDb } from '../../../db/index.ts';
import { getCommercialAnalytics } from './analytics.ts';
import { createInvoice, issueCreditNote, issueInvoice, recordPayment } from './invoicing.ts';
import { processDueRevenueRecognition } from './revenueRecognition.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

async function cleanupOrganization(orgId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE financial_ledger_entries DISABLE TRIGGER trg_financial_ledger_immutable');
    await client.query('ALTER TABLE credit_notes DISABLE TRIGGER trg_credit_notes_immutable');
    await client.query('ALTER TABLE invoices DISABLE TRIGGER trg_invoices_immutable');
    await client.query('DELETE FROM revenue_recognition_schedules WHERE organization_id = $1', [orgId]);
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('ALTER TABLE invoices ENABLE TRIGGER trg_invoices_immutable');
    await client.query('ALTER TABLE credit_notes ENABLE TRIGGER trg_credit_notes_immutable');
    await client.query('ALTER TABLE financial_ledger_entries ENABLE TRIGGER trg_financial_ledger_immutable');
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

test('credit notes settle tax, unearned deferred revenue, then earned revenue against the schedule', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_recsettle_${suffix}`;
  const subId = `sub_test_recsettle_${suffix}`;
  const invoiceId = `inv_test_recsettle_${suffix}`;
  const now = new Date();
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Recognition settlement test', 'pro')`, [orgId]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 100, 'USD', 5, 1)`,
      [subId, orgId],
    );
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, paystack_reference, is_demo)
       VALUES ($1, $2, $3, 115, 'USD', 11500, 'Pro', 'monthly', 'paid', 'test', 10000, 1500, 11500, 0, $4, false)`,
      [invoiceId, orgId, `INV-TEST-RECSETTLE-${suffix}`, `TSR-PAY-RECSETTLE-${suffix}`],
    );
    await pool.query(
      `INSERT INTO revenue_recognition_schedules
         (id, organization_id, invoice_id, subscription_id, currency, total_deferred_minor, recognized_minor, period_start, period_end, status)
       VALUES ($1, $2, $3, $4, 'USD', 10000, 5000, $5, $6, 'active')`,
      [`revsched_test_${suffix}`, orgId, invoiceId, subId, new Date(now.getTime() - 15 * 86_400_000), new Date(now.getTime() + 15 * 86_400_000)],
    );
    const scheduleState = async () => {
      const { rows } = await pool.query(
        `SELECT total_deferred_minor::text AS total, recognized_minor::text AS recognized, status FROM revenue_recognition_schedules WHERE invoice_id = $1`,
        [invoiceId],
      );
      return rows[0] as { total: string; recognized: string; status: string };
    };

    const first = await withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 2300, reason: 'Partial refund', sourceRef: 'refund:test-1' }));
    assert.equal(Number(first.taxReversedMinor), 300);
    assert.equal(Number(first.deferredReversedMinor), 2000);
    assert.equal(Number(first.revenueReversedMinor), 0);
    assert.deepEqual(await scheduleState(), { total: '8000', recognized: '5000', status: 'active' });
    const replay = await withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 2300, reason: 'Partial refund', sourceRef: 'refund:test-1' }));
    assert.equal(replay.id, first.id);
    assert.deepEqual(await scheduleState(), { total: '8000', recognized: '5000', status: 'active' }, 'replay must not settle the schedule twice');

    const second = await withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 6900, reason: 'Larger refund', sourceRef: 'refund:test-2' }));
    assert.equal(Number(second.taxReversedMinor), 900);
    assert.equal(Number(second.deferredReversedMinor), 3000);
    assert.equal(Number(second.revenueReversedMinor), 3000);
    assert.deepEqual(await scheduleState(), { total: '2000', recognized: '2000', status: 'completed' });

    const third = await withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 2300, reason: 'Final refund', sourceRef: 'refund:test-3' }));
    assert.equal(Number(third.taxReversedMinor), 300);
    assert.equal(Number(third.deferredReversedMinor), 0);
    assert.equal(Number(third.revenueReversedMinor), 2000);
    assert.deepEqual(await scheduleState(), { total: '0', recognized: '0', status: 'completed' });

    const ledger = await pool.query(
      `SELECT account, coalesce(sum(debit_minor), 0)::text AS debit, coalesce(sum(credit_minor), 0)::text AS credit, count(*)::text AS count
       FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_note' GROUP BY account ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(ledger.rows.map((row) => [row.account, row.debit, row.credit, row.count]), [
      ['cash', '0', '11500', '3'],
      ['deferred_revenue', '5000', '0', '2'],
      ['subscription_revenue', '5000', '0', '2'],
      ['tax_payable', '1500', '0', '3'],
    ]);
  } finally {
    await cleanupOrganization(orgId);
  }
});

test('deferred revenue roll-forward proves opening, additions, recognition, refund clearing, other adjustments, and closing', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_rollforward_${suffix}`;
  const subId = `sub_test_rollforward_${suffix}`;
  const invoiceId = `inv_test_rollforward_${suffix}`;
  const now = new Date();
  const analyticsNow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15, 12, 0, 0));
  const periodStart = new Date(Date.UTC(analyticsNow.getUTCFullYear(), analyticsNow.getUTCMonth(), 1));
  const openingAt = new Date(periodStart.getTime() - 86_400_000);
  const currentAt = new Date(periodStart.getTime() + 86_400_000);
  const baseline = await getCommercialAnalytics(analyticsNow);
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Roll-forward test', 'pro')`, [orgId]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 100, 'USD', 5, 1)`,
      [subId, orgId],
    );
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, is_demo)
       VALUES ($1, $2, $3, 100, 'USD', 10000, 'Pro', 'monthly', 'paid', 'test', 10000, 0, 10000, 0, false)`,
      [invoiceId, orgId, `INV-TEST-ROLLFORWARD-${suffix}`],
    );
    await pool.query(
      `INSERT INTO revenue_recognition_schedules
         (id, organization_id, invoice_id, subscription_id, currency, total_deferred_minor, recognized_minor, period_start, period_end, status)
       VALUES ($1, $2, $3, $4, 'USD', 10000, 4000, $5, $6, 'active')`,
      [`revsched_test_roll_${suffix}`, orgId, invoiceId, subId, openingAt, new Date(now.getTime() + 86_400_000)],
    );
    const insertLedger = (id: string, referenceType: string, debit: number, credit: number, occurredAt: Date, currency = 'USD') => pool.query(
      `INSERT INTO financial_ledger_entries
         (id, organization_id, occurred_at, account, debit_minor, credit_minor, currency, reference_type, reference_id, description, idempotency_key)
       VALUES ($1, $2, $3, 'deferred_revenue', $4, $5, $9, $6, $7, 'roll-forward test', $8)`,
      [id, orgId, occurredAt, debit, credit, referenceType, id, `rollforward:${id}`, currency],
    );
    await insertLedger(`fled_test_roll_open_${suffix}`, 'payment', 0, 10000, openingAt);
    await insertLedger(`fled_test_roll_add_${suffix}`, 'payment', 0, 20000, currentAt);
    await insertLedger(`fled_test_roll_rec_${suffix}`, 'revenue_recognition', 5000, 0, currentAt);
    await insertLedger(`fled_test_roll_ref_${suffix}`, 'credit_note', 3000, 0, currentAt);
    await insertLedger(`fled_test_roll_other_${suffix}`, 'manual_adjustment', 1000, 0, currentAt);
    await insertLedger(`fled_test_roll_ngn_open_${suffix}`, 'payment', 0, 158000, openingAt, 'NGN');
    await insertLedger(`fled_test_roll_ngn_add_${suffix}`, 'payment', 0, 316000, currentAt, 'NGN');
    await insertLedger(`fled_test_roll_ngn_rec_${suffix}`, 'revenue_recognition', 79000, 0, currentAt, 'NGN');

    const after = await getCommercialAnalytics(analyticsNow);
    const beforeRoll = baseline.deferredRevenueRollForward;
    const afterRoll = after.deferredRevenueRollForward;
    assert.equal(afterRoll.openingDeferredUsdMinor - beforeRoll.openingDeferredUsdMinor, 10100);
    assert.equal(afterRoll.additionsUsdMinor - beforeRoll.additionsUsdMinor, 20200);
    assert.equal(afterRoll.recognizedUsdMinor - beforeRoll.recognizedUsdMinor, 5050);
    assert.equal(afterRoll.refundClearedUsdMinor - beforeRoll.refundClearedUsdMinor, 3000);
    assert.equal(afterRoll.otherAdjustmentsUsdMinor - beforeRoll.otherAdjustmentsUsdMinor, -1000);
    assert.equal(afterRoll.closingDeferredUsdMinor - beforeRoll.closingDeferredUsdMinor, 21250);
    assert.equal(afterRoll.activeScheduleRemainingUsdMinor - beforeRoll.activeScheduleRemainingUsdMinor, 6000);
    assert.equal(afterRoll.ledgerLessActiveSchedulesUsdMinor - beforeRoll.ledgerLessActiveSchedulesUsdMinor, 15250);
    assert.equal(afterRoll.activeScheduleCount - beforeRoll.activeScheduleCount, 1);
    assert.equal(afterRoll.periodLabel, beforeRoll.periodLabel);
    const usdBefore = beforeRoll.byCurrency.find((row) => row.currency === 'USD');
    const usdAfter = afterRoll.byCurrency.find((row) => row.currency === 'USD');
    assert.ok(usdAfter);
    assert.equal(usdAfter.openingMinor - (usdBefore?.openingMinor ?? 0), 10000);
    assert.equal(usdAfter.additionsMinor - (usdBefore?.additionsMinor ?? 0), 20000);
    assert.equal(usdAfter.recognizedMinor - (usdBefore?.recognizedMinor ?? 0), 5000);
    assert.equal(usdAfter.refundClearedMinor - (usdBefore?.refundClearedMinor ?? 0), 3000);
    assert.equal(usdAfter.otherAdjustmentsMinor - (usdBefore?.otherAdjustmentsMinor ?? 0), -1000);
    assert.equal(usdAfter.closingMinor - (usdBefore?.closingMinor ?? 0), 21000);
    const ngnBefore = beforeRoll.byCurrency.find((row) => row.currency === 'NGN');
    const ngnAfter = afterRoll.byCurrency.find((row) => row.currency === 'NGN');
    assert.ok(ngnAfter);
    assert.equal(ngnAfter.openingMinor - (ngnBefore?.openingMinor ?? 0), 158000);
    assert.equal(ngnAfter.additionsMinor - (ngnBefore?.additionsMinor ?? 0), 316000);
    assert.equal(ngnAfter.recognizedMinor - (ngnBefore?.recognizedMinor ?? 0), 79000);
    assert.equal(ngnAfter.closingMinor - (ngnBefore?.closingMinor ?? 0), 395000);
    const orgBefore = beforeRoll.byOrganization.find((row) => row.organizationId === orgId);
    const orgAfter = afterRoll.byOrganization.find((row) => row.organizationId === orgId);
    assert.ok(orgAfter);
    assert.equal(orgBefore, undefined);
    assert.equal(orgAfter.organizationName, 'Roll-forward test');
    assert.deepEqual(orgAfter.currencies, ['NGN', 'USD']);
    assert.equal(orgAfter.openingDeferredUsdMinor, 10100);
    assert.equal(orgAfter.additionsUsdMinor, 20200);
    assert.equal(orgAfter.recognizedUsdMinor, 5050);
    assert.equal(orgAfter.refundClearedUsdMinor, 3000);
    assert.equal(orgAfter.otherAdjustmentsUsdMinor, -1000);
    assert.equal(orgAfter.closingDeferredUsdMinor, 21250);
  } finally {
    await cleanupOrganization(orgId);
  }
});

test('manual invoice creates a recognition schedule that releases straight-line and clears deferred on credit note', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_manualrec_${suffix}`;
  const now = new Date();
  const day = 86_400_000;
  const periodStart = new Date(Math.floor((now.getTime() - 15 * day) / 1000) * 1000);
  const periodEnd = new Date(Math.floor((now.getTime() + 15 * day) / 1000) * 1000);
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Manual recognition test', 'pro')`, [orgId]);
    const draft = await withSystemDb(() => createInvoice({
      organizationId: orgId,
      periodStart,
      periodEnd,
      items: [{ description: 'Manual service', unitAmountMinor: 10000 }],
      currency: 'USD',
      billingCycle: 'monthly',
    }));
    // NB: timestamp-without-tz columns round-trip through the session timezone
    // (UTC+3 here), so assert spans rather than exact instants.
    assert.ok(draft.servicePeriodStart && Math.abs(draft.servicePeriodStart.getTime() - periodStart.getTime()) < 12 * 3_600_000, 'explicit service period is persisted on the invoice');

    const issued = await withSystemDb(() => issueInvoice(draft.id));
    assert.equal(issued.status, 'issued');
    const scheduleRows = await pool.query(
      `SELECT subscription_id, total_deferred_minor::text AS total, recognized_minor::text AS recognized, period_start, period_end, status
       FROM revenue_recognition_schedules WHERE invoice_id = $1`,
      [draft.id],
    );
    assert.equal(scheduleRows.rows.length, 1, 'issuing a manual invoice creates its recognition schedule');
    assert.equal(scheduleRows.rows[0].subscription_id, null, 'manual schedules have no subscription');
    assert.equal(scheduleRows.rows[0].total, '10000');
    const scheduleSpan = new Date(scheduleRows.rows[0].period_end).getTime() - new Date(scheduleRows.rows[0].period_start).getTime();
    assert.equal(scheduleSpan, periodEnd.getTime() - periodStart.getTime(), 'schedule spans the explicit service period');

    await withSystemDb(() => recordPayment({ invoiceId: draft.id, amountMinor: Number(issued.amountMinor), providerReference: `manual-pay-${suffix}` }));
    const recognizedNow = await withSystemDb(() => processDueRevenueRecognition(new Date(now.getTime() + day)));
    assert.ok(recognizedNow > 0);
    const afterRelease = await pool.query(
      `SELECT total_deferred_minor::text AS total, recognized_minor::text AS recognized FROM revenue_recognition_schedules WHERE invoice_id = $1`,
      [draft.id],
    );
    const recognizedMinor = Number(afterRelease.rows[0].recognized);
    assert.ok(recognizedMinor > 4000 && recognizedMinor < 6500, `about half the 30-day period elapsed, recognized=${recognizedMinor}`);
    const revenueLedger = await pool.query(
      `SELECT COALESCE(SUM(credit_minor),0)::text AS credited FROM financial_ledger_entries
       WHERE organization_id = $1 AND account = 'subscription_revenue'`,
      [orgId],
    );
    assert.equal(revenueLedger.rows[0].credited, String(recognizedMinor), 'release posts subscription_revenue credit');

    const note = await withSystemDb(() => issueCreditNote({ invoiceId: draft.id, amountMinor: 2000, reason: 'Manual service partial refund', sourceRef: `manual-refund-${suffix}` }));
    assert.equal(Number(note.taxReversedMinor), 0);
    assert.equal(Number(note.deferredReversedMinor), 2000, 'unearned manual-invoice deferred clears first');
    assert.equal(Number(note.revenueReversedMinor), 0);
    const afterNote = await pool.query(
      `SELECT total_deferred_minor::text AS total, recognized_minor::text AS recognized FROM revenue_recognition_schedules WHERE invoice_id = $1`,
      [draft.id],
    );
    assert.equal(afterNote.rows[0].total, '8000');
    assert.equal(Number(afterNote.rows[0].recognized), recognizedMinor);

    // Legacy draft without explicit period columns: annual cycle fallback.
    const legacyInvoiceId = `inv_test_manualrec_legacy_${suffix}`;
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, is_demo)
       VALUES ($1, $2, $3, 120, 'USD', 12000, 'Legacy manual', 'annual', 'draft', 'legacy', 12000, false)`,
      [legacyInvoiceId, orgId, `INV-TEST-MANUALREC-${suffix}`],
    );
    await withSystemDb(() => issueInvoice(legacyInvoiceId));
    const legacySchedule = await pool.query(
      `SELECT total_deferred_minor::text AS total, period_start, period_end FROM revenue_recognition_schedules WHERE invoice_id = $1`,
      [legacyInvoiceId],
    );
    assert.equal(legacySchedule.rows[0].total, '12000');
    const spanDays = (new Date(legacySchedule.rows[0].period_end).getTime() - new Date(legacySchedule.rows[0].period_start).getTime()) / day;
    assert.ok(spanDays >= 364 && spanDays <= 367, `annual fallback spans ~12 months, got ${spanDays}d`);
  } finally {
    await cleanupOrganization(orgId);
  }
});

test('goodwill credit notes post to the refunds contra without touching the schedule; standard notes still settle unearned first', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_goodwill_${suffix}`;
  const subId = `sub_test_goodwill_${suffix}`;
  const invoiceId = `inv_test_goodwill_${suffix}`;
  const now = new Date();
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Goodwill policy test', 'pro')`, [orgId]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 100, 'USD', 5, 1)`,
      [subId, orgId],
    );
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, paystack_reference, is_demo)
       VALUES ($1, $2, $3, 115, 'USD', 11500, 'Pro', 'monthly', 'paid', 'test', 10000, 1500, 11500, 0, $4, false)`,
      [invoiceId, orgId, `INV-TEST-GOODWILL-${suffix}`, `TSR-PAY-GOODWILL-${suffix}`],
    );
    await pool.query(
      `INSERT INTO revenue_recognition_schedules
         (id, organization_id, invoice_id, subscription_id, currency, total_deferred_minor, recognized_minor, period_start, period_end, status)
       VALUES ($1, $2, $3, $4, 'USD', 10000, 5000, $5, $6, 'active')`,
      [`revsched_goodwill_${suffix}`, orgId, invoiceId, subId, new Date(now.getTime() - 15 * 86_400_000), new Date(now.getTime() + 15 * 86_400_000)],
    );
    const scheduleState = async () => {
      const { rows } = await pool.query(
        `SELECT total_deferred_minor::text AS total, recognized_minor::text AS recognized, status FROM revenue_recognition_schedules WHERE invoice_id = $1`,
        [invoiceId],
      );
      return rows[0] as { total: string; recognized: string; status: string };
    };

    await assert.rejects(
      withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 100, reason: 'Bad policy', allocationPolicy: 'bogus' as never })),
      /allocation policy/i,
      'unknown allocation policies are rejected',
    );

    const goodwill = await withSystemDb(() => issueCreditNote({
      invoiceId, amountMinor: 2300, reason: 'Goodwill credit; service continues unchanged', sourceRef: `goodwill:${suffix}`, allocationPolicy: 'goodwill',
    }));
    assert.equal(goodwill.allocationPolicy, 'goodwill', 'policy is persisted on the credit note');
    assert.equal(Number(goodwill.taxReversedMinor), 300, 'tax allocation is identical under goodwill');
    assert.equal(Number(goodwill.deferredReversedMinor), 0, 'goodwill does not clear unearned deferred');
    assert.equal(Number(goodwill.revenueReversedMinor), 2000, 'service portion reports as refunds-contra amount');
    assert.deepEqual(await scheduleState(), { total: '10000', recognized: '5000', status: 'active' }, 'goodwill leaves the schedule untouched');
    const goodwillLedger = await pool.query(
      `SELECT account, debit_minor::text AS debit, credit_minor::text AS credit FROM financial_ledger_entries WHERE reference_id = $1 ORDER BY account`,
      [goodwill.id],
    );
    assert.deepEqual(goodwillLedger.rows, [
      { account: 'cash', debit: '0', credit: '2300' },
      { account: 'refunds', debit: '2000', credit: '0' },
      { account: 'tax_payable', debit: '300', credit: '0' },
    ]);

    const standard = await withSystemDb(() => issueCreditNote({
      invoiceId, amountMinor: 2300, reason: 'Partial refund', sourceRef: `standard:${suffix}`,
    }));
    assert.equal(standard.allocationPolicy, 'standard', 'default policy is standard');
    assert.equal(Number(standard.deferredReversedMinor), 2000, 'standard notes still settle unearned first');
    assert.deepEqual(await scheduleState(), { total: '8000', recognized: '5000', status: 'active' });
  } finally {
    await cleanupOrganization(orgId);
  }
});
