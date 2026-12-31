import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import { db, pool, withSystemDb } from '../../../db/index.ts';
import { tenantScope } from '../../../db/tenant.ts';
import { fulfilMarketplacePurchaseInTransaction, revokeMarketplaceEntitlementInTransaction } from './marketplaceFulfilment.ts';
import { resolveEntitlements } from './entitlements.ts';
import { createBillingRouter, createPaystackWebhookHandler } from '../../routes/billing.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

async function cleanup(orgId: string, listingIds: string[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE financial_ledger_entries DISABLE TRIGGER trg_financial_ledger_immutable');
    for (const table of ['webhook_events', 'audit_events', 'security_events', 'notifications', 'financial_ledger_entries', 'marketplace_purchases', 'entitlements', 'subscriptions']) {
      await client.query(`DELETE FROM ${table} WHERE organization_id = $1`, [orgId]);
    }
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    if (listingIds.length) await client.query(`DELETE FROM marketplace_listings WHERE id = ANY($1::text[])`, [listingIds]);
    await client.query('ALTER TABLE financial_ledger_entries ENABLE TRIGGER trg_financial_ledger_immutable');
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

test('marketplace entitlement fulfilment is idempotent, manual listings remain awaiting delivery, and revocation wins', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_mkt_fulfil_${suffix}`;
  const subId = `sub_test_mkt_fulfil_${suffix}`;
  const autoListingId = `listing_test_mkt_auto_${suffix}`;
  const manualListingId = `listing_test_mkt_manual_${suffix}`;
  const invalidListingId = `listing_test_mkt_invalid_${suffix}`;
  const autoPurchaseId = `mp_test_mkt_auto_${suffix}`;
  const manualPurchaseId = `mp_test_mkt_manual_${suffix}`;
  const invalidPurchaseId = `mp_test_mkt_invalid_${suffix}`;
  const listingIds = [autoListingId, manualListingId, invalidListingId];
  let server: Server | null = null;
  const previousSecret = process.env['PAYSTACK_SECRET_KEY'];
  const previousWebhookSecret = process.env['PAYSTACK_WEBHOOK_SECRET'];
  process.env['PAYSTACK_SECRET_KEY'] = 'sk_test_local';
  delete process.env['PAYSTACK_WEBHOOK_SECRET'];
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $2, 'free')`, [orgId, `Marketplace fulfilment ${suffix}`]);
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'free', 'Free', 'monthly', 'active', 0, 'USD', 1, 1)`,
      [subId, orgId],
    );
    await pool.query(
      `INSERT INTO marketplace_listings (id, provider_key, name, price_minor, currency, status, fulfilment_mode, fulfilment_feature_key) VALUES
       ($1, 'auto_provider', 'Automatic connector', 1000, 'USD', 'approved', 'entitlement', 'apiKeysWebhooks'),
       ($2, 'manual_provider', 'Manual connector', 1000, 'USD', 'approved', 'manual', NULL),
       ($3, 'legacy_bad', 'Legacy invalid listing', 1000, 'USD', 'approved', 'entitlement', 'not_a_plan_feature')`,
      [autoListingId, manualListingId, invalidListingId],
    );
    await pool.query(
      `INSERT INTO marketplace_purchases (id, organization_id, listing_id, status, provider_reference) VALUES
       ($1, $2, $3, 'active', $4), ($5, $2, $6, 'active', $7), ($8, $2, $9, 'active', $10)`,
      [autoPurchaseId, orgId, autoListingId, `mkt-auto-${suffix}`, manualPurchaseId, manualListingId, `mkt-manual-${suffix}`, invalidPurchaseId, invalidListingId, `mkt-invalid-${suffix}`],
    );

    const app = express();
    app.use((req, _res, next) => { (req as unknown as { actor: unknown }).actor = { organizationId: orgId, platformRole: 'user', role: 'member', isSandbox: false }; next(); });
    app.use(tenantScope());
    app.get('/api/test/entitlements', async (_req, res) => { res.json(await resolveEntitlements(orgId)); });
    app.post('/api/v1/paystack/webhook', express.raw({ type: 'application/json' }), createPaystackWebhookHandler());
    const started = await new Promise<{ server: Server; base: string }>((resolve) => {
      const httpServer = app.listen(0, '127.0.0.1');
      httpServer.once('listening', () => {
        const { port } = httpServer.address() as AddressInfo;
        resolve({ server: httpServer, base: `http://127.0.0.1:${port}` });
      });
    });
    server = started.server;
    const entitlementsNow = async () => {
      const response = await fetch(`${started.base}/api/test/entitlements`);
      assert.equal(response.status, 200);
      return response.json() as Promise<Awaited<ReturnType<typeof resolveEntitlements>>>;
    };

    const before = await entitlementsNow();
    assert.equal(before?.features['apiKeysWebhooks']?.enabled, false, 'the free plan does not include this feature');
    const granted = await withSystemDb(() => db.transaction((tx) => fulfilMarketplacePurchaseInTransaction(tx, autoPurchaseId)));
    assert.equal(granted.fulfilled, true);
    assert.equal(granted.entitlementId, `ent_mkt_${autoPurchaseId}`);
    const afterGrant = await pool.query(
      `SELECT status, fulfilment_status, entitlement_id, fulfilled_at FROM marketplace_purchases WHERE id = $1`,
      [autoPurchaseId],
    );
    assert.equal(afterGrant.rows[0]?.status, 'fulfilled');
    assert.equal(afterGrant.rows[0]?.fulfilment_status, 'fulfilled');
    assert.equal(afterGrant.rows[0]?.entitlement_id, `ent_mkt_${autoPurchaseId}`);
    assert.ok(afterGrant.rows[0]?.fulfilled_at);
    const withFeature = await entitlementsNow();
    assert.equal(withFeature?.features['apiKeysWebhooks']?.enabled, true, 'the paid feature grant must override the free plan');
    const replay = await withSystemDb(() => db.transaction((tx) => fulfilMarketplacePurchaseInTransaction(tx, autoPurchaseId)));
    assert.equal(replay.fulfilled, true);
    const grantRows = await pool.query(`SELECT count(*)::text AS count FROM entitlements WHERE organization_id = $1 AND feature_key = 'apiKeysWebhooks'`, [orgId]);
    assert.equal(grantRows.rows[0]?.count, '1', 'retrying fulfilment must not create a second grant');

    const manual = await withSystemDb(() => db.transaction((tx) => fulfilMarketplacePurchaseInTransaction(tx, manualPurchaseId)));
    assert.equal(manual.fulfilled, false);
    assert.equal(manual.reason, 'manual_fulfilment');
    const manualState = await pool.query(`SELECT status, fulfilment_status FROM marketplace_purchases WHERE id = $1`, [manualPurchaseId]);
    assert.deepEqual(manualState.rows[0], { status: 'active', fulfilment_status: 'unfulfilled' });

    const invalid = await withSystemDb(() => db.transaction((tx) => fulfilMarketplacePurchaseInTransaction(tx, invalidPurchaseId)));
    assert.equal(invalid.fulfilled, false);
    assert.equal(invalid.reason, 'invalid_feature');
    const invalidGrants = await pool.query(`SELECT count(*)::text AS count FROM entitlements WHERE organization_id = $1 AND feature_key = 'not_a_plan_feature'`, [orgId]);
    assert.equal(invalidGrants.rows[0]?.count, '0');

    await withSystemDb(() => db.transaction(async (tx) => {
      const revoked = await revokeMarketplaceEntitlementInTransaction(tx, autoPurchaseId);
      assert.equal(revoked, true);
    }));
    const revokedGrant = await pool.query(`SELECT enabled, effective_to FROM entitlements WHERE id = $1`, [`ent_mkt_${autoPurchaseId}`]);
    assert.equal(revokedGrant.rows[0]?.enabled, false);
    assert.ok(revokedGrant.rows[0]?.effective_to);

    // Verify override order independently of effective_to filtering: the newest
    // row for a feature must win, so an older grant cannot outlive a revocation.
    const feature = 'complianceWorkbench';
    const olderId = `ent_test_order_old_${suffix}`;
    const newerId = `ent_test_order_new_${suffix}`;
    await pool.query(
      `INSERT INTO entitlements (id, organization_id, feature_key, enabled, source, reason, effective_from, created_at) VALUES
       ($1, $3, $4, true, 'admin', 'older grant', now() - interval '2 hours', now() - interval '2 hours'),
       ($2, $3, $4, false, 'admin', 'newer revocation', now() - interval '1 hour', now() - interval '1 hour')`,
      [olderId, newerId, orgId, feature],
    );
    const afterRevocation = await entitlementsNow();
    assert.equal(afterRevocation?.features[feature]?.enabled, false, 'the newer disable must take precedence over an older grant');

    // The same automatic grant must occur through signed settlement, not only
    // when the fulfilment helper is invoked directly.
    const webhookReference = `TSR-MKT-PAY-TEST${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    await pool.query(
      `INSERT INTO paystack_transactions (id, organization_id, reference, plan_key, billing_cycle, currency, amount_minor, amount_usd, addons, status, mode, metadata)
       VALUES ($1, $2, $3, 'marketplace', 'one_off', 'USD', 1000, 10, $4::jsonb, 'initialized', 'live', '{}'::jsonb)`,
      [`ptx_test_mkt_webhook_${suffix}`, orgId, webhookReference, JSON.stringify([autoListingId])],
    );
    const webhookPayload = JSON.stringify({
      event: 'charge.success',
      data: {
        id: `evt_mkt_auto_${suffix}`,
        reference: webhookReference,
        amount: 1000,
        currency: 'USD',
        channel: 'card',
        gateway_response: 'Successful',
        fees: 100,
        metadata: { organization_id: orgId, marketplace_listing_id: autoListingId },
      },
    });
    const webhookSignature = crypto.createHmac('sha512', process.env['PAYSTACK_SECRET_KEY'] || '').update(webhookPayload).digest('hex');
    const webhookResponse = await fetch(`${started.base}/api/v1/paystack/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-paystack-signature': webhookSignature },
      body: webhookPayload,
    });
    assert.equal(webhookResponse.status, 200);
    const settledPurchase = await pool.query(
      `SELECT status, fulfilment_status, entitlement_id FROM marketplace_purchases WHERE provider_reference = $1`,
      [webhookReference],
    );
    assert.equal(settledPurchase.rows[0]?.status, 'fulfilled', 'verified payment must provision an automatic listing');
    assert.equal(settledPurchase.rows[0]?.fulfilment_status, 'fulfilled');
    assert.ok(settledPurchase.rows[0]?.entitlement_id);
    const webhookEntitlement = await pool.query(`SELECT enabled, feature_key FROM entitlements WHERE id = $1`, [settledPurchase.rows[0]?.entitlement_id]);
    assert.deepEqual(webhookEntitlement.rows[0], { enabled: true, feature_key: 'apiKeysWebhooks' });
    const feeJournal = await pool.query(
      `SELECT account, debit_minor::text AS debit, credit_minor::text AS credit
       FROM financial_ledger_entries WHERE organization_id = $1 AND reference_type = 'payment_fee' ORDER BY account`,
      [orgId],
    );
    assert.deepEqual(feeJournal.rows, [
      { account: 'cash', debit: '0', credit: '100' },
      { account: 'provider_fees', debit: '100', credit: '0' },
    ]);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await cleanup(orgId, listingIds);
    if (previousSecret === undefined) delete process.env['PAYSTACK_SECRET_KEY'];
    else process.env['PAYSTACK_SECRET_KEY'] = previousSecret;
    if (previousWebhookSecret === undefined) delete process.env['PAYSTACK_WEBHOOK_SECRET'];
    else process.env['PAYSTACK_WEBHOOK_SECRET'] = previousWebhookSecret;
  }
});

