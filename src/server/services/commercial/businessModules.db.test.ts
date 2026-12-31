import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import test from 'node:test';
import express, { type Express } from 'express';
import { bypassScope, pool, withSystemDb } from '../../../db/index.ts';
import { tenantScope } from '../../../db/tenant.ts';
import { getAddonCatalog } from './catalog.ts';
import { recordPartnerReferral, resolvePartnerByCode } from './partners.ts';
import { toUsdMinor } from './analytics.ts';
import { requestRefund } from './invoicing.ts';
import { activateSubscriptionFromTransaction } from '../paystack.ts';
import { createBillingRouter, createPaystackWebhookHandler } from '../../routes/billing.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('commercial analytics convert mixed-currency minor amounts to USD cents', () => {
  assert.equal(toUsdMinor(10000, 'USD'), 10000);
  assert.equal(toUsdMinor(158000, 'NGN'), 100);
  assert.equal(toUsdMinor(129000, 'KES'), 1000);
  assert.equal(toUsdMinor(2500, 'GBP'), 3165);
  assert.equal(toUsdMinor(0, 'NGN'), 0);
});

test('add-on catalog reads active rows from the database', { skip: !dbTestsEnabled }, async () => {
  const addons = await bypassScope(() => getAddonCatalog());
  assert.ok(addons.length >= 1);
  assert.ok(addons.some((addon) => addon.key === 'a2a_relay'));
});

