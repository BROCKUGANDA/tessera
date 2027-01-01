import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Client as PgClient } from 'pg';
import type { PaymentProvider } from '../src/server/services/commercial/paymentProvider.ts';

const base = (process.argv.find((arg) => arg.startsWith('--base='))?.slice(7) || process.env['COMMERCIAL_VERIFY_BASE'] || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const allowLive = process.argv.includes('--allow-live');
const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(base);
if (!local && !allowLive) {
  console.error(`Refusing non-local target ${base}. Pass --allow-live only after explicit owner approval.`);
  process.exit(2);
}

// The sandbox HTTP flows run for any target. Marketplace fixtures, signed webhook
// settlement, fee/ledger checks and auto top-up execution are local-only: the
// production sandbox is deliberately disabled and auto top-up skips demo orgs.
const localDbEnabled = local && process.env['COMMERCIAL_VERIFY_DB'] !== '0';
const runId = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
const VERIFY_LISTING_ID = 'listing_verify_entitlement';
const VERIFY_FEATURE_KEY = 'samlScim';
const VERIFY_PACKAGE_ID = 'pkg_verify_autotopup';
const VERIFY_PAYMENT_METHOD_ID = 'pm_verify_autotopup_demo';

interface TxRow {
  id: string;
  reference: string;
  amountMinor: number;
  currency: string;
  providerFeeMinor?: number | null;
  status: string;
  planKey?: string;
}
interface ListingRow {
  id: string;
  name: string;
  pricingModel: string;
  priceMinor: number;
  currency: string;
  status: string;
  fulfilmentMode: string;
  fulfilmentFeatureKey?: string | null;
}
interface PurchaseRow {
  id: string;
  status: string;
  fulfilmentStatus: string;
  entitlementId?: string | null;
  providerReference?: string | null;
}

async function call<T>(path: string, init: RequestInit = {}, token?: string): Promise<{ status: number; body: T }> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${base}${path}`, { ...init, headers });
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body: body as T };
}

async function openLocalDb(): Promise<PgClient> {
  const client = new PgClient({
    host: process.env['SQL_HOST'],
    port: Number(process.env['SQL_PORT'] || 5432),
    user: process.env['SQL_USER'],
    password: process.env['SQL_PASSWORD'],
    database: process.env['SQL_DB_NAME'],
  });
  await client.connect();
  return client;
}

async function prepareLocalFixtures(db: PgClient): Promise<void> {
  // Approved entitlement listing (demo org is on Network, which does not include samlScim).
  await db.query(
    `INSERT INTO marketplace_listings (id, provider_key, name, description, pricing_model, price_minor, currency, status, fulfilment_mode, fulfilment_feature_key)
     VALUES ($1, 'verify_provider', 'Verification entitlement listing', 'Local verification fixture', 'one_time', 1000, 'USD', 'approved', 'entitlement', $2)
     ON CONFLICT (id) DO UPDATE SET pricing_model = 'one_time', price_minor = 1000, currency = 'USD', status = 'approved', fulfilment_mode = 'entitlement', fulfilment_feature_key = EXCLUDED.fulfilment_feature_key`,
    [VERIFY_LISTING_ID, VERIFY_FEATURE_KEY],
  );
  // Credit package for the sandbox auto top-up settings round-trip.
  await db.query(
    `INSERT INTO credit_packages (id, name, credits, price_minor, currency, active, expires_in_days, sort_order)
     VALUES ($1, 'Verification top-up package', 50, 5000, 'USD', true, NULL, 999)
     ON CONFLICT (id) DO UPDATE SET credits = 50, price_minor = 5000, currency = 'USD', active = true`,
    [VERIFY_PACKAGE_ID],
  );
  // Reusable non-sandbox method for the demo org so the consent API can be exercised.
  await db.query(
    `INSERT INTO payment_methods (id, organization_id, provider, provider_method_ref, brand, last4, is_default, status)
     VALUES ($1, 'org_demo_meridian', 'paystack', $2, 'Visa', '4081', true, 'active')
     ON CONFLICT (id) DO UPDATE SET provider_method_ref = EXCLUDED.provider_method_ref, status = 'active', is_default = true`,
    [VERIFY_PAYMENT_METHOD_ID, `paystack:org_demo_meridian:AUTH_verify_${runId}`],
  );
}

async function sendSignedWebhook(payload: unknown): Promise<{ status: number; body: { received?: boolean; duplicate?: boolean; error?: string } }> {
  const secret = (process.env['PAYSTACK_SECRET_KEY'] || '').trim();
  if (!secret) throw new Error('PAYSTACK_SECRET_KEY is required to sign local sandbox webhooks.');
  const raw = JSON.stringify(payload);
  const signature = crypto.createHmac('sha512', secret).update(raw).digest('hex');
  const response = await fetch(`${base}/api/webhooks/paystack`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-paystack-signature': signature },
    body: raw,
  });
  const text = await response.text();
  let body: { received?: boolean; duplicate?: boolean; error?: string } = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { error: text.slice(0, 200) }; }
  return { status: response.status, body };
}

function assertWebhookSettled(result: { status: number; body: { received?: boolean; duplicate?: boolean; error?: string } }, label: string): void {
  assert.equal(result.status, 200, `${label} webhook failed (${result.status}): ${result.body.error || JSON.stringify(result.body)}`);
  assert.equal(result.body.received, true, `${label} webhook was not accepted`);
}

async function verifyMarketplace(token: string, db: PgClient | null): Promise<Record<string, unknown>> {
  const listings = await call<{ listings: ListingRow[] }>('/api/v1/billing/marketplace', {}, token);
  assert.equal(listings.status, 200, `marketplace listings failed (${listings.status}): ${JSON.stringify(listings.body)}`);
  const listing = listings.body.listings.find((row) => row.fulfilmentMode === 'entitlement' && row.pricingModel === 'one_time' && row.fulfilmentFeatureKey);
  assert.ok(listing, 'no approved one-time entitlement marketplace listing is available');
  const featureKey = listing.fulfilmentFeatureKey;
  assert.ok(featureKey, 'entitlement listing has no feature key');

  const checkout = await call<{ mode: string; reference: string }>(`/api/v1/billing/marketplace/listings/${listing.id}/checkout`, { method: 'POST' }, token);
  assert.equal(checkout.status, 201, `marketplace checkout failed (${checkout.status}): ${JSON.stringify(checkout.body)}`);
  assert.equal(checkout.body.mode, 'sandbox');
  const reference = checkout.body.reference;

  const complete = await call<{ ok?: boolean; purchase?: PurchaseRow; error?: string }>('/api/v1/billing/marketplace/purchases/sandbox-complete', {
    method: 'POST',
    body: JSON.stringify({ reference }),
  }, token);
  assert.equal(complete.status, 200, `sandbox marketplace completion failed (${complete.status}): ${complete.body.error || JSON.stringify(complete.body)}`);
  assert.equal(complete.body.ok, true);
  const purchase = complete.body.purchase;
  assert.ok(purchase, 'sandbox marketplace completion returned no purchase');
  assert.equal(purchase.status, 'fulfilled', 'marketplace purchase was not fulfilled');
  assert.equal(purchase.fulfilmentStatus, 'fulfilled', 'marketplace fulfilment_status is not fulfilled');
  assert.ok(purchase.entitlementId, 'fulfilled marketplace purchase has no entitlementId');

  const purchases = await call<{ purchases: PurchaseRow[] }>('/api/v1/billing/marketplace/purchases', {}, token);
  assert.equal(purchases.status, 200);
  const listedPurchase = purchases.body.purchases.find((row) => row.providerReference === reference);
  assert.equal(listedPurchase?.id, purchase.id, 'completed purchase is not visible in the purchase list');
  assert.equal(listedPurchase?.fulfilmentStatus, 'fulfilled');

  if (db) {
    const entitlement = await db.query('SELECT feature_key, enabled FROM entitlements WHERE id = $1', [purchase.entitlementId]);
    const row = entitlement.rows[0] as { feature_key?: string; enabled?: boolean } | undefined;
    assert.equal(row?.feature_key, featureKey, 'granted entitlement has the wrong feature key');
    assert.equal(row?.enabled, true, 'granted entitlement is not enabled');
  }

  // Replaying sandbox completion must be idempotent and must not grant a second entitlement.
  const replay = await call<{ ok?: boolean; purchase?: PurchaseRow; error?: string }>('/api/v1/billing/marketplace/purchases/sandbox-complete', {
    method: 'POST',
    body: JSON.stringify({ reference }),
  }, token);
  assert.equal(replay.status, 200, `sandbox marketplace replay failed (${replay.status}): ${replay.body.error || JSON.stringify(replay.body)}`);
  assert.equal(replay.body.purchase?.id, purchase.id, 'sandbox marketplace replay created a new purchase');
  assert.equal(replay.body.purchase?.status, 'fulfilled');
  assert.equal(replay.body.purchase?.fulfilmentStatus, 'fulfilled');
  assert.equal(replay.body.purchase?.entitlementId, purchase.entitlementId, 'sandbox marketplace replay changed the entitlement');
  const afterReplay = await call<{ purchases: PurchaseRow[] }>('/api/v1/billing/marketplace/purchases', {}, token);
  assert.equal(afterReplay.body.purchases.filter((row) => row.providerReference === reference).length, 1, 'replay created a duplicate marketplace purchase');
  if (db) {
    const grants = await db.query("SELECT count(*)::int AS count FROM entitlements WHERE organization_id = 'org_demo_meridian' AND id = $1", [purchase.entitlementId]);
    assert.equal(Number((grants.rows[0] as { count?: number } | undefined)?.count), 1, 'replay created a duplicate entitlement');
  }

  return { reference, purchaseId: purchase.id, entitlementId: purchase.entitlementId, featureKey, via: 'marketplace/purchases/sandbox-complete' };
}

async function verifyFeeCapture(token: string, db: PgClient | null): Promise<Record<string, unknown>> {
  const idempotencyKey = `verify-fee-${runId}`;
  const checkout = await call<{ mode: string; reference: string }>('/api/v1/billing/checkout/initialize', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ planKey: 'professional', billingCycle: 'monthly', currency: 'USD', extraSeats: 0, addonKeys: [], channel: 'card', legalName: 'Fee Verification', refundPolicyAcknowledged: true }),
  }, token);
  assert.equal(checkout.status, 201, `fee checkout failed (${checkout.status}): ${JSON.stringify(checkout.body)}`);
  assert.equal(checkout.body.mode, 'sandbox');
  const reference = checkout.body.reference;

  const before = await call<{ transaction: TxRow }>('/api/v1/billing/checkout/verify', { method: 'POST', body: JSON.stringify({ reference }) }, token);
  assert.equal(before.status, 200);
  const tx = before.body.transaction;
  assert.ok(tx, 'fee-checkout transaction is not readable before settlement');

  // Subscription-change proration can reduce the charge to the $1 minimum, so
  // derive a valid fee from the actual charge instead of assuming a large one.
  assert.ok(Number(tx.amountMinor) > 0, 'fee-checkout transaction has no payable amount');
  const feeMinor = Math.max(1, Math.min(250, Math.floor(Number(tx.amountMinor) / 10)));
  const payload = {
    event: 'charge.success',
    data: {
      id: `evt_verify_fee_${runId}`,
      reference,
      amount: tx.amountMinor,
      currency: tx.currency,
      status: 'success',
      fees: feeMinor,
      channel: 'card',
      gateway_response: 'Approved via verification webhook',
      metadata: { organization_id: 'org_demo_meridian' },
      customer: {},
      authorization: { brand: 'Visa', last4: '4081', exp_month: 12, exp_year: 2030, bank: 'Verification Bank' },
    },
  };
  const settled = await sendSignedWebhook(payload);
  assertWebhookSettled(settled, 'fee capture settlement');

  const after = await call<{ verified: boolean; transaction: TxRow; invoice?: { invoiceNumber?: string } | null }>(
    '/api/v1/billing/checkout/verify',
    { method: 'POST', body: JSON.stringify({ reference }) },
    token,
  );
  assert.equal(after.status, 200);
  assert.equal(after.body.verified, true, 'subscription was not settled by the webhook');
  assert.equal(Number(after.body.transaction?.providerFeeMinor), feeMinor, 'verified provider fee was not persisted on the transaction');

  if (db) {
    const row = await db.query('SELECT provider_fee_minor::int AS fee, status FROM paystack_transactions WHERE reference = $1', [reference]);
    const stored = row.rows[0] as { fee?: number | null; status?: string } | undefined;
    assert.equal(Number(stored?.fee), feeMinor, 'provider_fee_minor was not stored');
    assert.equal(stored?.status, 'success');
  }

  const replay = await sendSignedWebhook(payload);
  assertWebhookSettled(replay, 'fee capture replay');
  assert.equal(replay.body.duplicate, true, 'replayed fee webhook was not deduplicated');

  return { reference, feeMinor, invoice: after.body.invoice?.invoiceNumber ?? null };
}

async function verifyAutoTopupHttp(token: string, db: PgClient): Promise<Record<string, unknown>> {
  const before = await call<{ usableCredits: number; mandate: { enabled?: boolean } | null }>('/api/v1/billing/credits/auto-topup', {}, token);
  assert.equal(before.status, 200, `auto top-up settings failed (${before.status}): ${JSON.stringify(before.body)}`);
  assert.equal(typeof before.body.usableCredits, 'number');

  const enable = await call<{ mandate: { enabled: boolean; thresholdCredits: number; packageId: string }; error?: string }>('/api/v1/billing/credits/auto-topup', {
    method: 'PUT',
    body: JSON.stringify({
      enabled: true,
      packageId: VERIFY_PACKAGE_ID,
      paymentMethodId: VERIFY_PAYMENT_METHOD_ID,
      thresholdCredits: 10,
      monthlyMaxCharges: 2,
      monthlyMaxSpendMinor: 10000,
      contactEmail: 'verify-billing@example.test',
      consent: true,
    }),
  }, token);
  assert.equal(enable.status, 200, `auto top-up enable failed (${enable.status}): ${enable.body.error || JSON.stringify(enable.body)}`);
  assert.equal(enable.body.mandate.enabled, true);
  assert.equal(enable.body.mandate.packageId, VERIFY_PACKAGE_ID);

  const after = await call<{ mandate: { enabled: boolean } | null }>('/api/v1/billing/credits/auto-topup', {}, token);
  assert.equal(after.status, 200);
  assert.equal(after.body.mandate?.enabled, true, 'auto top-up mandate is not enabled after PUT');

  const disable = await call<{ mandate: { enabled: boolean }; error?: string }>('/api/v1/billing/credits/auto-topup', {
    method: 'PUT',
    body: JSON.stringify({ enabled: false, consent: false }),
  }, token);
  assert.equal(disable.status, 200, `auto top-up disable failed (${disable.status}): ${disable.body.error || JSON.stringify(disable.body)}`);
  assert.equal(disable.body.mandate.enabled, false);

  await db.query("DELETE FROM credit_auto_topup_mandates WHERE organization_id = 'org_demo_meridian'").catch(() => undefined);
  return { enabled: true, disabled: true, usableCredits: before.body.usableCredits };
}

async function verifyAutoTopupWorker(): Promise<Record<string, unknown>> {
  const { pool, withSystemDb } = await import('../src/db/index.ts');
  const { saveAutoTopupMandate, executeAutoTopupForOrganization, resolveAutoTopupAttempt } = await import('../src/server/services/commercial/autoTopup.ts');
  const suffix = runId;
  const orgId = `org_verify_topup_${suffix}`;
  const userId = `usr_verify_topup_${suffix}`;
  const packageId = `pkg_verify_topup_${suffix}`;
  const methodId = `pm_verify_topup_${suffix}`;
  let calls = 0;
  let mode: 'success' | 'unknown' = 'success';
  const provider = {
    async chargeStoredMethod() {
      calls += 1;
      return mode === 'success'
        ? { status: 'succeeded' as const }
        : { status: 'unknown' as const, message: 'Verification timeout after provider request' };
    },
  } as unknown as PaymentProvider;

  try {
    await pool.query(`INSERT INTO users (id, uid, email, display_name) VALUES ($1, $1, $2, 'Verification Top-up Admin')`, [userId, `verify-topup-${suffix}@example.test`]);
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Verification auto top-up', 'pro')`, [orgId]);
    await pool.query(
      `INSERT INTO credit_packages (id, name, credits, price_minor, currency, active, expires_in_days, sort_order)
       VALUES ($1, 'Verification top-up package', 50, 5000, 'USD', true, NULL, 1)`,
      [packageId],
    );
    await pool.query(
      `INSERT INTO payment_methods (id, organization_id, provider, provider_method_ref, brand, last4, is_default, status)
       VALUES ($1, $2, 'paystack', $3, 'Visa', '4081', true, 'active')`,
      [methodId, orgId, `paystack:${orgId}:AUTH_verify_${suffix}`],
    );
    const mandateBase = {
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
      () => withSystemDb(() => saveAutoTopupMandate({ ...mandateBase, consent: false })),
      /Explicit consent is required/,
      'enabling auto top-up without consent must fail',
    );
    await withSystemDb(() => saveAutoTopupMandate({ ...mandateBase, consent: true }));

    const first = await executeAutoTopupForOrganization(orgId, { provider, now: new Date('2026-12-31T10:00:00.000Z') });
    assert.equal(first.status, 'succeeded', `auto top-up charge failed: ${first.status}/${first.reason || ''}`);
    assert.equal(calls, 1);
    const walletAfterCharge = await pool.query('SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1', [orgId]);
    assert.equal(Number(walletAfterCharge.rows[0]?.purchased_balance), 50, 'successful top-up did not grant credits');
    const attempt = await pool.query('SELECT status, credits, amount_minor::text AS amount FROM credit_auto_topup_attempts WHERE organization_id = $1', [orgId]);
    assert.equal(attempt.rows[0]?.status, 'succeeded');
    assert.equal(attempt.rows[0]?.credits, 50);
    assert.equal(attempt.rows[0]?.amount, '5000');
    const ledger = await pool.query(
      "SELECT account, debit_minor::text AS debit, credit_minor::text AS credit FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'payment' ORDER BY account",
      [orgId],
    );
    assert.deepEqual(ledger.rows, [
      { account: 'cash', debit: '5000', credit: '0' },
      { account: 'deferred_revenue', debit: '0', credit: '5000' },
    ]);

    await pool.query('UPDATE credit_auto_topup_mandates SET threshold_credits = 100, monthly_max_charges = 2, monthly_max_spend_minor = 10000 WHERE organization_id = $1', [orgId]);
    mode = 'unknown';
    const unknown = await executeAutoTopupForOrganization(orgId, { provider, now: new Date('2026-12-31T10:06:00.000Z') });
    assert.equal(unknown.status, 'unknown', 'ambiguous provider outcome was not recorded as unknown');
    assert.equal(calls, 2);
    const walletAfterUnknown = await pool.query('SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1', [orgId]);
    assert.equal(Number(walletAfterUnknown.rows[0]?.purchased_balance), 50, 'unknown charge must not grant credits');
    const blocked = await executeAutoTopupForOrganization(orgId, { provider, now: new Date('2026-12-31T10:07:00.000Z') });
    assert.equal(blocked.status, 'skipped');
    assert.equal(blocked.reason, 'unresolved_attempt_exists', 'unresolved top-up must block another automatic charge');
    assert.equal(calls, 2);

    const unknownAttempt = await pool.query("SELECT id FROM credit_auto_topup_attempts WHERE organization_id = $1 AND status = 'unknown'", [orgId]);
    const resolved = await withSystemDb(() => resolveAutoTopupAttempt({
      attemptId: unknownAttempt.rows[0]?.id,
      action: 'confirm_succeeded',
      evidenceRef: `provider-ref-${suffix}`,
      note: 'Verified in provider dashboard',
      actorUserId: null,
      actorLabel: 'Verification',
    }));
    assert.equal(resolved.status, 'succeeded');
    const walletAfterResolve = await pool.query('SELECT purchased_balance FROM credit_wallets WHERE organization_id = $1', [orgId]);
    assert.equal(Number(walletAfterResolve.rows[0]?.purchased_balance), 100, 'confirmed unknown charge grants exactly its credits');
    assert.equal(calls, 2, 'resolving an unknown charge must not call the provider again');

    return { orgId, providerCalls: calls, finalCredits: 100, resolvedAttempt: resolved.id };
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
      await pool.end().catch(() => undefined);
    }
  }
}

