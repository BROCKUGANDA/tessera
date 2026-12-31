import test from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORT_CATEGORIES, SUPPORT_PRIORITY_HOURS, supportSla } from './supportSla.ts';
import { parsePaystackPlanName, paystackPlanName } from '../server/services/paystack.ts';
import { INITIAL_HEALTH_ALERT_STATE, nextHealthAlertState } from './healthAlert.ts';
import { reconcilePaystackSettlements } from './financeReconciliation.ts';
import { AI_MODEL_PRICES, DEFAULT_AI_MODEL, computeAiCostUsd } from './aiPricing.ts';
test('support SLA targets and breach detection', () => {
  assert.ok(SUPPORT_PRIORITY_HOURS.urgent < SUPPORT_PRIORITY_HOURS.high && SUPPORT_PRIORITY_HOURS.high < SUPPORT_PRIORITY_HOURS.normal && SUPPORT_PRIORITY_HOURS.normal < SUPPORT_PRIORITY_HOURS.low);
  const created = new Date('2026-01-01T00:00:00Z');
  const u = supportSla({ status: 'open', priority: 'urgent', category: 'security', createdAt: created }, new Date('2026-01-01T01:00:00Z'));
  assert.equal(u.targetHours, 4); assert.equal(u.breached, false); assert.equal(u.remainingHours, 3);
  assert.equal(supportSla({ status: 'open', priority: 'urgent', category: 'security', createdAt: created }, new Date('2026-01-01T05:00:00Z')).breached, true);
  assert.equal(supportSla({ status: 'resolved', priority: 'urgent', category: 'security', createdAt: created, updatedAt: new Date('2026-01-01T03:00:00Z') }, new Date('2026-01-02T00:00:00Z')).breached, false);
});
test('support categories include commercial taxonomy', () => {   const categories: readonly string[] = SUPPORT_CATEGORIES;
  for (const c of ['account_access','billing','agent_operation','discovery','introductions','consent_privacy','integrations','enterprise_admin','security','data_export_deletion']) assert.ok(categories.includes(c)); });
test('Paystack plan names round-trip', () => {
  const n = paystackPlanName({ organizationId: 'org_123', planKey: 'team', billingCycle: 'annual', totalSeats: 25, addonKeys: ['b','a'], currency: 'USD' });
  assert.ok(n.length <= 100); assert.deepEqual(parsePaystackPlanName(n), { organizationId: 'org_123', planKey: 'team', billingCycle: 'annual', totalSeats: 25 }); assert.equal(parsePaystackPlanName('bad'), null);
});
test('health alert state machine thresholds, cooldown, and recovery', () => {
  const options = { failureThreshold: 3, cooldownMs: 60_000 };
  let t = nextHealthAlertState(INITIAL_HEALTH_ALERT_STATE, false, 1_000, options);
  assert.equal(t.action, 'none');
  t = nextHealthAlertState(t.state, false, 2_000, options);
  assert.equal(t.action, 'none');
  t = nextHealthAlertState(t.state, false, 3_000, options);
  assert.equal(t.action, 'alert');
  assert.equal(t.state.alertActive, true);
  t = nextHealthAlertState(t.state, false, 4_000, options);
  assert.equal(t.action, 'none');
  t = nextHealthAlertState(t.state, false, 63_000, options);
  assert.equal(t.action, 'alert');
  t = nextHealthAlertState(t.state, true, 64_000, options);
  assert.equal(t.action, 'recovered');
  assert.equal(t.state.consecutiveFailures, 0);
  assert.equal(t.state.alertActive, false);
});
test('finance reconciliation detects amount, currency, and missing ledger mismatches', () => {
  const local = [
    { reference: 'ok', status: 'success', amountMinor: 1000, currency: 'USD' },
    { reference: 'amount', status: 'success', amountMinor: 1000, currency: 'USD' },
    { reference: 'currency', status: 'success', amountMinor: 1000, currency: 'USD' },
    { reference: 'local-only', status: 'success', amountMinor: 1000, currency: 'USD' },
    { reference: 'pending', status: 'initialized', amountMinor: 1000, currency: 'USD' },
  ];
  const remote = [
    { reference: 'ok', status: 'success', amountMinor: 1000, currency: 'USD' },
    { reference: 'amount', status: 'success', amountMinor: 900, currency: 'USD' },
    { reference: 'currency', status: 'success', amountMinor: 1000, currency: 'NGN' },
    { reference: 'remote-only', status: 'success', amountMinor: 1000, currency: 'USD' },
  ];
  const result = reconcilePaystackSettlements(local, remote);
  assert.equal(result.matched, 1);
  assert.equal(result.localSettled, 4);
  assert.equal(result.remoteSettled, 4);
  assert.equal(result.reconciled, false);
  assert.deepEqual(result.mismatches.map((m) => `${m.reference}:${m.type}`).sort(), [
    'amount:amount_mismatch',
    'currency:currency_mismatch',
    'local-only:missing_on_paystack',
    'remote-only:missing_in_ledger',
  ]);
});

