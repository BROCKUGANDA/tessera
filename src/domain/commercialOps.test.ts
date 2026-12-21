import test from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORT_CATEGORIES, SUPPORT_PRIORITY_HOURS, supportSla } from './supportSla.ts';
import { parsePaystackPlanName, paystackPlanName } from '../server/services/paystack.ts';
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
