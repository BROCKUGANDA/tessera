import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { requestRefund } from './invoicing.ts';
import {
  REFUND_POLICY_ACK_LABEL,
  REFUND_POLICY_ACK_REQUIRED_CODE,
  REFUND_POLICY_ACK_REQUIRED_MESSAGE,
  REFUND_POLICY_CODE,
  REFUND_POLICY_ERROR,
  REFUND_POLICY_PATH,
  REFUND_POLICY_VERSION,
  refundPolicyAcknowledgementMetadata,
  refundPolicyErrorBody,
} from '../../../domain/refundPolicy.ts';
import { initiatePaystackRefund } from '../paystack.ts';
import { checkoutInitializeSchema, createBillingRouter } from '../../routes/billing.ts';
import { createCommercialAdminRouter } from '../../routes/commercialAdmin.ts';
import { pool } from '../../../db/index.ts';
import { tenantScope } from '../../../db/tenant.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('no-refund policy blocks app-initiated refunds before any provider call', async () => {
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = (async () => {
    providerCalls += 1;
    throw new Error('provider must not be called');
  }) as typeof fetch;
  try {
    const result = await requestRefund({
      organizationId: 'org_policy_test',
      invoiceId: 'inv_policy_test',
      amountMinor: 1000,
      reason: 'policy block test',
      idempotencyKey: 'policy-block-1',
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
    assert.equal(result.message, REFUND_POLICY_ERROR);
    assert.equal(providerCalls, 0, 'refund initiation must not reach Paystack');
    assert.match(REFUND_POLICY_ERROR, /non-refundable/i);
    assert.match(REFUND_POLICY_ERROR, /does not offer refunds/i);
    assert.deepEqual(refundPolicyErrorBody(), {
      error: REFUND_POLICY_ERROR,
      code: REFUND_POLICY_CODE,
      policyUrl: REFUND_POLICY_PATH,
    });

    const providerResult = await initiatePaystackRefund({
      reference: 'TST-POLICY-TEST',
      amountMinor: 100,
      reason: 'policy block test',
    });
    assert.equal(providerResult.ok, false);
    assert.equal(providerResult.message, REFUND_POLICY_ERROR);
    assert.equal(providerCalls, 0, 'Paystack refund helper must not issue an HTTP request');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('both refund endpoints return the no-refund policy error for a platform admin', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { actor: unknown }).actor = {
      userId: 'usr_policy_admin',
      email: 'policy-admin@example.test',
      displayName: 'Policy Admin',
      organizationId: 'org_policy_test',
      role: 'platform_admin',
      platformRole: 'platform_admin',
      isSandbox: false,
    };
    next();
  });
  app.use('/api/v1', createBillingRouter(), createCommercialAdminRouter());
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    for (const path of [
      '/api/v1/billing/invoices/inv_policy_test/refund',
      '/api/v1/platform/commercial/invoices/inv_policy_test/refund',
    ]) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'policy probe', idempotencyKey: 'policy-probe-1' }),
      });
      assert.equal(res.status, 403, path);
      assert.deepEqual(await res.json(), refundPolicyErrorBody(), path);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('refund policy acknowledgement constants match the checkout consent copy and metadata', () => {
  assert.equal(REFUND_POLICY_ACK_LABEL, 'I understand all payments are non-refundable');
  assert.equal(REFUND_POLICY_ACK_REQUIRED_CODE, 'REFUND_POLICY_ACK_REQUIRED');
  assert.match(REFUND_POLICY_ACK_REQUIRED_MESSAGE, /non-refundable/i);
  assert.ok(REFUND_POLICY_VERSION.length > 0);
  assert.deepEqual(refundPolicyAcknowledgementMetadata(new Date('2027-01-01T00:00:00.000Z')), {
    refundPolicyAcknowledged: true,
    refundPolicyAcknowledgedAt: '2027-01-01T00:00:00.000Z',
    refundPolicyVersion: REFUND_POLICY_VERSION,
  });
});

test('checkout initialize schema accepts only an explicit true refund-policy acknowledgement', () => {
  const payload = {
    planKey: 'professional',
    billingCycle: 'monthly',
    currency: 'USD',
    extraSeats: 0,
    addonKeys: [],
    channel: 'card',
  };
  const missing = checkoutInitializeSchema.safeParse(payload);
  assert.equal(missing.success, false);
  if (!missing.success) {
    const issue = missing.error.issues.find((entry) => entry.path[0] === 'refundPolicyAcknowledged');
    assert.ok(issue, 'missing acknowledgement must be reported on refundPolicyAcknowledged');
    assert.equal(issue.message, REFUND_POLICY_ACK_REQUIRED_MESSAGE);
  }
  for (const value of [false, null, 'true', 1, {}]) {
    assert.equal(
      checkoutInitializeSchema.safeParse({ ...payload, refundPolicyAcknowledged: value }).success,
      false,
      `acknowledgement ${JSON.stringify(value)} must be rejected`,
    );
  }
  const accepted = checkoutInitializeSchema.safeParse({ ...payload, refundPolicyAcknowledged: true });
  assert.equal(accepted.success, true);
  if (accepted.success) assert.equal(accepted.data.refundPolicyAcknowledged, true);
});

