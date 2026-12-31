import assert from 'node:assert/strict';
import test from 'node:test';
import { requestRefund } from './invoicing.ts';
import {
  REFUND_POLICY_CODE,
  REFUND_POLICY_ERROR,
  REFUND_POLICY_PATH,
  refundPolicyErrorBody,
} from '../../../domain/refundPolicy.ts';
import { initiatePaystackRefund } from '../paystack.ts';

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
