
/**
 * Edge-case safe fallbacks for the PART XIII non-negotiable failure scenarios
 * (consent / agent / enterprise groups) that were not covered by the existing
 * state machine, policy engine, or retry consumer.
 *
 * Every function here is pure: prevention tests live in edgeFallbacks.test.ts.
 */
import {
  isExpired,
  TERMINAL_STATES,
  REVEALED_STATES,
  type IntroductionState,
  type ParticipantRecord,
} from './introductionStateMachine.ts';

// ---------------------------------------------------------------------------
// Consent: "Proposal changes after approval" / "Multiple proposal versions
// exist" / "An old approval is replayed". A material amendment must bump the
// version and invalidate every prior approval so re-approval is required and
// an old approval can never satisfy the new version.
// ---------------------------------------------------------------------------
export interface AmendmentTarget {
  id: string;
  state: IntroductionState;
  version: number;
  requiresConnector: boolean;
  expiresAt: string | Date;
  participants: ParticipantRecord[];
}

export interface AmendmentResult {
  ok: boolean;
  code?: 'TERMINAL' | 'REVEALED' | 'NOT_AMENDABLE';
  reason?: string;
  nextVersion?: number;
  resetParticipants?: ParticipantRecord[];
  nextState?: IntroductionState;
}

const AMENDABLE_STATES: ReadonlySet<IntroductionState> = new Set([
  'proposal_created',
  'awaiting_participant_approvals',
  'awaiting_connector_approval',
]);

export function applyProposalAmendment(target: AmendmentTarget): AmendmentResult {
  if (TERMINAL_STATES.has(target.state)) {
    return { ok: false, code: 'TERMINAL', reason: 'This proposal cannot be amended in its current state.' };
  }
  if (REVEALED_STATES.has(target.state)) {
    return { ok: false, code: 'REVEALED', reason: 'Identities have already been released; the proposal can no longer be amended.' };
  }
  if (!AMENDABLE_STATES.has(target.state)) {
    return { ok: false, code: 'NOT_AMENDABLE', reason: 'This proposal cannot be amended right now.' };
  }
  if (isExpired(target.expiresAt)) {
    return { ok: false, code: 'TERMINAL', reason: 'Proposal has expired and cannot be amended.' };
  }
  const nextVersion = target.version + 1;
  const resetParticipants = target.participants.map((p) => ({
    ...p,
    approvalStatus: 'pending' as const,
    approvedVersion: null,
    respondedAt: null,
  }));
  const nextState: IntroductionState = target.requiresConnector
    ? 'awaiting_connector_approval'
    : 'awaiting_participant_approvals';
  return {
    ok: true,
    nextVersion,
    resetParticipants,
    nextState,
  };
}

/** True when every prior approval for the pre-amendment version is invalidated. */
export function amendmentInvalidatesPriorApprovals(participants: ParticipantRecord[], version: number): boolean {
  return participants.every(
    (p) => p.approvedVersion === null || p.approvedVersion !== version || p.approvalStatus === 'pending',
  );
}

// ---------------------------------------------------------------------------
// Consent: "A blocked relationship is submitted again". Blocks are
// user-scoped (person | company | category | email) and must be enforced
// before a proposal is created, in addition to suppression rules.
// ---------------------------------------------------------------------------
export interface BlockRule {
  targetType: 'person' | 'company' | 'category' | 'email';
  targetValue: string;
}

export interface BlockablePerson {
  id: string;
  fullName: string | null;
  email: string | null;
  companyId?: string | null;
  companyName?: string | null;
  industry?: string | null;
  region?: string | null;
}

export interface BlockedDecision {
  blocked: boolean;
  reason: string;
  matchedRule?: BlockRule;
}

export function blockedEntityDecision(person: BlockablePerson, blocks: BlockRule[]): BlockedDecision {
  const exactTokens = [person.id ?? '', (person.email || '').toLowerCase()].filter(Boolean);
  const fuzzyTokens = [
    (person.fullName || '').toLowerCase(),
    (person.companyName || '').toLowerCase(),
    (person.industry || '').toLowerCase(),
    (person.region || '').toLowerCase(),
  ].filter(Boolean);
  for (const rule of blocks) {
    const needle = rule.targetValue.toLowerCase();
    if (!needle) continue;
    switch (rule.targetType) {
      case 'person':
        if (
          exactTokens.some((h) => h === needle) ||
          (needle.length >= 3 && fuzzyTokens.some((h) => h.includes(needle)))
        ) {
          return { blocked: true, reason: `Blocked entity "${rule.targetValue}" (person rule).`, matchedRule: rule };
        }
        break;
      case 'company':
        if ((person.companyId || '') === needle || ((person.companyName || '').toLowerCase().includes(needle) && needle.length >= 2)) {
          return { blocked: true, reason: `Blocked organization "${rule.targetValue}".`, matchedRule: rule };
        }
        break;
      case 'category':
        if (((person.industry || '').toLowerCase().includes(needle) || (person.region || '').toLowerCase().includes(needle)) && needle.length >= 2) {
          return { blocked: true, reason: `Blocked category "${rule.targetValue}".`, matchedRule: rule };
        }
        break;
      case 'email': {
        const email = (person.email || '').toLowerCase();
        const hit =
          email === needle ||
          email.endsWith(`@${needle}`) ||
          (!needle.includes('@') && needle.length >= 3 && email.includes(needle));
        if (hit) {
          return { blocked: true, reason: `Blocked email/value "${rule.targetValue}".`, matchedRule: rule };
        }
        break;
      }
      default:
        break;
    }
  }
  return { blocked: false, reason: 'No matching block rule.' };
}

