import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import { pool, withSystemDb } from '../../../db/index.ts';
import { tenantScope } from '../../../db/tenant.ts';
import { issueCreditNote, issueInvoice, recordPayment, createInvoice } from './invoicing.ts';
import { decideFinanceResolution, requestFinanceResolution } from './billingCorrections.ts';
import { createBillingRouter, createPaystackWebhookHandler } from '../../routes/billing.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

function listen(app: express.Express): Promise<{ server: Server; base: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1');
    server.once('listening', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function cleanupOrganization(orgId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE financial_ledger_entries DISABLE TRIGGER trg_financial_ledger_immutable');
    await client.query('ALTER TABLE invoices DISABLE TRIGGER trg_invoices_immutable');
    await client.query('ALTER TABLE credit_notes DISABLE TRIGGER trg_credit_notes_immutable');
    for (const table of [
      'revenue_recognition_schedules',
      'webhook_events',
      'audit_events',
      'security_events',
      'notifications',
      'billing_adjustments',
      'credit_notes',
      'financial_ledger_entries',
      'paystack_transactions',
      'invoices',
      'subscriptions',
      'entitlements',
    ]) {
      await client.query(`DELETE FROM ${table} WHERE organization_id = $1`, [orgId]);
    }
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('ALTER TABLE financial_ledger_entries ENABLE TRIGGER trg_financial_ledger_immutable');
    await client.query('ALTER TABLE invoices ENABLE TRIGGER trg_invoices_immutable');
    await client.query('ALTER TABLE credit_notes ENABLE TRIGGER trg_credit_notes_immutable');
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

function webhookActor(organizationId: string) {
  return {
    userId: null,
    uid: 'financial_corrections_test',
    email: 'billing-test@example.test',
    displayName: 'Billing Test',
    organizationId,
    role: 'org_admin' as const,
    platformRole: 'user' as const,
    isSandbox: false,
    accountStatus: 'active' as const,
  };
}

test('credit notes are source-idempotent, cumulative-capped, and post their ledger entry once', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_cn_${suffix}`;
  const invoiceId = `inv_test_cn_${suffix}`;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2)`, [orgId, `Credit note test ${suffix}`]);
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, is_demo)
       VALUES ($1, $2, $3, 100, 'USD', 10000, 'Pro', 'monthly', 'paid', 'test', 10000, 0, 10000, 0, false)`,
      [invoiceId, orgId, `INV-TEST-CN-${suffix}`],
    );

    const first = await withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 6000, reason: 'Partial refund', sourceRef: 'refund:test-1' }));
    const replay = await withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 6000, reason: 'Partial refund', sourceRef: 'refund:test-1' }));
    assert.equal(replay.id, first.id, 'same provider source must return the original credit note');
    await assert.rejects(
      () => withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 5000, reason: 'Different correction', sourceRef: 'refund:test-1' })),
      /different correction/,
    );
    await assert.rejects(
      () => withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 5000, reason: 'Over cap', sourceRef: 'refund:test-2' })),
      /remaining creditable balance \(4000 of 10000/,
    );

    const second = await withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 4000, reason: 'Remaining refund', sourceRef: 'refund:test-2' }));
    assert.notEqual(second.id, first.id);
    await assert.rejects(
      () => withSystemDb(() => issueCreditNote({ invoiceId, amountMinor: 1, reason: 'One too many', sourceRef: 'refund:test-3' })),
      /remaining creditable balance \(0 of 10000/,
    );

    const notes = await pool.query(`SELECT count(*)::text AS count, coalesce(sum(amount_minor), 0)::text AS total FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.equal(notes.rows[0]?.count, '2');
    assert.equal(notes.rows[0]?.total, '10000');
    await assert.rejects(
      () => pool.query(`UPDATE credit_notes SET amount_minor = 1 WHERE id = $1`, [first.id]),
      /immutable commercial record/,
      'issued credit notes must reject edits',
    );
    await assert.rejects(
      () => pool.query(`DELETE FROM credit_notes WHERE id = $1`, [first.id]),
      /immutable commercial record/,
      'issued credit notes must reject deletion',
    );
    const ledger = await pool.query(
      `SELECT account, coalesce(sum(debit_minor), 0)::text AS debit, coalesce(sum(credit_minor), 0)::text AS credit, count(*)::text AS count
       FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_note' GROUP BY account ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(ledger.rows.map((row) => [row.account, row.debit, row.credit, row.count]), [
      ['cash', '0', '10000', '2'],
      ['refunds', '10000', '0', '2'],
    ]);
  } finally {
    await cleanupOrganization(orgId);
  }
});

test('invoice payment records are idempotent and post their ledger entry atomically', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_payment_idem_${suffix}`;
  const reference = `TSR-PAY-IDEM-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2)`, [orgId, `Payment idempotency test ${suffix}`]);
    const draft = await withSystemDb(() => createInvoice({
      organizationId: orgId,
      periodStart: new Date('2027-01-01T00:00:00.000Z'),
      periodEnd: new Date('2027-02-01T00:00:00.000Z'),
      items: [{ description: 'Pro monthly', unitAmountMinor: 10000 }],
      currency: 'USD',
      planName: 'Pro',
      billingCycle: 'monthly',
    }));
    const issued = await withSystemDb(() => issueInvoice(draft.id));
    assert.equal(issued.status, 'issued');

    const first = await withSystemDb(() => recordPayment({ invoiceId: draft.id, amountMinor: 10000, providerReference: reference }));
    assert.equal(first.status, 'paid');
    const replay = await withSystemDb(() => recordPayment({ invoiceId: draft.id, amountMinor: 10000, providerReference: reference }));
    assert.equal(Number(replay.amountPaidMinor), 10000, 'a repeated provider reference must not increment paid totals');
    assert.equal(replay.status, 'paid');

    const ledger = await pool.query(
      `SELECT account, count(*)::text AS count, coalesce(sum(debit_minor), 0)::text AS debit, coalesce(sum(credit_minor), 0)::text AS credit
       FROM financial_ledger_entries WHERE organization_id = $1 GROUP BY account ORDER BY account`,
      [orgId],
    );
    const byAccount = new Map(ledger.rows.map((row) => [row.account, row]));
    assert.equal(byAccount.get('accounts_receivable')?.credit, '10000');
    assert.equal(byAccount.get('cash')?.debit, '10000');
    assert.equal(byAccount.get('deferred_revenue')?.credit, '10000');
    assert.equal(Number(byAccount.get('cash')?.count), 1, 'payment ledger event must post once');
  } finally {
    await cleanupOrganization(orgId);
  }
});