async function main(): Promise<void> {
  const summary: Record<string, unknown> = { ok: true, base };
  let db: PgClient | null = null;
  try {
    if (localDbEnabled) {
      db = await openLocalDb();
      await prepareLocalFixtures(db);
    }

    const session = await call<{ token?: string; error?: string }>('/api/sandbox/session', {
      method: 'POST',
      body: JSON.stringify({ persona: 'org_admin', tenant: 'org_demo_meridian' }),
    });
    if (session.status !== 200 || !session.body.token) {
      throw new Error(`Sandbox session unavailable (${session.status}): ${session.body.error || 'no token'}`);
    }
    const token = session.body.token;

    const overview = await call<{ plans: Array<{ key: string }>; subscription: { planKey: string; status: string } | null }>('/api/v1/billing/overview', {}, token);
    assert.equal(overview.status, 200);
    const planKeys = overview.body.plans.map((p) => p.key);
    for (const required of ['free', 'professional', 'team', 'enterprise']) {
      assert.ok(planKeys.includes(required), `public catalog missing ${required}`);
    }

    const quote = await call<{ quote: { totalUsd: number; totalSeats: number; planKey: string } }>('/api/v1/billing/quote', {
      method: 'POST',
      body: JSON.stringify({ planKey: 'team', billingCycle: 'annual', currency: 'NGN', extraSeats: 1, addonKeys: ['a2a_relay'] }),
    }, token);
    assert.equal(quote.status, 200);
    assert.ok(quote.body.quote.totalUsd > 0);
    assert.equal(quote.body.quote.totalSeats, 16);

    const idempotencyKey = `verify-commercial-${Date.now()}`;
    const checkoutPayload = { planKey: 'team', billingCycle: 'annual', currency: 'USD', extraSeats: 0, addonKeys: [], channel: 'card', legalName: 'Verification Workspace', refundPolicyAcknowledged: true };
    const checkout = await call<{ mode: string; reference: string; error?: string }>('/api/v1/billing/checkout/initialize', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(checkoutPayload),
    }, token);
    assert.equal(checkout.status, 201, checkout.body.error || 'sandbox checkout failed');
    assert.equal(checkout.body.mode, 'sandbox');
    assert.ok(checkout.body.reference.startsWith('TSR-SBX-'));

    const replay = await call<{ reference: string; idempotent?: boolean }>('/api/v1/billing/checkout/initialize', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(checkoutPayload),
    }, token);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.reference, checkout.body.reference);
    assert.equal(replay.body.idempotent, true);

    const complete = await call<{ invoice?: { invoiceNumber: string } }>('/api/v1/billing/checkout/sandbox-complete', {
      method: 'POST',
      body: JSON.stringify({ reference: checkout.body.reference }),
    }, token);
    assert.ok(complete.status === 200 || complete.status === 201, `sandbox completion failed: ${complete.status}`);
    summary.reference = checkout.body.reference;
    summary.invoice = complete.body.invoice?.invoiceNumber ?? null;

    const credits = await call<{ wallet: { totalBalance: number }; packages: unknown[] }>('/api/v1/billing/credits', {}, token);
    assert.equal(credits.status, 200);
    assert.equal(typeof credits.body.wallet.totalBalance, 'number');

    const invoices = await call<{ invoices: Array<{ invoiceNumber: string }> }>('/api/v1/billing/invoices', {}, token);
    assert.equal(invoices.status, 200);
    assert.ok(invoices.body.invoices.length > 0);

    const cancel = await call<{ subscription: { cancelAtPeriodEnd: boolean } }>('/api/v1/billing/subscription/cancel', {
      method: 'POST',
      body: JSON.stringify({ reason: 'verification run' }),
    }, token);
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.subscription.cancelAtPeriodEnd, true);

    const resume = await call<{ subscription: { cancelAtPeriodEnd: boolean } }>('/api/v1/billing/subscription/resume', { method: 'POST' }, token);
    assert.equal(resume.status, 200);
    assert.equal(resume.body.subscription.cancelAtPeriodEnd, false);

    if (local) {
      if (db) {
        summary.marketplace = await verifyMarketplace(token, db);
        summary.feeCapture = await verifyFeeCapture(token, db);
        summary.autoTopupHttp = await verifyAutoTopupHttp(token, db);
        summary.autoTopupWorker = await verifyAutoTopupWorker();
      } else {
        summary.skipped = 'Extended phases skipped because COMMERCIAL_VERIFY_DB=0.';
      }
    } else {
      summary.skipped = ['marketplace fulfilment', 'fee capture', 'auto top-up (local sandbox only; production sandbox is disabled)'];
    }

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    if (db) await db.end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('Commercial verification failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