test('finance reconciliation includes refunded local rows instead of flagging missing-in-ledger (R3-C-10)', () => {
  const result = reconcilePaystackSettlements(
    [{ reference: 'refunded-1', status: 'refunded', amountMinor: 1000, currency: 'USD' }],
    [{ reference: 'refunded-1', status: 'success', amountMinor: 1000, currency: 'USD' }],
  );
  assert.equal(result.localSettled, 1);
  assert.equal(result.remoteSettled, 1);
  assert.equal(result.matched, 1);
  assert.equal(result.reconciled, true);
});

test('finance reconciliation compares verified provider fees and flags missing fee evidence as unknown', () => {
  const base = { reference: 'pay', status: 'success', amountMinor: 10000, currency: 'USD' };
  const equal = reconcilePaystackSettlements(
    [{ ...base, feeMinor: 150 }],
    [{ ...base, feeMinor: 150 }],
  );
  assert.equal(equal.reconciled, true);
  assert.equal(equal.matched, 1);
  assert.equal(equal.feeComparable, 1);
  assert.equal(equal.feeUnknown, 0);

  const mismatch = reconcilePaystackSettlements(
    [{ ...base, feeMinor: 150 }],
    [{ ...base, feeMinor: 170 }],
  );
  assert.equal(mismatch.reconciled, false);
  assert.equal(mismatch.matched, 1, 'amount/currency still match even when fees differ');
  assert.deepEqual(mismatch.mismatches, [{ reference: 'pay', type: 'fee_mismatch', localFeeMinor: 150, remoteFeeMinor: 170 }]);

  const missingLocal = reconcilePaystackSettlements(
    [{ ...base, feeMinor: null }],
    [{ ...base, feeMinor: 170 }],
  );
  assert.equal(missingLocal.reconciled, false);
  assert.deepEqual(missingLocal.mismatches, [{ reference: 'pay', type: 'fee_evidence_missing', remoteFeeMinor: 170 }]);
  assert.equal(missingLocal.feeComparable, 0);
  assert.equal(missingLocal.feeUnknown, 1);

  const bothUnknown = reconcilePaystackSettlements([{ ...base }], [{ ...base }]);
  assert.equal(bothUnknown.reconciled, true, 'unknown fees are not treated as zero or as a proven mismatch');
  assert.equal(bothUnknown.feeComparable, 0);
  assert.equal(bothUnknown.feeUnknown, 1);
});

test('AI cost computation prices Gemini Helium input, cached input, output and thinking tokens', () => {
  assert.equal(AI_MODEL_PRICES[DEFAULT_AI_MODEL].inputPerMillionUsd, 1.5);
  assert.equal(AI_MODEL_PRICES[DEFAULT_AI_MODEL].cachedInputPerMillionUsd, 0.075);
  assert.equal(AI_MODEL_PRICES[DEFAULT_AI_MODEL].outputPerMillionUsd, 7.5);
  assert.equal(computeAiCostUsd('gemini-helium', { inputTokens: 1_000_000 }).costUsd, 1.5);
  assert.equal(computeAiCostUsd('gemini-helium', { inputTokens: 1_000_000, cachedTokens: 1_000_000 }).costUsd, 0.075);
  assert.equal(computeAiCostUsd('gemini-helium', { outputTokens: 1_000_000 }).costUsd, 7.5);
  // Thinking tokens are billed at the output rate.
  assert.equal(computeAiCostUsd('gemini-helium', { thoughtTokens: 1_000_000 }).costUsd, 7.5);
  // Cached tokens are carved out of input tokens at the cached rate.
  const mixed = computeAiCostUsd('gemini-helium', { inputTokens: 1_000_000, cachedTokens: 400_000, outputTokens: 100_000, thoughtTokens: 50_000 });
  assert.equal(mixed.cachedTokens, 400_000);
  assert.equal(mixed.costUsd, 2.055); // 600k*1.5/1M + 400k*0.075/1M + 150k*7.5/1M = 0.9 + 0.03 + 1.125
  // Cached tokens clamp to input tokens; invalid values become zero.
  const clamped = computeAiCostUsd('gemini-helium', { inputTokens: 100_000, cachedTokens: 500_000 });
  assert.equal(clamped.cachedTokens, 100_000);
  assert.equal(clamped.costUsd, 0.0075);
  const invalid = computeAiCostUsd('gemini-helium', { inputTokens: -5, cachedTokens: Number.NaN, outputTokens: -1, thoughtTokens: 0 });
  assert.deepEqual({ ...invalid }, { inputTokens: 0, cachedTokens: 0, outputTokens: 0, thoughtTokens: 0, costUsd: 0 });
  // Unknown models fall back to the default model's price table.
  assert.equal(computeAiCostUsd('unknown-model', { inputTokens: 1_000_000 }).costUsd, 1.5);
});
