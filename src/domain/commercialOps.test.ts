import test from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORT_CATEGORIES, SUPPORT_PRIORITY_HOURS, supportSla } from './supportSla.ts';
import { parsePaystackPlanName, paystackPlanName } from '../server/services/paystack.ts';
import { INITIAL_HEALTH_ALERT_STATE, nextHealthAlertState } from './healthAlert.ts';
import { reconcilePaystackSettlements } from './financeReconciliation.ts';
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