// ---------------------------------------------------------------------------
// Consent: "Organization removes permission" / "Approval expires" /
// "Agent uses an expired permission". A consent record is still valid only
// while human-authorized, active, and unexpired.
// ---------------------------------------------------------------------------
export interface ConsentRecordLike {
  humanAuthorized: boolean;
  revocationState: string;
  expiresAt: string | Date | null;
}

export interface ConsentValidity {
  ok: boolean;
  code: 'VALID' | 'NOT_HUMAN_AUTHORIZED' | 'REVOKED' | 'EXPIRED' | 'UNAUTHORIZED_AGENT';
  reason: string;
}

export function consentStillValid(record: ConsentRecordLike, now: Date = new Date(), actingAgentId: string | null = null): ConsentValidity {
  if (record.humanAuthorized === false) {
    return { ok: false, code: 'NOT_HUMAN_AUTHORIZED', reason: 'Consent record was never human-authorized.' };
  }
  if (actingAgentId !== null && record.revocationState === 'agent_revoked') {
    return { ok: false, code: 'UNAUTHORIZED_AGENT', reason: 'Agent-triggered revocation is in force.' };
  }
  if (record.revocationState !== 'active') {
    return { ok: false, code: 'REVOKED', reason: 'This consent record cannot be changed in its current state.' };
  }
  if (record.expiresAt) {
    const exp = typeof record.expiresAt === 'string' ? new Date(record.expiresAt) : record.expiresAt;
    if (Number.isNaN(exp.getTime()) || exp.getTime() <= now.getTime()) {
      return { ok: false, code: 'EXPIRED', reason: 'Consent record has expired.' };
    }
  }
  return { ok: true, code: 'VALID', reason: 'Consent record is valid.' };
}

// ---------------------------------------------------------------------------
// Consent: "One participant does not respond". While approvals are awaited,
// an unresponded participant past expiry must never be reported as still
// pending-success: the effective status resolves to expired without mutating.
// ---------------------------------------------------------------------------
export interface IntroductionStatusResolution {
  effectiveState: IntroductionState;
  stale: boolean;
  unresponded: string[];
}

export function resolveIntroductionStatus(
  proposal: { state: IntroductionState; expiresAt: string | Date },
  participants: ParticipantRecord[],
  now: Date = new Date(),
): IntroductionStatusResolution {
  const awaiting =
    proposal.state === 'awaiting_participant_approvals' || proposal.state === 'awaiting_connector_approval';
  if (!awaiting) {
    return { effectiveState: proposal.state, stale: false, unresponded: [] };
  }
  if (!isExpired(proposal.expiresAt, now)) {
    return { effectiveState: proposal.state, stale: false, unresponded: [] };
  }
  const unresponded = participants
    .filter((p) => p.approvalStatus === 'pending' && p.respondedAt === null)
    .map((p) => p.id);
  if (unresponded.length > 0) {
    return { effectiveState: 'expired', stale: true, unresponded };
  }
  return { effectiveState: proposal.state, stale: false, unresponded: [] };
}

// ---------------------------------------------------------------------------
// Agent: human-only scopes. A scope marked requiresHumanApproval may only
// execute with an explicit human approval proof, never autonomously.
// ---------------------------------------------------------------------------
export interface AgentAuthorizationLike {
  allowed: boolean;
  requiresHumanApproval: boolean;
}

export function humanApprovalGate(auth: AgentAuthorizationLike | null | undefined, humanApproved: boolean): { ok: boolean; code: string; reason: string } {
  if (!auth) {
    return { ok: false, code: 'SCOPE_UNKNOWN', reason: 'Authorization scope record not found.' };
  }
  if (!auth.allowed) {
    return { ok: false, code: 'TOOL_NOT_AUTHORIZED', reason: 'Requested scope is not authorized in this agent permission profile.' };
  }
  if (auth.requiresHumanApproval && !humanApproved) {
    return { ok: false, code: 'HUMAN_APPROVAL_REQUIRED', reason: 'This scope is human-only and cannot execute autonomously without explicit human approval.' };
  }
  return { ok: true, code: 'ALLOWED', reason: 'Scope gate passed.' };
}