test('partial refund keeps the invoice and service while full recovery revokes and both converge on replay', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_refund_policy_${suffix}`;
  const subId = `sub_test_refund_policy_${suffix}`;
  const invoiceId = `inv_test_refund_policy_${suffix}`;
  const reference = `TSR-PAY-REFUNDPOLICY${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const eventId1 = `evt_refund_partial_${suffix}`;
  const eventId2 = `evt_refund_remainder_${suffix}`;
  const previousSecret = process.env['PAYSTACK_SECRET_KEY'];
  const previousWebhookSecret = process.env['PAYSTACK_WEBHOOK_SECRET'];
  process.env['PAYSTACK_SECRET_KEY'] = 'sk_test_local';
  delete process.env['PAYSTACK_WEBHOOK_SECRET'];
  let webhookServer: Server | null = null;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $2, 'pro')`, [orgId, `Refund policy test ${suffix}`]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 95, 'USD', 5, 1)`,
      [subId, orgId],
    );
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, paystack_reference, is_demo)
       VALUES ($1, $2, $3, 100, 'USD', 10000, 'Pro', 'monthly', 'paid', 'test', 10000, 0, 10000, 0, $4, false)`,
      [invoiceId, orgId, `INV-TEST-REFUND-POLICY-${suffix}`, reference],
    );
    await pool.query(
      `INSERT INTO paystack_transactions (id, organization_id, reference, plan_key, billing_cycle, currency, amount_minor, amount_usd, addons, status, mode, is_demo)
       VALUES ($1, $2, $3, 'pro', 'monthly', 'USD', 10000, 100, '[]'::jsonb, 'success', 'live', false)`,
      [`ptx_test_refund_policy_${suffix}`, orgId, reference],
    );

    const webhookApp = express();
    webhookApp.use((req, _res, next) => { (req as unknown as { actor: unknown }).actor = webhookActor(orgId); next(); });
    webhookApp.use(tenantScope());
    webhookApp.post('/api/v1/paystack/webhook', express.raw({ type: 'application/json' }), createPaystackWebhookHandler());
    const started = await listen(webhookApp);
    webhookServer = started.server;
    const sendRefund = async (eventId: string, amount: number, note: string) => {
      const payload = JSON.stringify({
        event: 'refund.processed',
        data: { id: eventId, reference, amount, currency: 'USD', gateway_response: 'Refund processed', merchant_note: note },
      });
      const signature = crypto.createHmac('sha512', process.env['PAYSTACK_SECRET_KEY'] || '').update(payload).digest('hex');
      const response = await fetch(`${started.base}/api/v1/paystack/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-paystack-signature': signature },
        body: payload,
      });
      return { status: response.status, body: (await response.json()) as { received?: boolean; duplicate?: boolean } };
    };

    const partial = await sendRefund(eventId1, 3000, 'Goodwill partial refund');
    assert.equal(partial.status, 200);
    assert.equal(partial.body.received, true);
    const afterPartial = await pool.query(`SELECT i.status AS invoice_status, s.status AS sub_status, s.renews_at FROM invoices i JOIN subscriptions s ON s.organization_id = i.organization_id WHERE i.id = $1`, [invoiceId]);
    assert.equal(afterPartial.rows[0]?.invoice_status, 'paid', 'partial refund must not void the paid invoice');
    assert.equal(afterPartial.rows[0]?.sub_status, 'active', 'partial refund must not revoke service');
    const partialNotes = await pool.query(`SELECT source_ref, amount_minor::text AS amount FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.deepEqual(partialNotes.rows, [{ source_ref: `refund:${eventId1}`, amount: '3000' }]);
    const partialLedger = await pool.query(`SELECT count(*)::text AS count FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_note'`, [orgId]);
    assert.equal(partialLedger.rows[0]?.count, '2');

    const replay = await sendRefund(eventId1, 3000, 'Goodwill partial refund');
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.duplicate, true);
    const afterReplay = await pool.query(`SELECT count(*)::text AS notes FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.equal(afterReplay.rows[0]?.notes, '1');
    const replayLedger = await pool.query(`SELECT count(*)::text AS count FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_note'`, [orgId]);
    assert.equal(replayLedger.rows[0]?.count, '2', 'duplicate webhook must not post a second credit-note entry');

    const remainder = await sendRefund(eventId2, 7000, 'Remaining refund');
    assert.equal(remainder.status, 200);
    const afterFull = await pool.query(
      `SELECT i.status AS invoice_status, s.status AS sub_status, s.seat_limit, t.status AS tx_status
       FROM invoices i JOIN subscriptions s ON s.organization_id = i.organization_id JOIN paystack_transactions t ON t.organization_id = i.organization_id
       WHERE i.id = $1 AND t.reference = $2`,
      [invoiceId, reference],
    );
    assert.equal(afterFull.rows[0]?.invoice_status, 'paid', 'refund corrections must not erase the issued invoice');
    assert.equal(afterFull.rows[0]?.sub_status, 'cancelled');
    assert.equal(afterFull.rows[0]?.seat_limit, 0);
    assert.equal(afterFull.rows[0]?.tx_status, 'refunded');
    const allNotes = await pool.query(`SELECT count(*)::text AS count, sum(amount_minor)::text AS total FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.equal(allNotes.rows[0]?.count, '2');
    assert.equal(allNotes.rows[0]?.total, '10000');
    const allLedger = await pool.query(`SELECT count(*)::text AS count FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_note'`, [orgId]);
    assert.equal(allLedger.rows[0]?.count, '4');

    const billingApp = express();
    billingApp.use((req, _res, next) => { (req as unknown as { actor: unknown }).actor = webhookActor(orgId); next(); });
    billingApp.use(tenantScope());
    billingApp.use(express.json());
    billingApp.use('/api/v1', createBillingRouter());
    const billingStarted = await listen(billingApp);
    try {
      const detailResponse = await fetch(`${billingStarted.base}/api/v1/billing/invoices/${invoiceId}`);
      assert.equal(detailResponse.status, 200);
      const detail = (await detailResponse.json()) as { invoice: { status: string }; creditedMinor: number; creditNotes: Array<{ amountMinor: string | number }> };
      assert.equal(detail.invoice.status, 'paid');
      assert.equal(detail.creditedMinor, 10000);
      assert.equal(detail.creditNotes.length, 2);
      const listResponse = await fetch(`${billingStarted.base}/api/v1/billing/invoices`);
      assert.equal(listResponse.status, 200);
      const list = (await listResponse.json()) as { invoices: Array<{ id: string; creditedMinor: number; creditNotes: Array<{ sourceRef: string }> }> };
      const listed = list.invoices.find((invoice) => invoice.id === invoiceId);
      assert.equal(listed?.creditedMinor, 10000);
      assert.equal(listed?.creditNotes.length, 2);
    } finally {
      await close(billingStarted.server);
    }
  } finally {
    if (webhookServer) await close(webhookServer);
    await cleanupOrganization(orgId);
    if (previousSecret === undefined) delete process.env['PAYSTACK_SECRET_KEY'];
    else process.env['PAYSTACK_SECRET_KEY'] = previousSecret;
    if (previousWebhookSecret === undefined) delete process.env['PAYSTACK_WEBHOOK_SECRET'];
    else process.env['PAYSTACK_WEBHOOK_SECRET'] = previousWebhookSecret;
  }
});

