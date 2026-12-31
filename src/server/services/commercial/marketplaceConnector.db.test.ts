import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool, withSystemDb } from '../../../db/index.ts';
import {
  deliverPendingConnectorPurchases,
  registerMarketplaceConnectorAdapter,
  type ConnectorDeliveryContext,
} from './marketplaceConnector.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

async function cleanup(orgId: string, listingIds: string[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM marketplace_purchases WHERE organization_id = $1', [orgId]);
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    if (listingIds.length) await client.query('DELETE FROM marketplace_listings WHERE id = ANY($1::text[])', [listingIds]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

test('connector delivery claims, delivers idempotently, retries after failure, and skips unregistered adapters', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_connector_${suffix}`;
  const adapterKey = `test-connector-${suffix}`;
  const listingId = `listing_test_connector_${suffix}`;
  const unregisteredListingId = `listing_test_connector_unreg_${suffix}`;
  const purchaseId = `mp_test_connector_${suffix}`;
  const retryPurchaseId = `mp_test_connector_retry_${suffix}`;
  const unregisteredPurchaseId = `mp_test_connector_unreg_${suffix}`;
  const calls: ConnectorDeliveryContext[] = [];
  let failNextDelivery = false;
  registerMarketplaceConnectorAdapter({
    key: adapterKey,
    deliver: async (context) => {
      calls.push(context);
      if (failNextDelivery) throw new Error('provider boom');
      return { reference: `ext-${context.purchaseId}` };
    },
  });
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Connector test', 'free')`, [orgId]);
    await pool.query(
      `INSERT INTO marketplace_listings (id, provider_key, name, price_minor, currency, status, fulfilment_mode, fulfilment_adapter_key)
       VALUES ($1, 'crm_sync', 'CRM sync connector', 5000, 'USD', 'approved', 'connector', $2),
              ($3, 'unknown_sync', 'Unregistered connector', 5000, 'USD', 'approved', 'connector', $4)`,
      [listingId, adapterKey, unregisteredListingId, `unregistered-${suffix}`],
    );
    await pool.query(
      `INSERT INTO marketplace_purchases (id, organization_id, listing_id, status, provider_reference)
       VALUES ($1, $2, $3, 'active', $4), ($5, $2, $3, 'active', $6), ($7, $2, $8, 'active', $9)`,
      [purchaseId, orgId, listingId, `TSR-MKT-CONN-${suffix}`, retryPurchaseId, `TSR-MKT-CONN2-${suffix}`, unregisteredPurchaseId, unregisteredListingId, `TSR-MKT-CONN3-${suffix}`],
    );

    // First pass: every adapter call is forced to fail.
    failNextDelivery = true;
    const firstPass = await withSystemDb(() => deliverPendingConnectorPurchases({ limit: 50 }));
    assert.ok(firstPass.attempted >= 2);
    assert.equal(firstPass.delivered, 0, 'failing adapter delivers nothing');
    assert.ok(firstPass.failed >= 2);
    assert.ok(firstPass.skippedUnregistered >= 1, 'unregistered adapter key is skipped, left for manual delivery');
    const failedState = await pool.query(`SELECT fulfilment_status, fulfilment_attempts, fulfilment_last_error FROM marketplace_purchases WHERE id = $1`, [retryPurchaseId]);
    assert.equal(failedState.rows[0].fulfilment_status, 'unfulfilled');
    assert.equal(Number(failedState.rows[0].fulfilment_attempts), 1, 'failed attempt is counted before the adapter call');
    assert.match(String(failedState.rows[0].fulfilment_last_error), /provider boom/);
    const unregisteredState = await pool.query(`SELECT status, fulfilment_status, fulfilment_attempts FROM marketplace_purchases WHERE id = $1`, [unregisteredPurchaseId]);
    assert.deepEqual(unregisteredState.rows[0], { status: 'active', fulfilment_status: 'unfulfilled', fulfilment_attempts: 0 });

    failNextDelivery = false;
    const secondPass = await withSystemDb(() => deliverPendingConnectorPurchases({ limit: 50 }));
    assert.ok(secondPass.delivered >= 1);

    const delivered = await pool.query(
      `SELECT status, fulfilment_status, fulfilment_attempts, fulfilment_reference, fulfilment_last_error FROM marketplace_purchases WHERE id IN ($1, $2) ORDER BY id`,
      [purchaseId, retryPurchaseId],
    );
    for (const row of delivered.rows) {
      assert.equal(row.status, 'fulfilled');
      assert.equal(row.fulfilment_status, 'fulfilled');
      assert.equal(row.fulfilment_last_error, null);
      assert.ok(String(row.fulfilment_reference).startsWith(`connector:${adapterKey}:`));
    }
    const retried = delivered.rows.find((row) => String(row.fulfilment_reference).includes(retryPurchaseId)) ?? delivered.rows[0];
    assert.equal(Number(retried.fulfilment_attempts), 2, 'failed attempt + successful retry are both counted');
    // Every adapter call carried the purchase id as its stable idempotency key.
    assert.ok(calls.length >= 2);
    assert.ok(calls.every((call) => call.idempotencyKey === call.purchaseId));
    assert.ok(calls.some((call) => call.providerReference === `TSR-MKT-CONN-${suffix}`));

    const thirdPass = await withSystemDb(() => deliverPendingConnectorPurchases({ limit: 50 }));
    assert.equal(thirdPass.delivered, 0, 'fulfilled purchases are never redelivered');
  } finally {
    await cleanup(orgId, [listingId, unregisteredListingId]);
  }
});