test('partner referral codes resolve and record one signup event per partner/organization', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_bm_${suffix}`;
  const partnerId = `ptn_test_bm_${suffix}`;
  const referralCode = `TEST-${suffix.slice(0, 8).toUpperCase()}`;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2)`, [orgId, `Business module test ${suffix}`]);
    await pool.query(
      `INSERT INTO partner_accounts (id, name, type, status, referral_code, commission_percent, payout_terms)
       VALUES ($1, $2, 'referral', 'active', $3, 10, 'net30')`,
      [partnerId, `Test Partner ${suffix}`, referralCode],
    );

    const partner = await resolvePartnerByCode(referralCode.toLowerCase());
    assert.ok(partner);
    assert.equal(partner.id, partnerId);

    const first = await recordPartnerReferral({ partner, referredOrganizationId: orgId, code: referralCode });
    const second = await recordPartnerReferral({ partner, referredOrganizationId: orgId, code: referralCode });
    assert.ok(first);
    assert.equal(second?.id, first.id);

    const { rows } = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM referral_events WHERE partner_id = $1 AND referred_organization_id = $2 AND event_type = 'signup'`,
      [partnerId, orgId],
    );
    assert.equal(rows[0]?.count, '1');
  } finally {
    await pool.query(`DELETE FROM referral_events WHERE partner_id = $1 OR referred_organization_id = $2`, [partnerId, orgId]);
    await pool.query(`DELETE FROM partner_accounts WHERE id = $1`, [partnerId]);
    await pool.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
  }
});

test('partner attribution rejects self-referral and later partner codes for an already-attributed workspace', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_bm_attrib_${suffix}`;
  const partnerOrgId = `org_test_bm_partner_${suffix}`;
  const partnerAId = `ptn_test_bm_a_${suffix}`;
  const partnerBId = `ptn_test_bm_b_${suffix}`;
  const selfPartnerId = `ptn_test_bm_self_${suffix}`;
  const codeA = `ATTR-A-${suffix.slice(0, 8).toUpperCase()}`;
  const codeB = `ATTR-B-${suffix.slice(0, 8).toUpperCase()}`;
  const codeSelf = `ATTR-S-${suffix.slice(0, 8).toUpperCase()}`;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2), ($3, $3, $4)`, [orgId, `Attrib test ${suffix}`, partnerOrgId, `Partner test ${suffix}`]);
    await pool.query(
      `INSERT INTO partner_accounts (id, name, type, status, referral_code, commission_percent, payout_terms, organization_id) VALUES
       ($1, 'Partner A', 'referral', 'active', $2, 10, 'net30', NULL),
       ($3, 'Partner B', 'referral', 'active', $4, 10, 'net30', NULL),
       ($5, 'Self Partner', 'referral', 'active', $6, 10, 'net30', $7)`,
      [partnerAId, codeA, partnerBId, codeB, selfPartnerId, codeSelf, partnerOrgId],
    );
    const partnerA = await resolvePartnerByCode(codeA);
    const partnerB = await resolvePartnerByCode(codeB);
    const selfPartner = await resolvePartnerByCode(codeSelf);
    assert.ok(partnerA && partnerB && selfPartner);

    const first = await recordPartnerReferral({ partner: partnerA, referredOrganizationId: orgId, code: codeA });
    assert.ok(first);
    // Second partner code must not stack a second attribution on the same org.
    const second = await recordPartnerReferral({ partner: partnerB, referredOrganizationId: orgId, code: codeB });
    assert.equal(second, null);
    // A partner cannot refer its own organization.
    const self = await recordPartnerReferral({ partner: selfPartner, referredOrganizationId: partnerOrgId, code: codeSelf });
    assert.equal(self, null);

    const { rows } = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM referral_events WHERE referred_organization_id = $1 AND event_type = 'signup'`,
      [orgId],
    );
    assert.equal(rows[0]?.count, '1');
    const selfRows = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM referral_events WHERE referred_organization_id = $1 AND event_type = 'signup'`,
      [partnerOrgId],
    );
    assert.equal(selfRows.rows[0]?.count, '0');
  } finally {
    await pool.query(`DELETE FROM referral_events WHERE referred_organization_id = ANY($1::text[]) OR partner_id = ANY($2::text[])`, [[orgId, partnerOrgId], [partnerAId, partnerBId, selfPartnerId]]);
    await pool.query(`DELETE FROM partner_accounts WHERE id = ANY($1::text[])`, [[partnerAId, partnerBId, selfPartnerId]]);
    await pool.query(`DELETE FROM organizations WHERE id = ANY($1::text[])`, [[orgId, partnerOrgId]]);
  }
});

function listen(app: Express): Promise<{ server: Server; base: string }> {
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

/** Test-only actor injected ahead of the real billing router; requireBillingAccess reads req.actor. */
function billingTestActor(organizationId: string) {
  return {
    userId: null,
    uid: 'billing_verify_test',
    email: 'billing-verify@example.test',
    displayName: 'Billing Verify Test',
    organizationId,
    role: 'org_admin' as const,
    platformRole: 'user' as const,
    isSandbox: false,
    accountStatus: 'active' as const,
  };
}

function paystackFetchStub(amountMinor: number, currency: string): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/transaction/verify/')) {
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            status: 'success',
            amount: amountMinor,
            currency,
            channel: 'card',
            gateway_response: 'Successful',
            paid_at: '2026-12-31T00:00:00.000Z',
            customer: { customer_code: 'CUS_verify_test' },
            authorization: { brand: 'Visa', last4: '4081', authorization_code: 'AUTH_verify_test', exp_month: 12, exp_year: 2030 },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return original(input as RequestInfo, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function snapshotBillingState(orgId: string) {
  const sub = await pool.query(`SELECT plan_key, plan_name, status, seat_limit, extra_seats, addons, currency, monthly_price_usd FROM subscriptions WHERE organization_id = $1`, [orgId]);
  const org = await pool.query(`SELECT plan_tier, status, retention_days FROM organizations WHERE id = $1`, [orgId]);
  const ent = await pool.query(`SELECT count(*)::text AS count FROM entitlements WHERE organization_id = $1`, [orgId]);
  const ledger = await pool.query(`SELECT count(*)::text AS count FROM financial_ledger_entries WHERE organization_id = $1`, [orgId]);
  return {
    subscription: sub.rows[0] ?? null,
    organization: org.rows[0] ?? null,
    entitlementCount: ent.rows[0]?.count,
    ledgerCount: ledger.rows[0]?.count,
  };
}

test('requestRefund enforces cumulative refundable balance, idempotency key and single provider call', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_refund_${suffix}`;
  const invoiceId = `inv_test_refund_${suffix}`;
  const reference = `TSR-PAY-REFUNDTEST${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const previousSecret = process.env['PAYSTACK_SECRET_KEY'];
  process.env['PAYSTACK_SECRET_KEY'] = 'sk_test_local';
  const originalFetch = globalThis.fetch;
  let refundCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/refund')) {
      refundCalls += 1;
      return new Response(JSON.stringify({ status: true, data: { reference: 'REFUND-TEST-OK' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2)`, [orgId, `Refund test ${suffix}`]);
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, paystack_reference, is_demo)
       VALUES ($1, $2, $3, 100, 'USD', 10000, 'Pro', 'monthly', 'paid', 'test', 10000, 0, 10000, 0, $4, false)`,
      [invoiceId, orgId, `INV-TEST-REFUND-${suffix}`, reference],
    );
    // 4000 provider-confirmed + 2000 pending request reservation = 6000 committed.
    // The pending provider audit row (wev_) must NOT be counted (otherwise the
    // processed event for the same refund would double-count).
    await pool.query(
      `INSERT INTO billing_adjustments (id, organization_id, reference, kind, status, amount_minor, currency, paystack_event_id, reason, gateway_response, is_demo) VALUES
       ($1, $2, $3, 'refund', 'processed', 4000, 'USD', 'wev_test_processed', 'prior refund', 'processed', false),
       ($4, $2, $3, 'refund', 'pending', 4000, 'USD', 'wev_test_pending', 'pending audit', 'pending', false),
       ($5, $2, $3, 'refund', 'pending', 2000, 'USD', 'refundreq:key1', 'reservation', 'ref in progress', false)`,
      [`bad_${suffix}_p`, orgId, reference, `bad_${suffix}_w`, `bad_${suffix}_r`],
    );

    const over = await withSystemDb(() => requestRefund({ organizationId: orgId, invoiceId, amountMinor: 5000, reason: 'too much', idempotencyKey: 'k2' }));
    assert.equal(over.ok, false);
    assert.equal(over.status, 400);
    assert.match(over.message || '', /remaining refundable balance \(4000 of 10000/);
    assert.equal(refundCalls, 0, 'over-refund request must never reach Paystack');

    const accepted = await withSystemDb(() => requestRefund({ organizationId: orgId, invoiceId, amountMinor: 4000, reason: 'partial refund', idempotencyKey: 'k3' }));
    assert.equal(accepted.ok, true);
    assert.equal(accepted.status, 202);
    assert.equal(refundCalls, 1);

    // Same idempotency key: returns the original result and never calls Paystack again.
    const replay = await withSystemDb(() => requestRefund({ organizationId: orgId, invoiceId, amountMinor: 4000, reason: 'partial refund', idempotencyKey: 'k3' }));
    assert.equal(replay.ok, true);
    assert.equal(replay.status, 200);
    assert.equal(replay.adjustmentId, accepted.adjustmentId);
    assert.equal(refundCalls, 1, 'idempotent replay must not initiate a second provider refund');

    // Balance is now fully committed (4000 + 2000 + 4000).
    const exhausted = await withSystemDb(() => requestRefund({ organizationId: orgId, invoiceId, amountMinor: 1, reason: 'one more', idempotencyKey: 'k4' }));
    assert.equal(exhausted.ok, false);
    assert.equal(exhausted.status, 400);
    assert.match(exhausted.message || '', /already been fully refunded/);
    assert.equal(refundCalls, 1);

    const rows = await pool.query(`SELECT count(*)::text AS count, min(status) AS status, min(gateway_response) AS gr FROM billing_adjustments WHERE paystack_event_id = 'refundreq:k3'`);
    assert.equal(rows.rows[0]?.count, '1');
    assert.equal(rows.rows[0]?.status, 'pending');
    assert.equal(rows.rows[0]?.gr, 'REFUND-TEST-OK');
  } finally {
    globalThis.fetch = originalFetch;
    await pool.query(`DELETE FROM billing_adjustments WHERE organization_id = $1`, [orgId]).catch(() => undefined);
    await pool.query(`DELETE FROM invoices WHERE organization_id = $1`, [orgId]).catch(() => undefined);
    await pool.query(`DELETE FROM organizations WHERE id = $1`, [orgId]).catch(() => undefined);
    if (previousSecret === undefined) delete process.env['PAYSTACK_SECRET_KEY'];
    else process.env['PAYSTACK_SECRET_KEY'] = previousSecret;
  }
});

test('concurrent refund requests reserve the captured balance once', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_refund_race_${suffix}`;
  const invoiceId = `inv_test_refund_race_${suffix}`;
  const reference = `TSR-PAY-REFUNDRACE${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const previousSecret = process.env['PAYSTACK_SECRET_KEY'];
  process.env['PAYSTACK_SECRET_KEY'] = 'sk_test_local';
  const originalFetch = globalThis.fetch;
  let refundCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/refund')) {
      refundCalls += 1;
      // Keep the first request's provider call in flight so a second request
      // must account for its pending reservation rather than only prior events.
      await new Promise((resolve) => setTimeout(resolve, 50));
      return new Response(JSON.stringify({ status: true, data: { reference: 'REFUND-RACE-OK' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2)`, [orgId, `Refund race ${suffix}`]);
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, paystack_reference, is_demo)
       VALUES ($1, $2, $3, 100, 'USD', 10000, 'Pro', 'monthly', 'paid', 'test', 10000, 0, 10000, 0, $4, false)`,
      [invoiceId, orgId, `INV-TEST-REFUND-RACE-${suffix}`, reference],
    );

    const attempts = await Promise.all([
      withSystemDb(() => requestRefund({ organizationId: orgId, invoiceId, amountMinor: 6000, reason: 'first partial', idempotencyKey: 'race-a' })),
      withSystemDb(() => requestRefund({ organizationId: orgId, invoiceId, amountMinor: 6000, reason: 'second partial', idempotencyKey: 'race-b' })),
    ]);
    assert.equal(attempts.filter((result) => result.ok).length, 1, 'only one 6000 refund can fit in a 10000 captured payment');
    assert.equal(attempts.find((result) => !result.ok)?.status, 400);
    assert.equal(refundCalls, 1, 'the over-refund attempt must not reach the provider');

    const rows = await pool.query(`SELECT count(*)::text AS count, min(status) AS status FROM billing_adjustments WHERE organization_id = $1 AND kind = 'refund'`, [orgId]);
    assert.equal(rows.rows[0]?.count, '1');
    assert.equal(rows.rows[0]?.status, 'pending');
  } finally {
    globalThis.fetch = originalFetch;
    await pool.query(`DELETE FROM billing_adjustments WHERE organization_id = $1`, [orgId]).catch(() => undefined);
    await pool.query(`DELETE FROM invoices WHERE organization_id = $1`, [orgId]).catch(() => undefined);
    await pool.query(`DELETE FROM organizations WHERE id = $1`, [orgId]).catch(() => undefined);
    if (previousSecret === undefined) delete process.env['PAYSTACK_SECRET_KEY'];
    else process.env['PAYSTACK_SECRET_KEY'] = previousSecret;
  }
});

test('an unknown provider refund outcome stays reserved and is never retried', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_refund_timeout_${suffix}`;
  const invoiceId = `inv_test_refund_timeout_${suffix}`;
  const reference = `TSR-PAY-REFUNDTIMEOUT${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const previousSecret = process.env['PAYSTACK_SECRET_KEY'];
  process.env['PAYSTACK_SECRET_KEY'] = 'sk_test_local';
  const originalFetch = globalThis.fetch;
  let refundCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/refund')) {
      refundCalls += 1;
      throw new Error('provider timeout after request body was sent');
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2)`, [orgId, `Refund timeout ${suffix}`]);
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, paystack_reference, is_demo)
       VALUES ($1, $2, $3, 100, 'USD', 10000, 'Pro', 'monthly', 'paid', 'test', 10000, 0, 10000, 0, $4, false)`,
      [invoiceId, orgId, `INV-TEST-REFUND-TIMEOUT-${suffix}`, reference],
    );

    const first = await withSystemDb(() => requestRefund({ organizationId: orgId, invoiceId, amountMinor: 3000, reason: 'partial', idempotencyKey: 'timeout-1' }));
    assert.equal(first.ok, false);
    assert.equal(first.status, 502);
    assert.match(first.message || '', /outcome unknown/i);
    assert.equal(refundCalls, 1);

    const recorded = await pool.query(`SELECT status, gateway_response FROM billing_adjustments WHERE paystack_event_id = 'refundreq:timeout-1'`);
    assert.equal(recorded.rows[0]?.status, 'pending');
    assert.match(recorded.rows[0]?.gateway_response || '', /outcome unknown/i);

    const replay = await withSystemDb(() => requestRefund({ organizationId: orgId, invoiceId, amountMinor: 3000, reason: 'partial', idempotencyKey: 'timeout-1' }));
    assert.equal(replay.ok, false);
    assert.equal(replay.status, 409);
    assert.match(replay.message || '', /reconciliation/i);
    assert.equal(refundCalls, 1, 'a replay of an unknown outcome must not call the provider again');

    // The reservation still consumes refundable capacity while unresolved.
    const competing = await withSystemDb(() => requestRefund({ organizationId: orgId, invoiceId, amountMinor: 8000, reason: 'competing', idempotencyKey: 'timeout-2' }));
    assert.equal(competing.ok, false);
    assert.equal(competing.status, 400);
    assert.equal(refundCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    await pool.query(`DELETE FROM billing_adjustments WHERE organization_id = $1`, [orgId]).catch(() => undefined);
    await pool.query(`DELETE FROM invoices WHERE organization_id = $1`, [orgId]).catch(() => undefined);
    await pool.query(`DELETE FROM organizations WHERE id = $1`, [orgId]).catch(() => undefined);
    if (previousSecret === undefined) delete process.env['PAYSTACK_SECRET_KEY'];
    else process.env['PAYSTACK_SECRET_KEY'] = previousSecret;
  }
});

test('checkout verify settles a credit purchase once and never upgrades the plan (P0)', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_bv_credit_${suffix}`;
  const subId = `sub_test_bv_credit_${suffix}`;
  const pkgId = `pkg_test_bv_credit_${suffix}`;
  const entitlementId = `ent_test_bv_credit_${suffix}`;
  const txId = `ptx_test_bv_credit_${suffix}`;
  const reference = `TSR-CREDIT-PAY-TEST${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const eventId = `evt_test_bv_credit_${suffix}`;
  const snapshotCredits = 500;
  const amountMinor = 5000;
  const previousSecret = process.env['PAYSTACK_SECRET_KEY'];
  process.env['PAYSTACK_SECRET_KEY'] = 'sk_test_local';
  const restoreFetch = paystackFetchStub(amountMinor, 'USD');
  let server: Server | null = null;
  let webhookServer: Server | null = null;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $2, 'free')`, [orgId, `Billing verify credit ${suffix}`]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'free', 'Free', 'monthly', 'active', 0, 'USD', 1, 1)`,
      [subId, orgId],
    );
    await pool.query(`INSERT INTO entitlements (id, organization_id, feature_key, enabled) VALUES ($1, $2, 'billing.verify.regression', true)`, [entitlementId, orgId]);
    // Package is deactivated after purchase, and its current credits were edited
    // down. The paid transaction must still grant the snapshotted terms.
    await pool.query(
      `INSERT INTO credit_packages (id, name, credits, price_minor, currency, active, expires_in_days, sort_order)
       VALUES ($1, 'Verify Test Pack', 250, 5000, 'USD', false, 30, 0)`,
      [pkgId],
    );
    await pool.query(
      `INSERT INTO paystack_transactions (id, organization_id, reference, plan_key, billing_cycle, currency, amount_minor, amount_usd, addons, status, mode, metadata)
       VALUES ($1, $2, $3, 'credit', 'one_off', 'USD', $4, 50, $5::jsonb, 'initialized', 'live', $6::jsonb)`,
      [txId, orgId, reference, amountMinor, JSON.stringify([pkgId]), JSON.stringify({ credit_package_id: pkgId, credits: snapshotCredits, expiresInDays: 30, packageName: 'Verify Test Pack' })],
    );
    const before = await snapshotBillingState(orgId);

    const app = express();
    app.use((req, _res, next) => { (req as unknown as { actor: unknown }).actor = billingTestActor(orgId); next(); });
    app.use(tenantScope());
    app.use(express.json());
    app.use('/api/v1', createBillingRouter());
    const started = await listen(app);
    server = started.server;

    const verify = () => fetch(`${started.base}/api/v1/billing/checkout/verify`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reference }),
    });
    const first = await verify();
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as { verified?: boolean };
    assert.equal(firstBody.verified, true);

    const afterVerify = await snapshotBillingState(orgId);
    assert.deepEqual(afterVerify.subscription, before.subscription, 'verify must not rewrite the subscription');
    assert.deepEqual(afterVerify.organization, before.organization, 'verify must not change organization plan tier');
    assert.equal(afterVerify.entitlementCount, before.entitlementCount, 'verify must not change entitlements');
    assert.equal(Number(afterVerify.ledgerCount) - Number(before.ledgerCount), 2, 'credit purchase posts one balanced cash/deferred-revenue event');

    const txRow = await pool.query(`SELECT status FROM paystack_transactions WHERE id = $1`, [txId]);
    assert.equal(txRow.rows[0]?.status, 'success');
    const wallet = await pool.query(`SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1`, [orgId]);
    assert.equal(wallet.rows[0]?.purchased_balance, snapshotCredits, 'must grant the checkout snapshot, not the edited current package');
    const credits = await pool.query(`SELECT count(*)::text AS count FROM credit_transactions WHERE organization_id = $1 AND idempotency_key = $2`, [orgId, `credit-purchase:${reference}`]);
    assert.equal(credits.rows[0]?.count, '1');
    const schedule = await pool.query(
      `SELECT crs.total_credits::text AS credits, crs.total_deferred_minor::text AS deferred, crs.recognized_minor::text AS recognized
       FROM credit_recognition_schedules crs
       JOIN credit_transactions ct ON ct.id = crs.credit_transaction_id
       WHERE ct.organization_id = $1 AND ct.idempotency_key = $2`,
      [orgId, `credit-purchase:${reference}`],
    );
    assert.deepEqual(schedule.rows, [{ credits: String(snapshotCredits), deferred: String(amountMinor), recognized: '0' }], 'paid credit purchase must create a deferred recognition schedule');

    // Re-verify: terminal transaction, so no extra grant or ledger rows.
    const second = await verify();
    assert.equal(second.status, 200);
    const afterSecond = await snapshotBillingState(orgId);
    assert.equal(Number(afterSecond.ledgerCount) - Number(before.ledgerCount), 2);
    const creditsAgain = await pool.query(`SELECT count(*)::text AS count FROM credit_transactions WHERE organization_id = $1 AND idempotency_key = $2`, [orgId, `credit-purchase:${reference}`]);
    assert.equal(creditsAgain.rows[0]?.count, '1');

    // The charge.success webhook arriving AFTER verify must be idempotent too.
    const webhookApp = express();
    webhookApp.use((req, _res, next) => { (req as unknown as { actor: unknown }).actor = billingTestActor(orgId); next(); });
    webhookApp.use(tenantScope());
    webhookApp.post('/api/v1/paystack/webhook', express.raw({ type: 'application/json' }), createPaystackWebhookHandler());
    const webhookStarted = await listen(webhookApp);
    webhookServer = webhookStarted.server;
    const payload = JSON.stringify({
      event: 'charge.success',
      data: {
        id: eventId,
        reference,
        amount: amountMinor,
        currency: 'USD',
        channel: 'card',
        gateway_response: 'Successful',
        customer: { customer_code: 'CUS_verify_test' },
        authorization: { brand: 'Visa', last4: '4081', authorization_code: 'AUTH_verify_test', exp_month: 12, exp_year: 2030 },
        metadata: { organization_id: orgId, credit_package_id: pkgId, credits: snapshotCredits },
      },
    });
    const signature = crypto.createHmac('sha512', process.env['PAYSTACK_SECRET_KEY'] || '').update(payload).digest('hex');
    const webhookResponse = await fetch(`${webhookStarted.base}/api/v1/paystack/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-paystack-signature': signature },
      body: payload,
    });
    assert.equal(webhookResponse.status, 200);
    const webhookBody = (await webhookResponse.json()) as { received?: boolean; duplicate?: boolean };
    assert.equal(webhookBody.received, true);
    const creditsAfterWebhook = await pool.query(`SELECT count(*)::text AS count FROM credit_transactions WHERE organization_id = $1 AND idempotency_key = $2`, [orgId, `credit-purchase:${reference}`]);
    assert.equal(creditsAfterWebhook.rows[0]?.count, '1', 'webhook after verify must not grant twice');
    const afterWebhook = await snapshotBillingState(orgId);
    assert.equal(Number(afterWebhook.ledgerCount) - Number(before.ledgerCount), 2, 'webhook after verify must not double-post the ledger');
    assert.deepEqual(afterWebhook.subscription, before.subscription);

    // Defense in depth: the subscription activation service itself must refuse
    // a one-off credit transaction even if some caller bypasses verify routing.
    await assert.rejects(
      () => bypassScope(() => activateSubscriptionFromTransaction(txId, { actorLabel: 'regression-test' })),
      /not a subscription checkout/,
    );
    const afterDirect = await snapshotBillingState(orgId);
    assert.deepEqual(afterDirect.subscription, before.subscription);
    assert.deepEqual(afterDirect.organization, before.organization);
  } finally {
    restoreFetch();
    if (server) await close(server);
    if (webhookServer) await close(webhookServer);
    await cleanupBillingVerifyFixture(orgId, { creditPackageId: pkgId, marketplaceListingId: null });
    if (previousSecret === undefined) delete process.env['PAYSTACK_SECRET_KEY'];
    else process.env['PAYSTACK_SECRET_KEY'] = previousSecret;
  }
});

