import assert from 'node:assert/strict';
import test from 'node:test';
import {
  effectiveSupportGrantStatus,
  evaluateSupportGrant,
  normalizeSupportAccessScope,
  resolveSupportAccessDuration,
  type SupportAccessGrant,
} from '../server/services/supportAccess.ts';

const baseGrant: Pick<
  SupportAccessGrant,
  'status' | 'expiresAt' | 'organizationId' | 'scope' | 'customerDecision' | 'emergency' | 'incidentRef'
> = {
  status: 'active',
  expiresAt: new Date('2027-01-01T12:00:00Z'),
  organizationId: 'org_target',
  scope: { mode: 'read' },
  customerDecision: null,
  emergency: false,
  incidentRef: null,
};

test('scope normalization defaults to read-only semantics and rejects invalid modes', () => {
  assert.deepEqual(normalizeSupportAccessScope({ mode: 'read' }), { ok: true, scope: { mode: 'read' } });
  assert.deepEqual(normalizeSupportAccessScope({ mode: 'write', resources: ['support_cases'] }), {
    ok: true,
    scope: { mode: 'write', resources: ['support_cases'] },
  });
  assert.equal(normalizeSupportAccessScope({ mode: 'admin' }).ok, false);
  assert.equal(normalizeSupportAccessScope({ mode: 'read', resources: ['x'.repeat(101)] }).ok, false);
  assert.equal(normalizeSupportAccessScope('read').ok, false);
});

test('duration windows: default 4h, max 24h, break-glass max 2h with incident reference', () => {
  assert.deepEqual(resolveSupportAccessDuration(undefined, false), { ok: true, hours: 4 });
  assert.deepEqual(resolveSupportAccessDuration(24, false), { ok: true, hours: 24 });
  assert.equal(resolveSupportAccessDuration(25, false).ok, false);
  assert.equal(resolveSupportAccessDuration(0, false).ok, false);
  assert.deepEqual(resolveSupportAccessDuration(undefined, true), { ok: true, hours: 2 });
  assert.equal(resolveSupportAccessDuration(3, true).ok, false);
  assert.equal(resolveSupportAccessDuration(1.5, false).ok, false);
});

test('grant evaluation: active read grant permits reads only', () => {
  const now = new Date('2027-01-01T11:00:00Z');
  assert.equal(evaluateSupportGrant(baseGrant, { organizationId: 'org_target', mode: 'read' }, now).ok, true);
  const write = evaluateSupportGrant(baseGrant, { organizationId: 'org_target', mode: 'write' }, now);
  assert.equal(write.ok, false);
  assert.equal(!write.ok && write.code, 'GRANT_SCOPE_INSUFFICIENT');
});

test('grant evaluation: write scope also permits reads', () => {
  const now = new Date('2027-01-01T11:00:00Z');
  const grant = { ...baseGrant, scope: { mode: 'write' as const } };
  assert.equal(evaluateSupportGrant(grant, { organizationId: 'org_target', mode: 'read' }, now).ok, true);
  assert.equal(evaluateSupportGrant(grant, { organizationId: 'org_target', mode: 'write' }, now).ok, true);
});

test('grant evaluation: grant cannot be reused across organizations', () => {
  const now = new Date('2027-01-01T11:00:00Z');
  const outcome = evaluateSupportGrant(baseGrant, { organizationId: 'org_other', mode: 'read' }, now);
  assert.equal(outcome.ok, false);
  assert.equal(!outcome.ok && outcome.code, 'GRANT_ORG_MISMATCH');
});

test('grant evaluation: expiry is enforced by expires_at even while status is active', () => {
  const now = new Date('2027-01-01T12:00:00Z');
  assert.equal(effectiveSupportGrantStatus(baseGrant, now), 'expired');
  const outcome = evaluateSupportGrant(baseGrant, { organizationId: 'org_target', mode: 'read' }, now);
  assert.equal(outcome.ok, false);
  assert.equal(!outcome.ok && outcome.code, 'GRANT_EXPIRED');
});

test('grant evaluation: revoked, denied, pending and customer-denied states fail closed', () => {
  const now = new Date('2027-01-01T11:00:00Z');
  for (const [status, code] of [
    ['revoked', 'GRANT_REVOKED'],
    ['denied', 'GRANT_DENIED'],
    ['pending', 'GRANT_NOT_ACTIVE'],
  ] as const) {
    const outcome = evaluateSupportGrant({ ...baseGrant, status }, { organizationId: 'org_target', mode: 'read' }, now);
    assert.equal(outcome.ok, false);
    assert.equal(!outcome.ok && outcome.code, code);
  }
  const customerDenied = evaluateSupportGrant({ ...baseGrant, customerDecision: 'denied' }, { organizationId: 'org_target', mode: 'read' }, now);
  assert.equal(customerDenied.ok, false);
  assert.equal(!customerDenied.ok && customerDenied.code, 'GRANT_CUSTOMER_DENIED');
});

test('emergency grants require an incident reference to evaluate as usable', () => {
  const now = new Date('2027-01-01T11:00:00Z');
  const withoutIncident = { ...baseGrant, emergency: true, incidentRef: null };
  const blocked = evaluateSupportGrant(withoutIncident, { organizationId: 'org_target', mode: 'read' }, now);
  assert.equal(blocked.ok, false);
  const withIncident = evaluateSupportGrant({ ...withoutIncident, incidentRef: 'INC-1' }, { organizationId: 'org_target', mode: 'read' }, now);
  assert.equal(withIncident.ok, true);
});