// ---------------------------------------------------------------------------
// Agent: "Agent exceeds token budget". Monthly task budget enforcement: once
// the rolling month usage reaches the budget, further tasks must be refused
// instead of executing silently.
// ---------------------------------------------------------------------------
export function taskBudgetGate(monthlyBudget: number | null | undefined, usedInMonth: number, requestCost = 1): { ok: boolean; code: string; reason: string } {
  const budget = typeof monthlyBudget === 'number' && Number.isFinite(monthlyBudget) ? monthlyBudget : 500;
  if (budget <= 0) {
    return { ok: false, code: 'BUDGET_DISABLED', reason: 'Agent task budget is set to zero; no tasks may run.' };
  }
  if (usedInMonth + requestCost > budget) {
    return {
      ok: false,
      code: 'BUDGET_EXCEEDED',
      reason: `Agent monthly task budget ${budget} would be exceeded (${usedInMonth} used, +${requestCost}).`,
    };
  }
  return { ok: true, code: 'ALLOWED', reason: `Task fits within monthly budget ${budget}.` };
}

// ---------------------------------------------------------------------------
// Enterprise: "Tenant is suspended" / "Tenant requests deletion". Locked
// tenants must refuse write operations with a locked status instead of
// silently succeeding.
// ---------------------------------------------------------------------------
export function tenantLocked(status: string | null | undefined): boolean {
  return status === 'suspended' || status === 'pending_deletion';
}

export function tenantGate(status: string | null | undefined, action: 'read' | 'write'): { ok: boolean; code: string; reason: string } {
  if (!tenantLocked(status)) return { ok: true, code: 'ALLOWED', reason: 'Tenant is active.' };
  if (action === 'read') {
    return { ok: true, code: 'ALLOWED', reason: 'Your workspace is locked, but reads remain available for retention and export procedures.' };
  }
  return {
    ok: false,
    code: 'TENANT_LOCKED',
    reason: 'Your workspace is locked: changes are suspended until the tenant is restored or deletion completes.',
  };
}

// ---------------------------------------------------------------------------
// Enterprise: "Bulk data import fails". Partial imports must never be reported
// as success; the safe fallback plans the batch so a failure rolls back.
// ---------------------------------------------------------------------------
export interface ImportPlan {
  toImport: unknown[];
  duplicates: number;
  skipped: number;
  planned: number;
}

export function planBulkImport<T>(rows: T[], existingKeys: Set<string>, keyOf: (r: T) => string): ImportPlan {
  const seen = new Set<string>();
  const toImport: T[] = [];
  let duplicates = 0;
  for (const row of rows) {
    const key = keyOf(row).toLowerCase();
    if (!key || existingKeys.has(key) || seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    toImport.push(row);
  }
  return { toImport, duplicates, skipped: 0, planned: toImport.length };
}

// ---------------------------------------------------------------------------
// Ranking eligibility: suppression rules (user_block | repeated_decline |
// org_policy | abuse_report). Org-level rules use subjectKey 'organization' or
// '*' and apply to every member; user-level rules use subjectKey = userId.
// Expired or inactive rules never apply.
// ---------------------------------------------------------------------------
export interface SuppressionRuleLike {
  id: string;
  subjectKey: string;
  counterpartyKey: string;
  ruleReason: string;
  active: boolean;
  expiresAt?: string | Date | null;
}

export interface SuppressionCandidate {
  id: string;
  email?: string | null;
  companyName?: string | null;
  industry?: string | null;
}

export function matchesSuppression(
  candidate: SuppressionCandidate,
  rules: SuppressionRuleLike[],
  actorUserId: string,
  now: Date = new Date(),
): { suppressed: boolean; ruleId?: string; reason?: string } {
  const personId = candidate.id.toLowerCase();
  const email = (candidate.email ?? '').trim().toLowerCase();
  const domain = email.includes('@') ? email.slice(email.indexOf('@') + 1) : '';
  const company = (candidate.companyName ?? '').trim().toLowerCase();
  const industry = (candidate.industry ?? '').trim().toLowerCase();
  for (const rule of rules) {
    if (!rule.active) continue;
    if (rule.expiresAt) {
      const expiry = rule.expiresAt instanceof Date ? rule.expiresAt : new Date(rule.expiresAt);
      if (!Number.isNaN(expiry.getTime()) && expiry.getTime() <= now.getTime()) continue;
    }
    const subject = rule.subjectKey.toLowerCase();
    if (subject !== actorUserId.toLowerCase() && subject !== 'organization' && subject !== '*') continue;
    const key = rule.counterpartyKey.trim().toLowerCase();
    if (!key) continue;
    const domainKey = key.startsWith('@') ? key.slice(1) : key;
    const matches =
      key === personId ||
      (email.length > 0 && key === email) ||
      (company.length > 0 && key === company) ||
      (domain.length > 0 && domainKey.includes('.') && domain === domainKey) ||
      (rule.ruleReason === 'org_policy' && industry.length > 0 && key === industry);
    if (matches) return { suppressed: true, ruleId: rule.id, reason: rule.ruleReason };
  }
  return { suppressed: false };
}