test('checkout verify settles a marketplace purchase once even if the listing is retired after checkout (P0)', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_bv_mkt_${suffix}`;
  const subId = `sub_test_bv_mkt_${suffix}`;
  const listingId = `listing_test_bv_mkt_${suffix}`;
  const entitlementId = `ent_test_bv_mkt_${suffix}`;
  const txId = `ptx_test_bv_mkt_${suffix}`;
  const reference = `TSR-MKT-PAY-TEST${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const eventId = `evt_test_bv_mkt_${suffix}`;
  const amountMinor = 2500;
  const previousSecret = process.env['PAYSTACK_SECRET_KEY'];
  process.env['PAYSTACK_SECRET_KEY'] = 'sk_test_local';
  const restoreFetch = paystackFetchStub(amountMinor, 'USD');
  let server: Server | null = null;
  let webhookServer: Server | null = null;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $2, 'free')`, [orgId, `Billing verify marketplace ${suffix}`]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'free', 'Free', 'monthly', 'active', 0, 'USD', 1, 1)`,
      [subId, orgId],
    );
    await pool.query(`INSERT INTO entitlements (id, organization_id, feature_key, enabled) VALUES ($1, $2, 'billing.verify.regression', true)`, [entitlementId, orgId]);
    // Listing is retired after the customer initialized checkout. The paid
    // transaction must still fulfil rather than fail forever.
    await pool.query(
      `INSERT INTO marketplace_listings (id, provider_key, name, description, pricing_model, price_minor, currency, status)
       VALUES ($1, 'verify_provider', 'Verify Listing', '', 'one_time', 2500, 'USD', 'retired')`,
      [listingId],
    );
    await pool.query(
      `INSERT INTO paystack_transactions (id, organization_id, reference, plan_key, billing_cycle, currency, amount_minor, amount_usd, addons, status, mode, metadata)
       VALUES ($1, $2, $3, 'marketplace', 'one_off', 'USD', $4, 25, $5::jsonb, 'initialized', 'live', $6::jsonb)`,
      [txId, orgId, reference, amountMinor, JSON.stringify([listingId]), JSON.stringify({ marketplace_listing_id: listingId })],
    );
    const before = await snapshotBillingState(orgId);

    const app = express();
    app.use((req, _res, next) => { (req as unknown as { actor: unknown }).actor = billingTestActor(orgId); next(); });
    app.use(tenantScope());
    app.use(express.json());
    app.use('/api/v1', createBillingRouter());
    const started = await listen(app);
    server = started.server;

    const verify = () => fetch(`${started.base}/api/v1/billing/checkout/verify`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reference }),
    });
    const first = await verify();
    assert.equal(first.status, 200);
    assert.equal(((await first.json()) as { verified?: boolean }).verified, true);

    const afterVerify = await snapshotBillingState(orgId);
    assert.deepEqual(afterVerify.subscription, before.subscription, 'verify must not rewrite the subscription');
    assert.deepEqual(afterVerify.organization, before.organization, 'verify must not change organization plan tier');
    assert.equal(afterVerify.entitlementCount, before.entitlementCount);
    assert.equal(Number(afterVerify.ledgerCount) - Number(before.ledgerCount), 2, 'marketplace purchase posts one balanced cash/revenue event');
    const purchases = await pool.query(`SELECT count(*)::text AS count, min(status) AS status FROM marketplace_purchases WHERE provider_reference = $1`, [reference]);
    assert.equal(purchases.rows[0]?.count, '1');
    assert.equal(purchases.rows[0]?.status, 'active');

    const second = await verify();
    assert.equal(second.status, 200);
    const purchasesAgain = await pool.query(`SELECT count(*)::text AS count FROM marketplace_purchases WHERE provider_reference = $1`, [reference]);
    assert.equal(purchasesAgain.rows[0]?.count, '1');
    const ledgerAgain = await snapshotBillingState(orgId);
    assert.equal(Number(ledgerAgain.ledgerCount) - Number(before.ledgerCount), 2);

    // Webhook arriving after verify: same idempotency guarantee.
    const webhookApp = express();
    webhookApp.use((req, _res, next) => { (req as unknown as { actor: unknown }).actor = billingTestActor(orgId); next(); });
    webhookApp.use(tenantScope());
    webhookApp.post('/api/v1/paystack/webhook', express.raw({ type: 'application/json' }), createPaystackWebhookHandler());
    const webhookStarted = await listen(webhookApp);
    webhookServer = webhookStarted.server;
    const payload = JSON.stringify({
      event: 'charge.success',
      data: {
        id: eventId,
        reference,
        amount: amountMinor,
        currency: 'USD',
        channel: 'card',
        gateway_response: 'Successful',
        customer: { customer_code: 'CUS_verify_test' },
        authorization: { brand: 'Visa', last4: '4081', authorization_code: 'AUTH_verify_test', exp_month: 12, exp_year: 2030 },
        metadata: { organization_id: orgId, marketplace_listing_id: listingId },
      },
    });
    const signature = crypto.createHmac('sha512', process.env['PAYSTACK_SECRET_KEY'] || '').update(payload).digest('hex');
    const webhookResponse = await fetch(`${webhookStarted.base}/api/v1/paystack/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-paystack-signature': signature },
      body: payload,
    });
    assert.equal(webhookResponse.status, 200);
    const purchasesAfterWebhook = await pool.query(`SELECT count(*)::text AS count FROM marketplace_purchases WHERE provider_reference = $1`, [reference]);
    assert.equal(purchasesAfterWebhook.rows[0]?.count, '1', 'webhook after verify must not create a second purchase');
    const afterWebhook = await snapshotBillingState(orgId);
    assert.equal(Number(afterWebhook.ledgerCount) - Number(before.ledgerCount), 2, 'webhook after verify must not double-post the ledger');
    assert.deepEqual(afterWebhook.subscription, before.subscription);

    await assert.rejects(
      () => bypassScope(() => activateSubscriptionFromTransaction(txId, { actorLabel: 'regression-test' })),
      /not a subscription checkout/,
    );
    const afterDirect = await snapshotBillingState(orgId);
    assert.deepEqual(afterDirect.subscription, before.subscription);
    assert.deepEqual(afterDirect.organization, before.organization);
  } finally {
    restoreFetch();
    if (server) await close(server);
    if (webhookServer) await close(webhookServer);
    await cleanupBillingVerifyFixture(orgId, { creditPackageId: null, marketplaceListingId: listingId });
    if (previousSecret === undefined) delete process.env['PAYSTACK_SECRET_KEY'];
    else process.env['PAYSTACK_SECRET_KEY'] = previousSecret;
  }
});

async function cleanupBillingVerifyFixture(orgId: string, ids: { creditPackageId: string | null; marketplaceListingId: string | null }): Promise<void> {
  for (const table of [
    'revenue_recognition_schedules',
    'credit_transactions',
    'credit_recognition_schedules',
    'financial_ledger_entries',
    'audit_events',
    'webhook_events',
    'notifications',
    'credit_wallets',
    'marketplace_purchases',
    'invoices',
    'paystack_transactions',
    'entitlements',
    'subscriptions',
  ]) {
    await pool.query(`DELETE FROM ${table} WHERE organization_id = $1`, [orgId]).catch(() => undefined);
  }
  await pool.query(`DELETE FROM organizations WHERE id = $1`, [orgId]).catch(() => undefined);
  if (ids.marketplaceListingId) await pool.query(`DELETE FROM marketplace_listings WHERE id = $1`, [ids.marketplaceListingId]).catch(() => undefined);
  if (ids.creditPackageId) await pool.query(`DELETE FROM credit_packages WHERE id = $1`, [ids.creditPackageId]).catch(() => undefined);
}
