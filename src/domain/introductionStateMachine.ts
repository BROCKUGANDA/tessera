export const INTRODUCTION_STATES = [
  'draft',
  'candidate_detected',
  'policy_check',
  'eligible',
  'proposal_created',
  'awaiting_participant_approvals',
  'awaiting_connector_approval',
  'mutually_approved',
  'identity_release_pending',
  'introduction_active',
  'meeting_scheduled',
  'completed',
  'declined',
  'expired',
  'withdrawn',
  'blocked',
  'cancelled',
  'failed',
] as const;

export type IntroductionState = (typeof INTRODUCTION_STATES)[number];

export const TERMINAL_STATES: ReadonlySet<IntroductionState> = new Set([
  'completed',
  'declined',
  'expired',
  'withdrawn',
  'blocked',
  'cancelled',
  'failed',
]);

export const REVEALED_STATES: ReadonlySet<IntroductionState> = new Set([
  'introduction_active',
  'meeting_scheduled',
  'completed',
]);

export const ALLOWED_TRANSITIONS: Record<IntroductionState, ReadonlySet<IntroductionState>> = {
  draft: new Set(['candidate_detected', 'withdrawn', 'cancelled']),
  candidate_detected: new Set(['policy_check', 'blocked', 'withdrawn', 'cancelled']),
  policy_check: new Set(['eligible', 'blocked', 'failed', 'withdrawn', 'cancelled']),
  eligible: new Set(['proposal_created', 'expired', 'withdrawn', 'cancelled']),
  proposal_created: new Set([
    'awaiting_participant_approvals',
    'awaiting_connector_approval',
    'withdrawn',
    'cancelled',
    'expired',
  ]),
  awaiting_connector_approval: new Set([
    'awaiting_participant_approvals',
    'declined',
    'withdrawn',
    'expired',
    'blocked',
    'cancelled',
  ]),
  awaiting_participant_approvals: new Set([
    'awaiting_connector_approval',
    'mutually_approved',
    'declined',
    'withdrawn',
    'expired',
    'blocked',
    'cancelled',
  ]),
  mutually_approved: new Set(['identity_release_pending', 'withdrawn', 'failed']),
  identity_release_pending: new Set(['introduction_active', 'failed', 'withdrawn']),
  introduction_active: new Set(['meeting_scheduled', 'completed', 'cancelled']),
  meeting_scheduled: new Set(['completed', 'cancelled']),
  completed: new Set(),
  declined: new Set(),
  expired: new Set(),
  withdrawn: new Set(),
  blocked: new Set(),
  cancelled: new Set(),
  failed: new Set(),
};

export interface ParticipantRecord {
  id: string;
  role: 'requester' | 'counterparty' | 'connector';
  userId: string | null;
  displayName: string;
  title: string;
  organizationName: string;
  email: string | null;
  anonymizedLabel: string;
  approvalStatus: 'pending' | 'approved' | 'declined' | 'withdrawn' | 'context_requested';
  approvedVersion: number | null;
  contactShared: boolean;
  feedbackRating: number | null;
  feedbackNote: string | null;
  respondedAt: string | Date | null;
}

export interface ProposalSnapshot {
  id: string;
  state: IntroductionState;
  version: number;
  requiresConnector: boolean;
  expiresAt: string | Date;
  participants: ParticipantRecord[];
}

export function canTransition(from: IntroductionState, to: IntroductionState): boolean {
  return ALLOWED_TRANSITIONS[from]?.has(to) ?? false;
}

export function isRevealedState(state: IntroductionState): boolean {
  return REVEALED_STATES.has(state);
}

export function isExpired(expiresAt: string | Date, now: Date = new Date()): boolean {
  const exp = typeof expiresAt === 'string' ? new Date(expiresAt) : expiresAt;
  return Number.isNaN(exp.getTime()) || exp.getTime() <= now.getTime();
}

export interface ApprovalValidationResult {
  ok: boolean;
  code?: 'TERMINAL' | 'EXPIRED' | 'VERSION_MISMATCH' | 'ALREADY_APPROVED' | 'NOT_AWAITING' | 'INVALID_ROLE';
  reason?: string;
  nextState?: IntroductionState;
  shouldReveal?: boolean;
}

export function evaluateApprovalAction(
  proposal: ProposalSnapshot,
  actorRole: 'requester' | 'counterparty' | 'connector',
  submittedVersion: number,
  now: Date = new Date(),
): ApprovalValidationResult {
  if (TERMINAL_STATES.has(proposal.state) || isRevealedState(proposal.state)) {
    return {
      ok: false,
      code: 'TERMINAL',
      reason: 'This proposal is already in its current state and cannot accept further approvals.',
    };
  }

  if (isExpired(proposal.expiresAt, now)) {
    return {
      ok: false,
      code: 'EXPIRED',
      reason: 'Proposal has expired; old or pending approvals cannot be accepted.',
    };
  }

  if (submittedVersion !== proposal.version) {
    return {
      ok: false,
      code: 'VERSION_MISMATCH',
      reason: `Approval targets version ${submittedVersion}, but current proposal version is ${proposal.version}. Re-review is required.`,
    };
  }

  if (
    proposal.state !== 'awaiting_participant_approvals' &&
    proposal.state !== 'awaiting_connector_approval'
  ) {
    return {
      ok: false,
      code: 'NOT_AWAITING',
      reason: 'This proposal is not awaiting approvals right now.',
    };
  }

  const participant = proposal.participants.find((p) => p.role === actorRole);
  if (!participant) {
    return { ok: false, code: 'INVALID_ROLE', reason: 'Participant role is not part of this proposal.' };
  }

  if (participant.approvalStatus === 'approved' && participant.approvedVersion === proposal.version) {
    return {
      ok: false,
      code: 'ALREADY_APPROVED',
      reason: 'This participant has already approved the current proposal version.',
    };
  }

  // Simulate updated approval states
  const updated = proposal.participants.map((p) =>
    p.role === actorRole ? { ...p, approvalStatus: 'approved' as const, approvedVersion: proposal.version } : p,
  );

  const requesterApproved = updated.some(
    (p) => p.role === 'requester' && p.approvalStatus === 'approved' && p.approvedVersion === proposal.version,
  );
  const counterpartyApproved = updated.some(
    (p) => p.role === 'counterparty' && p.approvalStatus === 'approved' && p.approvedVersion === proposal.version,
  );
  const connector = updated.find((p) => p.role === 'connector');
  const connectorApproved =
    !proposal.requiresConnector ||
    (connector !== undefined &&
      connector.approvalStatus === 'approved' &&
      connector.approvedVersion === proposal.version);

  if (requesterApproved && counterpartyApproved && connectorApproved) {
    return { ok: true, nextState: 'mutually_approved', shouldReveal: true };
  }

  if (proposal.requiresConnector && !connectorApproved) {
    return { ok: true, nextState: 'awaiting_connector_approval', shouldReveal: false };
  }

  return { ok: true, nextState: 'awaiting_participant_approvals', shouldReveal: false };
}