test('checkout initialize rejects missing, false and non-boolean acknowledgement for live and sandbox before provider work', async () => {
  let sandbox = false;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { actor: unknown }).actor = {
      userId: 'usr_ack_test',
      email: 'ack-test@example.test',
      displayName: 'Ack Test',
      organizationId: 'org_ack_test',
      role: 'org_admin',
      platformRole: 'user',
      isSandbox: sandbox,
      accountStatus: 'active',
    };
    next();
  });
  app.use('/api/v1', createBillingRouter());
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  const localOrigin = `http://127.0.0.1:${port}`;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.startsWith(localOrigin)) providerCalls += 1;
    return originalFetch(input, init);
  }) as typeof fetch;
  try {
    for (const mode of ['live', 'sandbox'] as const) {
      sandbox = mode === 'sandbox';
      for (const acknowledgement of [undefined, false, 'true'] as const) {
        const payload: Record<string, unknown> = {
          planKey: 'professional',
          billingCycle: 'monthly',
          currency: 'USD',
          extraSeats: 0,
          addonKeys: [],
          channel: 'card',
          legalName: 'Ack Test',
        };
        if (acknowledgement !== undefined) payload.refundPolicyAcknowledged = acknowledgement;
        const res = await fetch(`${localOrigin}/api/v1/billing/checkout/initialize`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        assert.equal(res.status, 400, `${mode} acknowledgement=${String(acknowledgement)}`);
        assert.deepEqual(await res.json(), {
          error: REFUND_POLICY_ACK_REQUIRED_MESSAGE,
          code: REFUND_POLICY_ACK_REQUIRED_CODE,
        });
      }
    }
    assert.equal(providerCalls, 0, 'rejected acknowledgement must never call Paystack');
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test(
  'checkout initialize records refund-policy acknowledgement metadata for an accepted sandbox checkout',
  { skip: !dbTestsEnabled },
  async () => {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const orgId = `org_ack_${suffix}`;
    const app = express();
    app.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = {
        userId: null,
        uid: 'checkout_ack_test',
        email: 'checkout-ack@example.test',
        displayName: 'Checkout Ack Test',
        organizationId: orgId,
        role: 'org_admin',
        platformRole: 'user',
        isSandbox: true,
        accountStatus: 'active',
      };
      next();
    });
    app.use(tenantScope());
    app.use(express.json());
    app.use('/api/v1', createBillingRouter());
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      await pool.query('INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2)', [
        orgId,
        `Ack test ${suffix}`,
      ]);
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/billing/checkout/initialize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': `ack-${suffix}` },
        body: JSON.stringify({
          planKey: 'professional',
          billingCycle: 'monthly',
          currency: 'USD',
          extraSeats: 0,
          addonKeys: [],
          channel: 'card',
          legalName: 'Checkout Ack Test',
          refundPolicyAcknowledged: true,
        }),
      });
      const text = await res.text();
      assert.equal(res.status, 201, text);
      const body = JSON.parse(text) as { mode?: string; reference?: string };
      assert.equal(body.mode, 'sandbox');
      assert.ok(body.reference?.startsWith('TSR-SBX-'), 'sandbox reference was not returned');

      const stored = await pool.query<{ metadata: Record<string, unknown> }>(
        'SELECT metadata FROM paystack_transactions WHERE reference = $1 AND organization_id = $2',
        [body.reference, orgId],
      );
      assert.equal(stored.rows.length, 1, 'accepted checkout transaction was not persisted');
      const metadata = stored.rows[0]?.metadata ?? {};
      assert.equal(metadata.refundPolicyAcknowledged, true);
      assert.equal(metadata.refundPolicyVersion, REFUND_POLICY_VERSION);
      assert.equal(typeof metadata.refundPolicyAcknowledgedAt, 'string');
      assert.equal(
        Number.isNaN(Date.parse(String(metadata.refundPolicyAcknowledgedAt))),
        false,
        'refundPolicyAcknowledgedAt must be an ISO timestamp',
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.query('DELETE FROM paystack_transactions WHERE organization_id = $1', [orgId]).catch(() => undefined);
      await pool.query('DELETE FROM organizations WHERE id = $1', [orgId]).catch(() => undefined);
    }
  },
);
