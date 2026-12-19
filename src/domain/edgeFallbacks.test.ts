
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyProposalAmendment,
  amendmentInvalidatesPriorApprovals,
  blockedEntityDecision,
  consentStillValid,
  resolveIntroductionStatus,
  humanApprovalGate,
  taskBudgetGate,
  tenantGate,
  tenantLocked,
  planBulkImport,
  type BlockablePerson,
} from './edgeFallbacks.ts';
import type { ParticipantRecord } from './introductionStateMachine.ts';

function participant(overrides: Partial<ParticipantRecord> = {}): ParticipantRecord {
  const base: ParticipantRecord = {
    id: 'p1',
    role: 'requester',
    userId: 'u1',
    displayName: 'A',
    title: 'T',
    organizationName: 'O',
    email: 'a@example.com',
    anonymizedLabel: 'lab',
    approvalStatus: 'pending',
    approvedVersion: null,
    contactShared: false,
    feedbackRating: null,
    feedbackNote: null,
    respondedAt: null,
  };
  return { ...base, ...overrides };
}

test('amendment bumps version and invalidates prior approvals (proposal changes after approval)', () => {
  const parts = [
    participant({ id: 'req', role: 'requester', approvalStatus: 'approved', approvedVersion: 1, respondedAt: new Date() }),
    participant({ id: 'cnt', role: 'counterparty', approvalStatus: 'approved', approvedVersion: 1, respondedAt: new Date() }),
  ];
  const target = {
    id: 'intro_x',
    state: 'awaiting_participant_approvals' as const,
    version: 1,
    requiresConnector: false,
    expiresAt: new Date(Date.now() + 86400_000),
    participants: parts,
  };
  const r = applyProposalAmendment(target);
  assert.equal(r.ok, true);
  assert.equal(r.nextVersion, 2);
  assert.equal(r.nextState, 'awaiting_participant_approvals');
  assert.ok(r.resetParticipants);
  for (const p of r.resetParticipants!) {
    assert.equal(p.approvalStatus, 'pending');
    assert.equal(p.approvedVersion, null);
    assert.equal(p.respondedAt, null);
  }
  assert.equal(amendmentInvalidatesPriorApprovals(r.resetParticipants!, 1), true);
});

test('amendment refuses terminal, revealed, expired and non-amendable states', () => {
  const expired = {
    id: 'i', state: 'awaiting_participant_approvals' as const, version: 1, requiresConnector: false,
    expiresAt: new Date(Date.now() - 1000), participants: [participant()],
  };
  assert.equal(applyProposalAmendment(expired).ok, false);
  const terminal = { ...expired, expiresAt: new Date(Date.now() + 86400_000), state: 'declined' as const };
  assert.equal(applyProposalAmendment(terminal).ok, false);
  const revealed = { ...expired, expiresAt: new Date(Date.now() + 86400_000), state: 'introduction_active' as const };
  assert.equal(applyProposalAmendment(revealed).ok, false);
  const draft = { ...expired, expiresAt: new Date(Date.now() + 86400_000), state: 'draft' as const };
  assert.equal(applyProposalAmendment(draft).ok, false);
});

test('amendment requires connector re-approval flow when connector gate is on', () => {
  const target = {
    id: 'i', state: 'awaiting_connector_approval' as const, version: 3, requiresConnector: true,
    expiresAt: new Date(Date.now() + 86400_000), participants: [participant({ role: 'connector', approvalStatus: 'approved', approvedVersion: 3 })],
  };
  const r = applyProposalAmendment(target);
  assert.equal(r.ok, true);
  assert.equal(r.nextVersion, 4);
  assert.equal(r.nextState, 'awaiting_connector_approval');
});

test('blocked entity resubmission is detected across person/company/category/email rules', () => {
  const person: BlockablePerson = { id: 'per_1', fullName: 'Dr. Tariq Mensah', email: 'tariq@solstice.example', companyId: 'comp_9', companyName: 'Solstice Grid', industry: 'Climate Tech', region: 'Europe' };
  assert.equal(blockedEntityDecision(person, [{ targetType: 'person', targetValue: 'Tariq Mensah' }]).blocked, true);
  assert.equal(blockedEntityDecision(person, [{ targetType: 'person', targetValue: 'per_1' }]).blocked, true);
  assert.equal(blockedEntityDecision(person, [{ targetType: 'company', targetValue: 'solstice' }]).blocked, true);
  assert.equal(blockedEntityDecision(person, [{ targetType: 'company', targetValue: 'comp_9' }]).blocked, true);
  assert.equal(blockedEntityDecision(person, [{ targetType: 'category', targetValue: 'climate' }]).blocked, true);
  assert.equal(blockedEntityDecision(person, [{ targetType: 'email', targetValue: 'solstice.example' }]).blocked, true);
  assert.equal(blockedEntityDecision(person, [{ targetType: 'email', targetValue: 'tariq@solstice.example' }]).blocked, true);
  assert.equal(blockedEntityDecision(person, [{ targetType: 'person', targetValue: 'Nobody Else' }]).blocked, false);
  assert.equal(blockedEntityDecision(person, []).blocked, false);
});