test('partial dispute losses are credited once per dispute and only full recovery revokes service', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_dispute_policy_${suffix}`;
  const subId = `sub_test_dispute_policy_${suffix}`;
  const invoiceId = `inv_test_dispute_policy_${suffix}`;
  const reference = `TSR-PAY-DISPUTEPOLICY${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const disputeA = `dsp_case_a_${suffix}`;
  const disputeB = `dsp_case_b_${suffix}`;
  const previousSecret = process.env['PAYSTACK_SECRET_KEY'];
  const previousWebhookSecret = process.env['PAYSTACK_WEBHOOK_SECRET'];
  process.env['PAYSTACK_SECRET_KEY'] = 'sk_test_local';
  delete process.env['PAYSTACK_WEBHOOK_SECRET'];
  let webhookServer: Server | null = null;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $2, 'pro')`, [orgId, `Dispute policy test ${suffix}`]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 95, 'USD', 5, 1)`,
      [subId, orgId],
    );
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, paystack_reference, is_demo)
       VALUES ($1, $2, $3, 100, 'USD', 10000, 'Pro', 'monthly', 'paid', 'test', 10000, 0, 10000, 0, $4, false)`,
      [invoiceId, orgId, `INV-TEST-DISPUTE-POLICY-${suffix}`, reference],
    );
    await pool.query(
      `INSERT INTO paystack_transactions (id, organization_id, reference, plan_key, billing_cycle, currency, amount_minor, amount_usd, addons, status, mode, is_demo)
       VALUES ($1, $2, $3, 'pro', 'monthly', 'USD', 10000, 100, '[]'::jsonb, 'success', 'live', false)`,
      [`ptx_test_dispute_policy_${suffix}`, orgId, reference],
    );

    const webhookApp = express();
    webhookApp.use((req, _res, next) => { (req as unknown as { actor: unknown }).actor = webhookActor(orgId); next(); });
    webhookApp.use(tenantScope());
    webhookApp.post('/api/v1/paystack/webhook', express.raw({ type: 'application/json' }), createPaystackWebhookHandler());
    const started = await listen(webhookApp);
    webhookServer = started.server;
    const sendDispute = async (event: 'charge.dispute.create' | 'charge.dispute.resolve', disputeId: string, amount: number, resolution?: string) => {
      const payload = JSON.stringify({
        event,
        data: { id: disputeId, reference, amount, currency: 'USD', ...(resolution ? { resolution } : {}) },
      });
      const signature = crypto.createHmac('sha512', process.env['PAYSTACK_SECRET_KEY'] || '').update(payload).digest('hex');
      const response = await fetch(`${started.base}/api/v1/paystack/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-paystack-signature': signature },
        body: payload,
      });
      return { status: response.status, body: (await response.json()) as { received?: boolean; duplicate?: boolean } };
    };

    const opened = await sendDispute('charge.dispute.create', disputeA, 3000);
    assert.equal(opened.status, 200);
    const afterOpen = await pool.query(`SELECT s.status AS sub_status FROM subscriptions s WHERE s.organization_id = $1`, [orgId]);
    assert.equal(afterOpen.rows[0]?.sub_status, 'active');
    const noCreditsYet = await pool.query(`SELECT count(*)::text AS count FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.equal(noCreditsYet.rows[0]?.count, '0');

    const lostA = await sendDispute('charge.dispute.resolve', disputeA, 3000, 'lost');
    assert.equal(lostA.status, 200);
    const afterPartial = await pool.query(
      `SELECT i.status AS invoice_status, s.status AS sub_status FROM invoices i JOIN subscriptions s ON s.organization_id = i.organization_id WHERE i.id = $1`,
      [invoiceId],
    );
    assert.equal(afterPartial.rows[0]?.invoice_status, 'paid');
    assert.equal(afterPartial.rows[0]?.sub_status, 'active', 'a partial lost dispute must not revoke service');
    const notesAfterPartial = await pool.query(`SELECT source_ref, amount_minor::text AS amount FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.deepEqual(notesAfterPartial.rows, [{ source_ref: `dispute:${disputeA}`, amount: '3000' }]);

    const repeatedA = await sendDispute('charge.dispute.resolve', disputeA, 3000, 'lost');
    assert.equal(repeatedA.status, 200);
    assert.equal(repeatedA.body.duplicate, true);
    // Two provider events for the same dispute are still one dispute object.
    const noteRows = await pool.query(`SELECT count(*)::text AS notes FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.equal(noteRows.rows[0]?.notes, '1');

    const lostB = await sendDispute('charge.dispute.resolve', disputeB, 7000, 'lost');
    assert.equal(lostB.status, 200);
    const afterFull = await pool.query(
      `SELECT i.status AS invoice_status, s.status AS sub_status, t.status AS tx_status
       FROM invoices i JOIN subscriptions s ON s.organization_id = i.organization_id JOIN paystack_transactions t ON t.organization_id = i.organization_id
       WHERE i.id = $1 AND t.reference = $2`,
      [invoiceId, reference],
    );
    assert.equal(afterFull.rows[0]?.invoice_status, 'paid', 'dispute loss must not erase the issued invoice');
    assert.equal(afterFull.rows[0]?.sub_status, 'cancelled');
    assert.equal(afterFull.rows[0]?.tx_status, 'refunded');
    const allNotes = await pool.query(`SELECT source_ref, amount_minor::text AS amount FROM credit_notes WHERE organization_id = $1 ORDER BY source_ref`, [orgId]);
    assert.deepEqual(allNotes.rows, [
      { source_ref: `dispute:${disputeA}`, amount: '3000' },
      { source_ref: `dispute:${disputeB}`, amount: '7000' },
    ]);
    const ledger = await pool.query(`SELECT count(*)::text AS count FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_note'`, [orgId]);
    assert.equal(ledger.rows[0]?.count, '4');
  } finally {
    if (webhookServer) await close(webhookServer);
    await cleanupOrganization(orgId);
    if (previousSecret === undefined) delete process.env['PAYSTACK_SECRET_KEY'];
    else process.env['PAYSTACK_SECRET_KEY'] = previousSecret;
    if (previousWebhookSecret === undefined) delete process.env['PAYSTACK_WEBHOOK_SECRET'];
    else process.env['PAYSTACK_WEBHOOK_SECRET'] = previousWebhookSecret;
  }
});