test('sandbox marketplace completion fulfils an entitlement purchase idempotently', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const orgId = `org_test_mkt_sandbox_${suffix}`;
  const userId = `usr_test_mkt_sandbox_${suffix}`;
  const listingId = `listing_test_mkt_sandbox_${suffix}`;
  let server: Server | null = null;
  try {
    await pool.query(
      `INSERT INTO organizations (id, slug, name, plan_tier, is_demo) VALUES ($1, $1, $2, 'free', true)`,
      [orgId, `Sandbox marketplace ${suffix}`],
    );
    await pool.query(
      `INSERT INTO users (id, uid, email, display_name) VALUES ($1, $1, $2, 'Sandbox Marketplace Admin')`,
      [userId, `sandbox-mkt-${suffix}@example.test`],
    );
    await pool.query(
      `INSERT INTO marketplace_listings (id, provider_key, name, price_minor, currency, status, fulfilment_mode, fulfilment_feature_key)
       VALUES ($1, 'sandbox_verify', 'Sandbox entitlement listing', 1000, 'USD', 'approved', 'entitlement', 'apiKeysWebhooks')`,
      [listingId],
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = {
        organizationId: orgId,
        userId,
        displayName: 'Sandbox Marketplace Admin',
        email: `sandbox-mkt-${suffix}@example.test`,
        role: 'org_admin',
        platformRole: 'user',
        isSandbox: true,
      };
      next();
    });
    app.use(tenantScope());
    app.use('/api/v1', createBillingRouter());
    const started = await new Promise<{ server: Server; base: string }>((resolve) => {
      const httpServer = app.listen(0, '127.0.0.1');
      httpServer.once('listening', () => {
        const { port } = httpServer.address() as AddressInfo;
        resolve({ server: httpServer, base: `http://127.0.0.1:${port}` });
      });
    });
    server = started.server;

    const checkout = await fetch(`${started.base}/api/v1/billing/marketplace/listings/${listingId}/checkout`, { method: 'POST' });
    const checkoutText = await checkout.text();
    assert.equal(checkout.status, 201, `sandbox marketplace checkout failed: ${checkout.status} ${checkoutText}`);
    const { reference } = JSON.parse(checkoutText) as { reference: string };

    const complete = await fetch(`${started.base}/api/v1/billing/marketplace/purchases/sandbox-complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reference }),
    });
    const completeText = await complete.text();
    assert.equal(complete.status, 200, `sandbox marketplace completion failed: ${complete.status} ${completeText}`);
    const completed = JSON.parse(completeText) as {
      ok: boolean;
      purchase: { id: string; status: string; fulfilmentStatus: string; entitlementId?: string | null };
    };
    assert.equal(completed.ok, true);
    assert.equal(completed.purchase.status, 'fulfilled');
    assert.equal(completed.purchase.fulfilmentStatus, 'fulfilled');
    assert.ok(completed.purchase.entitlementId);
    const entitlement = await pool.query('SELECT feature_key, enabled FROM entitlements WHERE id = $1', [completed.purchase.entitlementId]);
    assert.deepEqual(entitlement.rows[0], { feature_key: 'apiKeysWebhooks', enabled: true });

    const replay = await fetch(`${started.base}/api/v1/billing/marketplace/purchases/sandbox-complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reference }),
    });
    assert.equal(replay.status, 200);
    const replayed = (await replay.json()) as typeof completed;
    assert.equal(replayed.purchase.id, completed.purchase.id);
    assert.equal(replayed.purchase.status, 'fulfilled');
    assert.equal(replayed.purchase.entitlementId, completed.purchase.entitlementId);
    const grants = await pool.query(
      'SELECT count(*)::int AS count FROM entitlements WHERE organization_id = $1 AND feature_key = $2',
      [orgId, 'apiKeysWebhooks'],
    );
    assert.equal(grants.rows[0]?.count, 1, 'replaying sandbox completion must not grant a second entitlement');
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await cleanup(orgId, [listingId]);
  }
});