test('expired or revoked consent is never valid (approval expires / org removes permission)', () => {
  const now = new Date();
  const active = { humanAuthorized: true, revocationState: 'active', expiresAt: new Date(now.getTime() + 3600_000) };
  assert.equal(consentStillValid(active, now).ok, true);
  assert.equal(consentStillValid({ ...active, revocationState: 'revoked' }, now).code, 'REVOKED');
  assert.equal(consentStillValid({ ...active, expiresAt: new Date(now.getTime() - 1000) }, now).code, 'EXPIRED');
  assert.equal(consentStillValid({ ...active, humanAuthorized: false }, now).code, 'NOT_HUMAN_AUTHORIZED');
  assert.equal(consentStillValid({ ...active, revocationState: 'agent_revoked' }, now, 'agent_1').code, 'UNAUTHORIZED_AGENT');
  assert.equal(consentStillValid({ ...active, expiresAt: 'not-a-date' }, now).code, 'EXPIRED');
});

test('unresponded participant past expiry resolves status to expired without mutation', () => {
  const now = new Date();
  const parts = [participant({ id: 'req', approvalStatus: 'approved', respondedAt: new Date() }), participant({ id: 'cnt', approvalStatus: 'pending', respondedAt: null })];
  const stale = resolveIntroductionStatus({ state: 'awaiting_participant_approvals', expiresAt: new Date(now.getTime() - 1000) }, parts, now);
  assert.equal(stale.stale, true);
  assert.equal(stale.effectiveState, 'expired');
  assert.deepEqual(stale.unresponded, ['cnt']);
  const fresh = resolveIntroductionStatus({ state: 'awaiting_participant_approvals', expiresAt: new Date(now.getTime() + 3600_000) }, parts, now);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.effectiveState, 'awaiting_participant_approvals');
  const revealed = resolveIntroductionStatus({ state: 'introduction_active', expiresAt: new Date(now.getTime() - 1000) }, parts, now);
  assert.equal(revealed.effectiveState, 'introduction_active');
  assert.equal(revealed.stale, false);
});

test('human-only scopes cannot execute autonomously without explicit human approval', () => {
  const humanOnly = { allowed: true, requiresHumanApproval: true };
  assert.equal(humanApprovalGate(humanOnly, false).ok, false);
  assert.equal(humanApprovalGate(humanOnly, false).code, 'HUMAN_APPROVAL_REQUIRED');
  assert.equal(humanApprovalGate(humanOnly, true).ok, true);
  assert.equal(humanApprovalGate({ allowed: true, requiresHumanApproval: false }, false).ok, true);
  assert.equal(humanApprovalGate({ allowed: false, requiresHumanApproval: true }, true).code, 'TOOL_NOT_AUTHORIZED');
  assert.equal(humanApprovalGate(null, true).code, 'SCOPE_UNKNOWN');
});

test('agent monthly task budget gate refuses over-budget tasks', () => {
  assert.equal(taskBudgetGate(500, 499).ok, true);
  assert.equal(taskBudgetGate(500, 500).ok, false);
  assert.equal(taskBudgetGate(500, 500).code, 'BUDGET_EXCEEDED');
  assert.equal(taskBudgetGate(null, 1000).ok, false);
  assert.equal(taskBudgetGate(0, 0).code, 'BUDGET_DISABLED');
});

test('locked tenants refuse writes but allow retention reads', () => {
  assert.equal(tenantLocked('suspended'), true);
  assert.equal(tenantLocked('pending_deletion'), true);
  assert.equal(tenantLocked('active'), false);
  assert.equal(tenantGate('suspended', 'write').ok, false);
  assert.equal(tenantGate('suspended', 'write').code, 'TENANT_LOCKED');
  assert.equal(tenantGate('pending_deletion', 'write').ok, false);
  assert.equal(tenantGate('suspended', 'read').ok, true);
  assert.equal(tenantGate('active', 'write').ok, true);
});

test('bulk import plan never double-counts duplicates and keeps batch rollback-ready', () => {
  const rows = [
    { email: 'a@example.com' }, { email: 'a@example.com' }, { email: 'b@example.com' },
  ];
  const existing = new Set(['a@example.com']);
  const plan = planBulkImport(rows, existing, (r) => r.email);
  assert.equal(plan.toImport.length, 1);
  assert.equal(plan.duplicates, 2);
  assert.equal(plan.planned, 1);
  assert.equal((plan.toImport[0] as { email: string }).email, 'b@example.com');
});