export function evaluateWithdrawAction(
  proposal: ProposalSnapshot,
): { ok: boolean; reason?: string } {
  if (isRevealedState(proposal.state)) {
    return { ok: false, reason: 'Identities have already been released; pre-disclosure consent cannot be undone.' };
  }
  if (TERMINAL_STATES.has(proposal.state)) {
    return { ok: false, reason: 'This proposal is already in its current state.' };
  }
  return { ok: true };
}

export interface RedactedParticipantView {
  id: string;
  role: 'requester' | 'counterparty' | 'connector';
  isIdentityRevealed: boolean;
  label: string;
  title: string | null;
  organizationName: string | null;
  email: string | null;
  contactShared: boolean;
  approvalStatus: ParticipantRecord['approvalStatus'];
  approvedVersion: number | null;
  feedbackRating: number | null;
  feedbackNote: string | null;
  respondedAt: string | Date | null;
}

/**
 * Projects participant identities strictly based on server-verified state.
 * Before `introduction_active` (and after declined/withdrawn/expired), counterparty
 * identifying details are NEVER included in the returned payload.
 * Even after reveal, direct email requires `contactShared === true`.
 */
function isSelfParticipant(
  participant: ParticipantRecord,
  viewerUserId: string | null,
  viewerRole: 'requester' | 'counterparty' | 'connector' | null,
): boolean {
  return (
    (viewerUserId !== null && participant.userId === viewerUserId) ||
    (viewerRole !== null && participant.role === viewerRole)
  );
}

export function projectParticipantForViewer(
  participant: ParticipantRecord,
  proposalState: IntroductionState,
  viewerUserId: string | null,
  viewerRole: 'requester' | 'counterparty' | 'connector' | null = null,
  viewerIsPermittedParty = true,
): RedactedParticipantView {
  const isSelf = isSelfParticipant(participant, viewerUserId, viewerRole);
  // Identity basics are exposed only to the parties the consent protocol permits:
  // the participant themselves always, and other proposal participants only after
  // the coordinated reveal. Everyone else keeps the anonymized blind view.
  const revealed = isRevealedState(proposalState) && (isSelf || viewerIsPermittedParty);

  if (isSelf) {
    return {
      id: participant.id,
      role: participant.role,
      isIdentityRevealed: true,
      label: participant.displayName,
      title: participant.title,
      organizationName: participant.organizationName,
      email: participant.email,
      contactShared: participant.contactShared,
      approvalStatus: participant.approvalStatus,
      approvedVersion: participant.approvedVersion,
      feedbackRating: participant.feedbackRating,
      feedbackNote: participant.feedbackNote,
      respondedAt: participant.respondedAt,
    };
  }

  if (!revealed) {
    return {
      id: participant.id,
      role: participant.role,
      isIdentityRevealed: false,
      label: participant.anonymizedLabel,
      title: null,
      organizationName: null,
      email: null,
      contactShared: false,
      approvalStatus: participant.approvalStatus,
      approvedVersion: participant.approvedVersion,
      feedbackRating: null,
      feedbackNote: null,
      respondedAt: participant.respondedAt,
    };
  }

  return {
    id: participant.id,
    role: participant.role,
    isIdentityRevealed: true,
    label: participant.displayName,
    title: participant.title,
    organizationName: participant.organizationName,
    email: participant.contactShared ? participant.email : null,
    contactShared: participant.contactShared,
    approvalStatus: participant.approvalStatus,
    approvedVersion: participant.approvedVersion,
    feedbackRating: participant.feedbackRating,
    feedbackNote: participant.feedbackNote,
    respondedAt: participant.respondedAt,
  };
}

export function formatStateLabel(state: IntroductionState): string {
  const map: Record<IntroductionState, string> = {
    draft: 'Draft',
    candidate_detected: 'Candidate detected',
    policy_check: 'Policy review',
    eligible: 'Eligible',
    proposal_created: 'Proposal prepared',
    awaiting_participant_approvals: 'Awaiting mutual approval',
    awaiting_connector_approval: 'Awaiting connector approval',
    mutually_approved: 'Mutually approved',
    identity_release_pending: 'Release pending',
    introduction_active: 'Introduction active',
    meeting_scheduled: 'Meeting scheduled',
    completed: 'Completed',
    declined: 'Declined',
    expired: 'Expired',
    withdrawn: 'Withdrawn',
    blocked: 'Blocked by policy',
    cancelled: 'Cancelled',
    failed: 'Failed',
  };
  return map[state] ?? state;
}
