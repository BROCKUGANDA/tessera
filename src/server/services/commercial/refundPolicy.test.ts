import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { requestRefund } from './invoicing.ts';
import {
  REFUND_POLICY_CODE,
  REFUND_POLICY_ERROR,
  REFUND_POLICY_PATH,
  refundPolicyErrorBody,
} from '../../../domain/refundPolicy.ts';
import { initiatePaystackRefund } from '../paystack.ts';
import { createBillingRouter } from '../../routes/billing.ts';
import { createCommercialAdminRouter } from '../../routes/commercialAdmin.ts';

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