test('finance reconciliation requires another approver and settles only after approval', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_fin_res_${suffix}`;
  const subId = `sub_test_fin_res_${suffix}`;
  const invoiceId = `inv_test_fin_res_${suffix}`;
  const requesterId = `usr_test_fin_req_${suffix}`;
  const approverId = `usr_test_fin_apr_${suffix}`;
  const reference = `TSR-PAY-FINRES${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const adjustmentA = `bad_test_fin_a_${suffix}`;
  const adjustmentB = `bad_test_fin_b_${suffix}`;
  const adjustmentC = `bad_test_fin_c_${suffix}`;
  try {
    await pool.query(
      `INSERT INTO users (id, uid, email, display_name) VALUES ($1, $1, $2, 'Requester'), ($3, $3, $4, 'Approver')`,
      [requesterId, `requester-${suffix}@example.test`, approverId, `approver-${suffix}@example.test`],
    );
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $2, 'pro')`, [orgId, `Finance resolution test ${suffix}`]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 95, 'USD', 5, 1)`,
      [subId, orgId],
    );
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, paystack_reference, is_demo)
       VALUES ($1, $2, $3, 100, 'USD', 10000, 'Pro', 'monthly', 'paid', 'test', 10000, 0, 10000, 0, $4, false)`,
      [invoiceId, orgId, `INV-TEST-FIN-RES-${suffix}`, reference],
    );
    await pool.query(
      `INSERT INTO paystack_transactions (id, organization_id, reference, plan_key, billing_cycle, currency, amount_minor, amount_usd, addons, status, mode, is_demo)
       VALUES ($1, $2, $3, 'pro', 'monthly', 'USD', 10000, 100, '[]'::jsonb, 'success', 'live', false)`,
      [`ptx_test_fin_res_${suffix}`, orgId, reference],
    );
    const insertUnknownRefund = (id: string, amount: number, key: string) => pool.query(
      `INSERT INTO billing_adjustments (id, organization_id, reference, kind, status, amount_minor, currency, paystack_event_id, reason, gateway_response, is_demo)
       VALUES ($1, $2, $3, 'refund', 'pending', $4, 'USD', $5, 'partial refund', 'Provider refund outcome unknown; reconcile before retrying', false)`,
      [id, orgId, reference, amount, `refundreq:${key}`],
    );
    await insertUnknownRefund(adjustmentA, 3000, `fin-key-${suffix}-a`);
    const requestA = await withSystemDb(() => requestFinanceResolution({
      billingAdjustmentId: adjustmentA,
      action: 'release_reservation',
      evidenceRef: 'statement-2026-12-A',
      reason: 'Provider statement shows no refund was captured',
      idempotencyKey: `finreq-a-${suffix}`,
      actorUserId: requesterId,
      actorLabel: 'Requester',
    }));
    assert.equal(requestA.status, 'pending');
    const replayRequestA = await withSystemDb(() => requestFinanceResolution({
      billingAdjustmentId: adjustmentA,
      action: 'release_reservation',
      evidenceRef: 'statement-2026-12-A',
      reason: 'Provider statement shows no refund was captured',
      idempotencyKey: `finreq-a-${suffix}`,
      actorUserId: requesterId,
      actorLabel: 'Requester',
    }));
    assert.equal(replayRequestA.id, requestA.id, 'same request idempotency key must return the original proposal');
    await assert.rejects(
      () => withSystemDb(() => requestFinanceResolution({
        billingAdjustmentId: adjustmentA,
        action: 'release_reservation',
        evidenceRef: 'statement-2026-12-A',
        reason: 'Changed reason under the same idempotency key',
        idempotencyKey: `finreq-a-${suffix}`,
        actorUserId: requesterId,
        actorLabel: 'Requester',
      })),
      (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'IDEMPOTENCY_CONFLICT',
    );
    const beforeDecision = await pool.query(`SELECT status FROM billing_adjustments WHERE id = $1`, [adjustmentA]);
    assert.equal(beforeDecision.rows[0]?.status, 'pending', 'creating a request must not settle or release money');

    await assert.rejects(
      () => withSystemDb(() => decideFinanceResolution({ requestId: requestA.id, decision: 'approve', note: 'Self approval attempt', actorUserId: requesterId, actorLabel: 'Requester' })),
      (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'SELF_APPROVAL_FORBIDDEN',
    );
    const rejected = await withSystemDb(() => decideFinanceResolution({ requestId: requestA.id, decision: 'reject', note: 'Evidence reference incomplete', actorUserId: approverId, actorLabel: 'Approver' }));
    assert.equal(rejected.request.status, 'rejected');
    const stillPending = await pool.query(`SELECT status FROM billing_adjustments WHERE id = $1`, [adjustmentA]);
    assert.equal(stillPending.rows[0]?.status, 'pending');

    const requestA2 = await withSystemDb(() => requestFinanceResolution({
      billingAdjustmentId: adjustmentA,
      action: 'release_reservation',
      evidenceRef: 'statement-2026-12-A2',
      reason: 'Provider statement confirms no refund',
      idempotencyKey: `finreq-a2-${suffix}`,
      actorUserId: requesterId,
      actorLabel: 'Requester',
    }));
    await assert.rejects(
      () => withSystemDb(() => requestFinanceResolution({
        billingAdjustmentId: adjustmentA,
        action: 'release_reservation',
        evidenceRef: 'other-evidence',
        reason: 'A second concurrent proposal for the same adjustment',
        idempotencyKey: `finreq-a3-${suffix}`,
        actorUserId: requesterId,
        actorLabel: 'Requester',
      })),
      (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'RESOLUTION_ALREADY_PENDING',
    );
    const released = await withSystemDb(() => decideFinanceResolution({ requestId: requestA2.id, decision: 'approve', note: 'Statement reference verified', actorUserId: approverId, actorLabel: 'Approver' }));
    assert.equal(released.request.status, 'approved');
    assert.equal(released.revokedAfterFullRecovery, false);
    const afterRelease = await pool.query(`SELECT status, gateway_response FROM billing_adjustments WHERE id = $1`, [adjustmentA]);
    assert.equal(afterRelease.rows[0]?.status, 'failed');
    assert.match(afterRelease.rows[0]?.gateway_response || '', /finance:/i);
    const notesAfterRelease = await pool.query(`SELECT count(*)::text AS count FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.equal(notesAfterRelease.rows[0]?.count, '0');

    await insertUnknownRefund(adjustmentB, 4000, `fin-key-${suffix}-b`);
    const requestB = await withSystemDb(() => requestFinanceResolution({
      billingAdjustmentId: adjustmentB,
      action: 'confirm_refund',
      providerObjectId: `provider_refund_${suffix}_b`,
      evidenceRef: 'statement-2026-12-B',
      reason: 'Provider statement shows the partial refund settled',
      idempotencyKey: `finreq-b-${suffix}`,
      actorUserId: requesterId,
      actorLabel: 'Requester',
    }));
    const confirmedB = await withSystemDb(() => decideFinanceResolution({ requestId: requestB.id, decision: 'approve', note: 'Settlement verified', actorUserId: approverId, actorLabel: 'Approver' }));
    assert.equal(confirmedB.request.status, 'approved');
    assert.equal(confirmedB.revokedAfterFullRecovery, false);
    let subState = await pool.query(`SELECT status FROM subscriptions WHERE id = $1`, [subId]);
    assert.equal(subState.rows[0]?.status, 'active', 'a partially confirmed refund must preserve service');
    const noteB = await pool.query(`SELECT source_ref, amount_minor::text AS amount FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.deepEqual(noteB.rows, [{ source_ref: `refund:provider_refund_${suffix}_b`, amount: '4000' }]);

    await insertUnknownRefund(adjustmentC, 6000, `fin-key-${suffix}-c`);
    const requestC = await withSystemDb(() => requestFinanceResolution({
      billingAdjustmentId: adjustmentC,
      action: 'confirm_refund',
      providerObjectId: `provider_refund_${suffix}_c`,
      evidenceRef: 'statement-2026-12-C',
      reason: 'Provider statement shows the remaining refund settled',
      idempotencyKey: `finreq-c-${suffix}`,
      actorUserId: requesterId,
      actorLabel: 'Requester',
    }));
    const confirmedC = await withSystemDb(() => decideFinanceResolution({ requestId: requestC.id, decision: 'approve', note: 'Settlement verified', actorUserId: approverId, actorLabel: 'Approver' }));
    assert.equal(confirmedC.revokedAfterFullRecovery, true);
    subState = await pool.query(`SELECT status, seat_limit FROM subscriptions WHERE id = $1`, [subId]);
    assert.equal(subState.rows[0]?.status, 'cancelled');
    assert.equal(subState.rows[0]?.seat_limit, 0);
    const invoiceState = await pool.query(`SELECT status FROM invoices WHERE id = $1`, [invoiceId]);
    assert.equal(invoiceState.rows[0]?.status, 'paid', 'finance corrections must not erase the issued invoice');
    const notes = await pool.query(`SELECT count(*)::text AS notes, sum(amount_minor)::text AS total FROM credit_notes WHERE organization_id = $1`, [orgId]);
    assert.equal(notes.rows[0]?.notes, '2');
    assert.equal(notes.rows[0]?.total, '10000');
    const ledger = await pool.query(`SELECT count(*)::text AS count FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'credit_note'`, [orgId]);
    assert.equal(ledger.rows[0]?.count, '4');
    const requests = await pool.query(`SELECT count(*)::text AS count, count(*) FILTER (WHERE status = 'pending')::text AS pending FROM finance_resolution_requests WHERE organization_id = $1`, [orgId]);
    assert.equal(requests.rows[0]?.count, '4');
    assert.equal(requests.rows[0]?.pending, '0');
  } finally {
    await cleanupOrganization(orgId);
    await pool.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [[requesterId, approverId]]).catch(() => undefined);
  }
});
