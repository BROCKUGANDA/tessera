import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';

export function friendlyReason(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : String(raw ?? '');
  return text.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim() || 'Action not allowed.';
}

import type { AuthedRequest } from '../middleware/auth.ts';
import {
  canTransition,
  evaluateApprovalAction,
  evaluateWithdrawAction,
  projectParticipantForViewer,
  isRevealedState,
  TERMINAL_STATES,
  type IntroductionState,
  type ParticipantRecord,
} from '../../domain/introductionStateMachine.ts';
import { evaluatePolicy } from '../../domain/policyEngine.ts';
import { blockedEntityDecision, matchesSuppression, applyProposalAmendment, resolveIntroductionStatus, type BlockRule } from '../../domain/edgeFallbacks.ts';
import { recordIntroductionOutcome } from '../services/relationshipGraph.ts';
import { appendAuditEvent, recordSecurityEvent } from '../services/audit.ts';
import { draftIntroBriefWithAi, AiUnavailableError } from '../services/ai.ts';
import { consumeUsage, usageGate } from '../services/entitlements.ts';
import {
  decryptIntroductionMessageRow,
  decryptIntroductionRoomRow,
  encryptPiiField,
} from '../services/piiFieldEncryption.ts';
import {
  fireAndForget,
  sendApprovalEmail,
  sendDeclineEmail,
  sendExpirationEmail,
  sendIntroductionAmendedEmail,
  sendIntroductionProposalEmail,
  sendRevealEmail,
  sendWithdrawalEmail,
} from '../services/email.ts';

function toParticipantRecord(r: typeof s.introductionParticipants.$inferSelect): ParticipantRecord {
  return {
    id: r.id,
    role: r.role as ParticipantRecord['role'],
    userId: r.userId,
    displayName: r.displayName,
    title: r.title,
    organizationName: r.organizationName,
    email: r.email,
    anonymizedLabel: r.anonymizedLabel,
    approvalStatus: r.approvalStatus as ParticipantRecord['approvalStatus'],
    approvedVersion: r.approvedVersion,
    contactShared: r.contactShared,
    feedbackRating: r.feedbackRating,
    feedbackNote: r.feedbackNote,
    respondedAt: r.respondedAt,
  };
}

const idParamSchema = z.object({
  id: z.string().min(1).max(256).refine((v) => !/[\x00-\x1f\x7f]/.test(v), { message: 'Identifier contains invalid characters.' }),
});

/** The actor's own participant role on a proposal (null when not a participant). Sandbox previews return null. */
async function participantRoleFor(
  actor: AuthedRequest['actor'],
  proposalId: string,
): Promise<'requester' | 'counterparty' | 'connector' | null> {
  if (!actor || actor.isSandbox) return null;
  const [row] = await db
    .select({ role: s.introductionParticipants.role })
    .from(s.introductionParticipants)
    .where(
      and(
        eq(s.introductionParticipants.proposalId, proposalId),
        or(
          eq(s.introductionParticipants.userId, actor.userId),
          and(
            isNull(s.introductionParticipants.userId),
            eq(sql`lower(${s.introductionParticipants.email})`, String(actor.email || '').toLowerCase()),
          ),
        ),
      ),
    )
    .limit(1);
  return row ? (row.role as 'requester' | 'counterparty' | 'connector') : null;
}

export function createIntroductionsRouter(): Router {
  const router = createSafeRouter();

  /** Distinct deliverable participant emails (skips synthetic/example addresses). */
  async function participantEmails(proposalId: string): Promise<string[]> {
    const rows = await db
      .select({ email: s.introductionParticipants.email })
      .from(s.introductionParticipants)
      .where(eq(s.introductionParticipants.proposalId, proposalId));
    return [...new Set(
      rows
        .map((r) => (r.email || '').trim().toLowerCase())
        .filter((email) => email.includes('@') && !email.endsWith('.example') && !email.endsWith('@user.local') && !email.endsWith('.invalid')),
    )];
  }

  function notifyParticipants(label: string, proposalId: string, sendOne: (email: string) => Promise<boolean>): void {
    fireAndForget(`${label}-recipients`, async () => {
      const emails = await participantEmails(proposalId);
      await Promise.allSettled(emails.map((email) => sendOne(email)));
    });
  }

  /** The viewer's own participant role on this proposal, when they are a party to it. */
  function viewerParty(parts: Array<typeof s.introductionParticipants.$inferSelect>, actor: { userId: string; email?: string | null }): {
    role: 'requester' | 'counterparty' | 'connector' | null;
    permitted: boolean;
  } {
    const byUser = parts.find((p) => p.userId === actor.userId);
    if (byUser) return { role: byUser.role as 'requester' | 'counterparty' | 'connector', permitted: true };
    const email = String(actor.email ?? '').toLowerCase();
    if (email) {
      const byEmail = parts.find(
        (p) => p.userId === null && String(p.email ?? '').toLowerCase() === email,
      );
      if (byEmail) return { role: byEmail.role as 'requester' | 'counterparty' | 'connector', permitted: true };
    }
    return { role: null, permitted: false };
  }

  async function loadProjectedProposal(
    proposalId: string,
    orgId: string,
    actor: { userId: string; email?: string | null },
  ) {
    const viewerUserId = actor.userId;
    const [proposal] = await db
      .select()
      .from(s.introductionProposals)
      .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.organizationId, orgId)));
    if (!proposal) return null;

    const partRows = await db
      .select()
      .from(s.introductionParticipants)
      .where(eq(s.introductionParticipants.proposalId, proposalId));
    const events = await db
      .select()
      .from(s.introductionEvents)
      .where(eq(s.introductionEvents.proposalId, proposalId))
      .orderBy(asc(s.introductionEvents.createdAt));

    const state = proposal.state as IntroductionState;
    const revealed = isRevealedState(state);
    const party = viewerParty(partRows, actor);
    const participants = partRows.map((p) =>
      projectParticipantForViewer(toParticipantRecord(p), state, viewerUserId, party.role, party.permitted),
    );

    let room: (typeof s.introductionRooms.$inferSelect & { messages: Array<typeof s.introductionMessages.$inferSelect> }) | null = null;
    if (revealed && party.permitted) {
      const [roomRow] = await db
        .select()
        .from(s.introductionRooms)
        .where(eq(s.introductionRooms.proposalId, proposalId));
      if (roomRow) {
        const messages = await db
          .select()
          .from(s.introductionMessages)
          .where(eq(s.introductionMessages.roomId, roomRow.id))
          .orderBy(asc(s.introductionMessages.createdAt));
        room = {
          ...decryptIntroductionRoomRow(roomRow),
          messages: messages.map(decryptIntroductionMessageRow),
        };
      }
    }

    const resolution = resolveIntroductionStatus(
      { state, expiresAt: proposal.expiresAt },
      partRows.map((p) => toParticipantRecord(p)),
    );
    return {
      ...proposal,
      isRevealed: revealed,
      effectiveState: resolution.effectiveState,
      staleUnresponded: resolution.stale ? resolution.unresponded : [],
      participants,
      events,
      room,
    };
  }

  // GET /api/v1/introductions
  router.get('/introductions', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const introsQuery = z.object({
        limit: z.preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.union([z.number(), z.nan()]).optional()),
        offset: z.preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.union([z.number(), z.nan()]).optional()),
      });
      const qParsed = introsQuery.safeParse(req.query);
      if (!qParsed.success) {
        res.status(400).json({ error: firstFieldMessage(qParsed.error, 'Invalid pagination parameters.') });
        return;
      }
      const rawLimit = qParsed.data.limit ?? 500;
      const rawOffset = qParsed.data.offset ?? 0;
      const limit = Number.isFinite(rawLimit) ? Math.min(1000, Math.max(1, Math.floor(rawLimit))) : 500;
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
      const rows = await db
        .select()
        .from(s.introductionProposals)
        .where(eq(s.introductionProposals.organizationId, actor.organizationId))
        .orderBy(desc(s.introductionProposals.updatedAt))
        .limit(limit)
        .offset(offset);
      const propIds = rows.map((r) => r.id);
      const allParts =
        propIds.length > 0
          ? await db.select().from(s.introductionParticipants).where(inArray(s.introductionParticipants.proposalId, propIds))
          : [];
      const partsByProp = new Map<string, Array<typeof s.introductionParticipants.$inferSelect>>();
      for (const p of allParts) {
        const list = partsByProp.get(p.proposalId) ?? [];
        list.push(p);
        partsByProp.set(p.proposalId, list);
      }

      const projected = rows.map((prop) => {
        const state = prop.state as IntroductionState;
        const propParts = partsByProp.get(prop.id) ?? [];
        const party = viewerParty(propParts, actor);
        const parts = propParts.map((p) =>
          projectParticipantForViewer(toParticipantRecord(p), state, actor.userId, party.role, party.permitted),
        );
        return {
          ...prop,
          isRevealed: isRevealedState(state),
          participants: parts,
        };
      });

      const [{ total }] = await db
        .select({ total: sql<number>`count(*)` })
        .from(s.introductionProposals)
        .where(eq(s.introductionProposals.organizationId, actor.organizationId));
      res.json({
        introductions: projected,
        limit,
        offset,
        total: Number(total ?? 0),
        truncated: offset + rows.length < Number(total ?? 0),
      });
    } catch (err) {
      console.error('GET /introductions failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load introductions.' });
    }
  });

  // GET /api/v1/introductions/:id
  router.get('/introductions/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const projected = await loadProjectedProposal(idParsed.data.id, actor.organizationId, actor);
      if (!projected) {
        res.status(404).json({ error: 'Introduction proposal not found.' });
        return;
      }
      res.json({ introduction: projected });
    } catch {
      res.status(500).json({ error: 'Unable to load introduction proposal.' });
    }
  });

  // POST /api/v1/introductions (create blind proposal from match or person)
  router.post('/introductions', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await usageGate(res, actor.organizationId, 'mutual_intros', actor.userId))) return;
      const schema = z.object({
        matchId: z.string().optional(),
        personId: z.string().optional(),
        title: z.string().min(3).max(160).optional(),
        requiresConnector: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid match or person.') });
        return;
      }

      let targetPersonId = parsed.data.personId;
      let intentId: string | null = null;
      let connectorPersonId: string | null = null;
      let sharedReasons: string[] = [];

      if (parsed.data.matchId) {
        const [match] = await db
          .select()
          .from(s.matchCandidates)
          .where(
            and(
              eq(s.matchCandidates.id, parsed.data.matchId),
              eq(s.matchCandidates.organizationId, actor.organizationId),
            ),
          );
        if (!match) {
          res.status(404).json({ error: 'Match candidate not found.' });
          return;
        }
        targetPersonId = match.personId;
        intentId = match.intentId;
        connectorPersonId = match.connectorPersonId;
        sharedReasons = match.signals.slice(0, 3).map((sg) => sg.rationale);
      }

      if (!targetPersonId) {
        res.status(400).json({ error: 'A target candidate is required.' });
        return;
      }

      const [person] = await db
        .select()
        .from(s.people)
        .where(and(eq(s.people.id, targetPersonId), eq(s.people.organizationId, actor.organizationId)));
      if (!person) {
        res.status(404).json({ error: 'Candidate not found in authorized scope.' });
        return;
      }

      // Check suppression & policy (org-level and user-level active rules, expiry-aware)
      const supRows = await db
        .select()
        .from(s.suppressionRules)
        .where(
          and(
            eq(s.suppressionRules.organizationId, actor.organizationId),
            eq(s.suppressionRules.active, true),
          ),
        );
      const blockRowsRaw = await db
        .select({ targetType: s.blocks.targetType, targetValue: s.blocks.targetValue })
        .from(s.blocks)
        .where(eq(s.blocks.userId, actor.userId));
      const blockRows: BlockRule[] = blockRowsRaw.map((r) => ({
        targetType: r.targetType as BlockRule['targetType'],
        targetValue: r.targetValue,
      }));
      const [companyRow] = person.companyId
        ? await db.select({ name: s.companies.name }).from(s.companies).where(eq(s.companies.id, person.companyId))
        : [undefined];
      const blockDecision = blockedEntityDecision(
        {
          id: person.id,
          fullName: person.fullName,
          email: person.email,
          companyId: person.companyId,
          companyName: companyRow?.name ?? null,
          industry: person.industry,
          region: person.region,
        },
        blockRows,
      );
      const suppressionDecision = matchesSuppression(
        { id: person.id, email: person.email, companyName: companyRow?.name ?? null, industry: person.industry },
        supRows,
        actor.userId,
      );
      const decision = evaluatePolicy({
        actorUserId: actor.userId,
        actorOrganizationId: actor.organizationId,
        actorRole: actor.role,
        targetOrganizationId: person.organizationId,
        visibilityScope: person.visibilityScope as 'public' | 'approved_network' | 'private_agent' | 'confidential_enterprise' | 'never_match',
        action: 'create_proposal',
        isSuppressed: suppressionDecision.suppressed,
        isBlocked: blockDecision.blocked,
      });
      if (blockDecision.blocked || !decision.allowed) {
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'policy.suppression_hit',
          resourceType: 'person',
          resourceId: person.id,
          outcome: 'denied',
          summary: friendlyReason(decision.reason),
          correlationId: req.correlationId,
          isDemo: actor.isSandbox,
        });
        res.status(403).json({ error: friendlyReason(decision.reason) });
        return;
      }

      const [profile] = await db.select().from(s.userProfiles).where(eq(s.userProfiles.userId, actor.userId));
      const [company] = person.companyId
        ? await db.select().from(s.companies).where(eq(s.companies.id, person.companyId))
        : [undefined];
      const [connector] = connectorPersonId
        ? await db.select().from(s.people).where(eq(s.people.id, connectorPersonId))
        : [undefined];
      const requiresConnector = parsed.data.requiresConnector ?? Boolean(connector);

      const proposalId = `intro_${crypto.randomBytes(6).toString('hex')}`;
      const title = parsed.data.title || `${person.industry} introduction (${person.region})`;
      const initialState: IntroductionState = requiresConnector
        ? 'awaiting_connector_approval'
        : 'awaiting_participant_approvals';

      await db.insert(s.introductionProposals).values({
        id: proposalId,
        organizationId: actor.organizationId,
        intentId,
        matchId: parsed.data.matchId ?? null,
        title,
        anonymizedHeadline: `${person.seniority} · ${person.anonymizedDescriptor}`,
        anonymizedSummary: `A potential professional connection has been identified with ${person.anonymizedDescriptor} (${person.industry}, ${person.region}). Their identity and private profile remain undisclosed unless all required participants approve version 1.`,
        sharedOverlapReasons:
          sharedReasons.length > 0
            ? sharedReasons
            : [
                `Sector alignment in ${person.industry}.`,
                `Regional alignment in ${person.region}.`,
                'Mutual blind approval is required prior to identity release.',
              ],
        sectorLabel: person.industry,
        regionLabel: person.region,
        state: initialState,
        version: 1,
        requiresConnector,
        connectorLabel: connector ? 'Trusted shared intermediary (pending confirmation)' : null,
        expiresAt: new Date(Date.now() + 14 * 86_400_000),
        createdByUserId: actor.userId,
        isDemo: actor.isSandbox,
      });

      await db.insert(s.introductionParticipants).values([
        {
          id: `ip_${crypto.randomBytes(5).toString('hex')}`,
          proposalId,
          role: 'requester',
          userId: actor.userId,
          displayName: profile?.fullName || actor.displayName,
          title: profile?.title || 'Member',
          organizationName: profile?.currentOrganization || 'Workspace',
          email: actor.email,
          anonymizedLabel: `${profile?.title || 'Executive'} (${profile?.regions?.[0] || 'Global'})`,
          approvalStatus: 'pending',
        },
        {
          id: `ip_${crypto.randomBytes(5).toString('hex')}`,
          proposalId,
          role: 'counterparty',
          personId: person.id,
          displayName: person.fullName,
          title: person.title,
          organizationName: company?.name || 'Undisclosed',
          email: person.email,
          anonymizedLabel: person.anonymizedDescriptor,
          approvalStatus: 'pending',
        },
        ...(requiresConnector
          ? [
              {
                id: `ip_${crypto.randomBytes(5).toString('hex')}`,
                proposalId,
                role: 'connector' as const,
                personId: connector?.id ?? null,
                displayName: connector?.fullName || 'Shared Intermediary',
                title: connector?.title || 'Advisor',
                organizationName: 'Approved Network',
                email: connector?.email ?? null,
                anonymizedLabel: 'Trusted shared intermediary',
                approvalStatus: 'pending' as const,
              },
            ]
          : []),
      ]);

      await db.insert(s.introductionEvents).values({
        id: `ie_${crypto.randomBytes(5).toString('hex')}`,
        proposalId,
        fromState: 'proposal_created',
        toState: initialState,
        actorLabel: actor.displayName,
        summary: 'Anonymized proposal v1 prepared after deterministic policy and suppression checks.',
      });

      if (parsed.data.matchId) {
        await db
          .update(s.matchCandidates)
          .set({ status: 'proposed' })
          .where(eq(s.matchCandidates.id, parsed.data.matchId));
      }

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'introduction.proposal_created',
        resourceType: 'introduction',
        resourceId: proposalId,
        summary: `Created blind proposal v1 "${title}" (requiresConnector=${requiresConnector}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      if (!actor.isSandbox) {
        const summaryText = `A potential professional connection has been identified with ${person.anonymizedDescriptor} (${person.industry}, ${person.region}). Their identity and private profile remain undisclosed unless all required participants approve version 1.`;
        notifyParticipants('proposal-created', proposalId, (email) => sendIntroductionProposalEmail(email, title, summaryText));
      }

      const projected = await loadProjectedProposal(proposalId, actor.organizationId, actor);
      res.status(201).json({ introduction: projected });
    } catch (err) {
      console.error('POST /introductions failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to create introduction proposal.' });
    }
  });

  // POST /api/v1/introductions/:id/approve (Transactional state machine + atomic coordinated reveal)
  router.post('/introductions/:id/approve', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const proposalId = idParsed.data.id;
      const schema = z.object({
        proposalVersion: z.number().int().min(1),
        actAsRole: z.enum(['requester', 'counterparty', 'connector']).optional().default('requester'),
        authorizedCategories: z
          .array(z.string())
          .default(['name', 'title', 'organization', 'approved_summary']),
        note: z.string().max(400).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid approval payload.') });
        return;
      }

      // Only sandbox sessions may simulate counterparty/connector responses for testing!
      const isSimulated = actor.isSandbox && parsed.data.actAsRole !== 'requester';
      let selfRole: 'requester' | 'counterparty' | 'connector' | null = null;
      if (!actor.isSandbox) {
        const [selfRoleRow] = await db
          .select({ role: s.introductionParticipants.role })
          .from(s.introductionParticipants)
          .where(
            and(
              eq(s.introductionParticipants.proposalId, proposalId),
              or(
                eq(s.introductionParticipants.userId, actor.userId),
                and(
                  isNull(s.introductionParticipants.userId),
                  eq(sql`lower(${s.introductionParticipants.email})`, String(actor.email || '').toLowerCase()),
                ),
              ),
            ),
          )
          .limit(1);
        selfRole = selfRoleRow ? (selfRoleRow.role as 'requester' | 'counterparty' | 'connector') : null;
      }
      // Cross-actor consent forgery guard: on live workspaces the actor may act only
      // as their own participant role. A member who is not a participant (selfRole
      // null) must never collapse into actAsRole 'requester'.
      if (!actor.isSandbox && (!selfRole || parsed.data.actAsRole !== selfRole)) {
        res.status(403).json({
          error: 'Only the designated participant may submit their own approval on live workspaces.',
        });
        return;
      }

      const [proposal] = await db
        .select()
        .from(s.introductionProposals)
        .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.organizationId, actor.organizationId)));
      if (!proposal) {
        res.status(404).json({ error: 'Introduction proposal not found.' });
        return;
      }

      const partRows = await db
        .select()
        .from(s.introductionParticipants)
        .where(eq(s.introductionParticipants.proposalId, proposalId));

      const evalResult = evaluateApprovalAction(
        {
          id: proposal.id,
          state: proposal.state as IntroductionState,
          version: proposal.version,
          requiresConnector: proposal.requiresConnector,
          expiresAt: proposal.expiresAt,
          participants: partRows.map(toParticipantRecord),
        },
        parsed.data.actAsRole,
        parsed.data.proposalVersion,
      );

      if (!evalResult.ok) {
        if (evalResult.code === 'ALREADY_APPROVED' || evalResult.code === 'VERSION_MISMATCH' || evalResult.code === 'TERMINAL') {
          await recordSecurityEvent({
            organizationId: actor.organizationId,
            severity: 'medium',
            eventType: 'consent_replay_or_version_mismatch',
            summary: `Rejected approval on proposal ${proposalId}: ${friendlyReason(evalResult.reason)}`,
            isDemo: actor.isSandbox,
          });
        }
        if (evalResult.code === 'EXPIRED' && !TERMINAL_STATES.has(proposal.state as IntroductionState)) {
          await db
            .update(s.introductionProposals)
            .set({ state: 'expired', updatedAt: new Date() })
            .where(eq(s.introductionProposals.id, proposalId));
          if (!actor.isSandbox) {
            notifyParticipants('proposal-expired', proposalId, (email) => sendExpirationEmail(email, proposal.title));
          }
        }
        res.status(409).json({ error: friendlyReason(evalResult.reason), code: evalResult.code });
        return;
      }

      if (evalResult.shouldReveal) {
        const counterpartyParts = partRows.filter((p) => p.role === 'counterparty' && p.personId);
        const visRows = counterpartyParts.length
          ? await db
              .select({ personId: s.people.id, visibilityScope: s.people.visibilityScope })
              .from(s.people)
              .where(inArray(s.people.id, counterpartyParts.map((p) => p.personId!)))
          : [];
        const optedOut = visRows.filter((v) => v.visibilityScope === 'never_match');
        if (optedOut.length > 0) {
          await recordSecurityEvent({
            organizationId: actor.organizationId,
            severity: 'medium',
            eventType: 'consent_visibility_changed',
            summary: `Reveal blocked: candidate visibility changed to never_match while approvals were pending (proposal ${proposalId}).`,
            isDemo: actor.isSandbox,
          });
          res.status(409).json({
            error: 'A participant changed their visibility after approvals were pending; coordinated reveal is blocked.',
            code: 'VISIBILITY_CHANGED',
          });
          return;
        }
      }

      if (evalResult.shouldReveal) {
        if (!(await usageGate(res, actor.organizationId, 'mutual_intros', actor.userId))) return;
      }

      const targetParticipant = partRows.find((p) => p.role === parsed.data.actAsRole);
      if (!targetParticipant) {
        res.status(400).json({ error: 'No participant carries the requested role on this proposal.' });
        return;
      }
      if (!actor.isSandbox && !isSimulated) {
        const ownsTarget =
          targetParticipant.userId === actor.userId ||
          (targetParticipant.userId === null &&
            String(targetParticipant.email || '').toLowerCase() === String(actor.email || '').toLowerCase());
        if (!ownsTarget) {
          res.status(403).json({
            error: 'Only the designated participant may submit their own approval on live workspaces.',
          });
          return;
        }
      }

      // Transactional update + atomic coordinated reveal when all required parties agree
      try {
      await db.transaction(async (tx) => {
        // Re-check inside the transaction: a concurrent duplicate approve of the same
        // role/version must fail closed instead of double-recording consent.
        // R3-D-05: lock the participant row; a second concurrent approval waits,
        // then observes the committed approval and fails closed instead of
        // inserting a duplicate consent/approval record.
        const [liveRow] = await tx
          .select({ approvalStatus: s.introductionParticipants.approvalStatus, approvedVersion: s.introductionParticipants.approvedVersion })
          .from(s.introductionParticipants)
          .where(eq(s.introductionParticipants.id, targetParticipant.id))
          .for('update')
          .limit(1);
        if (liveRow && liveRow.approvalStatus === 'approved' && liveRow.approvedVersion === proposal.version) {
          throw new Error('DUPLICATE_APPROVE_SAME_VERSION');
        }
        const [dupApproval] = await tx
          .select({ id: s.introductionApprovals.id })
          .from(s.introductionApprovals)
          .where(
            and(
              eq(s.introductionApprovals.participantId, targetParticipant.id),
              eq(s.introductionApprovals.proposalVersion, proposal.version),
              eq(s.introductionApprovals.decision, 'approved'),
            ),
          )
          .limit(1);
        if (dupApproval) {
          throw new Error('DUPLICATE_APPROVE_SAME_VERSION');
        }
        const [dupConsent] = await tx
          .select({ id: s.consentRecords.id })
          .from(s.consentRecords)
          .where(
            and(
              eq(s.consentRecords.proposalId, proposalId),
              eq(s.consentRecords.userId, actor.userId),
              eq(s.consentRecords.revocationState, 'active'),
              eq(s.consentRecords.requestedAction, `approve_${parsed.data.actAsRole}_v${proposal.version}`),
            ),
          )
          .limit(1);
        if (dupConsent) {
          throw new Error('DUPLICATE_APPROVE_SAME_VERSION');
        }
        await tx
          .update(s.introductionParticipants)
          .set({
            approvalStatus: 'approved',
            approvedVersion: proposal.version,
            respondedAt: new Date(),
          })
          .where(eq(s.introductionParticipants.id, targetParticipant.id));

        await tx.insert(s.introductionApprovals).values({
          id: `ia_${crypto.randomBytes(6).toString('hex')}`,
          proposalId,
          participantId: targetParticipant.id,
          proposalVersion: proposal.version,
          decision: 'approved',
          authorizedCategories: parsed.data.authorizedCategories,
          note: parsed.data.note,
          actorUserId: isSimulated ? null : actor.userId,
          isSimulatedCounterparty: isSimulated,
        });

        await tx.insert(s.consentRecords).values({
          id: `con_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          proposalId,
          userId: actor.userId,
          humanAuthorized: true,
          requestedAction: `approve_${parsed.data.actAsRole}_v${proposal.version}`,
          authorizedCategories: parsed.data.authorizedCategories,
          intendedRecipient: evalResult.shouldReveal
            ? partRows.find((p) => p.role === 'counterparty')?.displayName || 'Counterparty'
            : 'Undisclosed (pending mutual approval)',
          purpose: proposal.title,
          policyVersion: proposal.policyVersion,
          revocationState: 'active',
          requestOrigin: isSimulated ? 'sandbox_counterparty_simulator' : 'web_workbench',
          correlationId: req.correlationId || 'corr_tx',
          expiresAt: proposal.expiresAt,
          isDemo: actor.isSandbox,
        });

        if (evalResult.shouldReveal) {
          // Atomic simultaneous transition: mutually_approved -> identity_release_pending -> introduction_active
          await tx
            .update(s.introductionProposals)
            .set({
              state: 'introduction_active',
              revealedAt: new Date(),
              approvedBrief:
                proposal.approvedBrief ||
                `All required participants approved version ${proposal.version} of "${proposal.title}". Agreed profile details are now visible below; direct contact addresses remain private unless each party separately enables contact sharing.`,
              updatedAt: new Date(),
            })
            .where(eq(s.introductionProposals.id, proposalId));

          const roomId = `room_${crypto.randomBytes(6).toString('hex')}`;
          const existingRoom = await tx
            .select({ id: s.introductionRooms.id })
            .from(s.introductionRooms)
            .where(eq(s.introductionRooms.proposalId, proposalId));

          if (existingRoom.length === 0) {
            const reqP = partRows.find((p) => p.role === 'requester');
            const cntP = partRows.find((p) => p.role === 'counterparty');
            const roomBrief = `${reqP?.displayName || 'Participant A'} and ${cntP?.displayName || 'Participant B'} mutually approved this introduction on version ${proposal.version}. Shared alignment: ${proposal.sharedOverlapReasons.join(' ')}`;
            const systemMessageId = `msg_${crypto.randomBytes(5).toString('hex')}`;
            const systemMessageBody = `Coordinated reveal complete. Every required participant approved proposal v${proposal.version}. Direct email addresses remain hidden until each person turns on contact sharing.`;
            await tx.insert(s.introductionRooms).values({
              id: roomId,
              proposalId,
              organizationId: actor.organizationId,
              brief: encryptPiiField('introductionRoom.brief', roomId, roomBrief),
              suggestedTopics: [
                `Confirm alignment on ${proposal.sectorLabel} priorities in ${proposal.regionLabel}`,
                'Explore scope, timing, and preferred collaboration structure',
                'Decide whether to exchange direct contact addresses for a follow-up session',
              ],
              schedulingOptions: [
                'Tue, Dec 22 · 10:00–10:30 GMT (Video)',
                'Wed, Dec 23 · 14:30–15:00 GMT (Video)',
                'Thu, Dec 24 · 16:00–16:30 GMT (Video)',
              ],
              status: 'open',
            });

            await tx.insert(s.introductionMessages).values({
              id: systemMessageId,
              roomId,
              senderRole: 'system',
              senderName: 'Tessera Protocol',
              body: encryptPiiField('introductionMessage.body', systemMessageId, systemMessageBody),
            });
          }

          await tx.insert(s.introductionEvents).values([
            {
              id: `ie_${crypto.randomBytes(5).toString('hex')}`,
              proposalId,
              fromState: proposal.state,
              toState: 'mutually_approved',
              actorLabel: isSimulated ? `${parsed.data.actAsRole} (sandbox)` : actor.displayName,
              summary: `Approved version ${proposal.version}. All required consents verified.`,
            },
            {
              id: `ie_${crypto.randomBytes(5).toString('hex')}`,
              proposalId,
              fromState: 'identity_release_pending',
              toState: 'introduction_active',
              actorLabel: 'Tessera Consent Service',
              summary: 'Atomic coordinated identity release executed. Private introduction room opened.',
            },
          ]);
        } else {
          await tx
            .update(s.introductionProposals)
            .set({ state: evalResult.nextState!, updatedAt: new Date() })
            .where(eq(s.introductionProposals.id, proposalId));

          await tx.insert(s.introductionEvents).values({
            id: `ie_${crypto.randomBytes(5).toString('hex')}`,
            proposalId,
            fromState: proposal.state,
            toState: evalResult.nextState!,
            actorLabel: isSimulated ? `${parsed.data.actAsRole} (blind, sandbox)` : actor.displayName,
            summary: `Approved version ${proposal.version}. Counterparty identity remains hidden until all required approvals complete.`,
          });
        }
      });
      } catch (err) {
        if (err instanceof Error && err.message === 'DUPLICATE_APPROVE_SAME_VERSION') {
          res.status(409).json({ error: friendlyReason('ALREADY_APPROVED'), code: 'ALREADY_APPROVED' });
          return;
        }
        throw err;
      }

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: isSimulated ? `${actor.displayName} (sandbox ${parsed.data.actAsRole})` : actor.displayName,
        action: evalResult.shouldReveal ? 'introduction.revealed' : 'consent.approved',
        resourceType: 'introduction',
        resourceId: proposalId,
        summary: evalResult.shouldReveal
          ? `Mutual approval completed for v${proposal.version}; atomic identity reveal executed.`
          : `${parsed.data.actAsRole} approved v${proposal.version}; awaiting remaining approvals (no identity leaked).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      if (!actor.isSandbox) {
        if (evalResult.shouldReveal) {
          notifyParticipants('proposal-revealed', proposalId, (email) => sendRevealEmail(email, proposal.title));
          if (!(await consumeUsage(res, actor.organizationId, 'mutual_intros', 1, actor.userId))) return;
        } else {
          notifyParticipants('proposal-approved', proposalId, (email) => sendApprovalEmail(email, proposal.title));
        }
      }

      const projected = await loadProjectedProposal(proposalId, actor.organizationId, actor);
      res.json({ introduction: projected, revealed: Boolean(evalResult.shouldReveal) });
    } catch (err) {
      console.error('POST /introductions/:id/approve failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to record approval.' });
    }
  });

  // PATCH /api/v1/introductions/:id/edit (material amendment bumps version; prior approvals invalidated)
  router.patch('/introductions/:id/edit', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const proposalId = idParsed.data.id;
      const schema = z.object({
        title: z.string().min(3).max(160).optional(),
        sharedOverlapReasons: z.array(z.string().min(2).max(160)).max(5).optional(),
        anonymizedSummary: z.string().max(400).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid amendment payload.') });
        return;
      }
      if (!parsed.data.title && !parsed.data.sharedOverlapReasons && !parsed.data.anonymizedSummary) {
        res.status(400).json({ error: 'Provide at least one material field to amend.' });
        return;
      }
      const [proposal] = await db
        .select()
        .from(s.introductionProposals)
        .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.organizationId, actor.organizationId)));
      if (!proposal) {
        res.status(404).json({ error: 'Introduction proposal not found.' });
        return;
      }
      if (proposal.createdByUserId !== actor.userId) {
        res.status(403).json({ error: 'Only the proposal creator may amend a pending proposal.' });
        return;
      }
      const partRows = await db
        .select()
        .from(s.introductionParticipants)
        .where(eq(s.introductionParticipants.proposalId, proposalId));
      const amendment = applyProposalAmendment({
        id: proposal.id,
        state: proposal.state as IntroductionState,
        version: proposal.version,
        requiresConnector: proposal.requiresConnector,
        expiresAt: proposal.expiresAt,
        participants: partRows.map(toParticipantRecord),
      });
      if (!amendment.ok) {
        res.status(409).json({ error: friendlyReason(amendment.reason), code: amendment.code });
        return;
      }
      const oldVersion = proposal.version;
      try {
      await db.transaction(async (tx) => {
        const bumped = await tx
          .update(s.introductionProposals)
          .set({
            version: amendment.nextVersion!,
            state: amendment.nextState!,
            ...(parsed.data.title ? { title: parsed.data.title } : {}),
            ...(parsed.data.sharedOverlapReasons ? { sharedOverlapReasons: parsed.data.sharedOverlapReasons } : {}),
            ...(parsed.data.anonymizedSummary ? { anonymizedSummary: parsed.data.anonymizedSummary } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.version, oldVersion)))
          .returning({ id: s.introductionProposals.id });
        if (bumped.length === 0) {
          throw new Error('EDIT_VERSION_CONFLICT');
        }
        for (const p of partRows) {
          await tx
            .update(s.introductionParticipants)
            .set({ approvalStatus: 'pending', approvedVersion: null, respondedAt: null })
            .where(eq(s.introductionParticipants.id, p.id));
        }
        const revokedAmendment = await tx
          .update(s.consentRecords)
          .set({ revocationState: 'revoked' })
          .where(
            and(
              eq(s.consentRecords.proposalId, proposalId),
              eq(s.consentRecords.revocationState, 'active'),
              sql`${s.consentRecords.requestedAction} LIKE ${`%_v${oldVersion}`}`,
            ),
          )
          .returning({ id: s.consentRecords.id });
        for (const row of revokedAmendment) {
          await tx.insert(s.consentRevocations).values({
            id: `crev_${crypto.randomBytes(6).toString('hex')}`,
            consentRecordId: row.id,
            revokedByUserId: actor.userId,
            reason: 'Prior-version consent revoked by proposal amendment',
          });
        }
        await tx.insert(s.introductionEvents).values({
          id: `ie_${crypto.randomBytes(5).toString('hex')}`,
          proposalId,
          fromState: proposal.state as IntroductionState,
          toState: amendment.nextState!,
          actorLabel: actor.displayName,
          summary: `Proposal amended to version ${amendment.nextVersion}; every prior approval for v${oldVersion} invalidated and re-approval required.`,
        });
      });
      } catch (err) {
        if (err instanceof Error && err.message === 'EDIT_VERSION_CONFLICT') {
          res.status(409).json({ error: friendlyReason('VERSION_CONFLICT'), code: 'VERSION_CONFLICT' });
          return;
        }
        throw err;
      }

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'introduction.version_bumped',
        resourceType: 'introduction',
        resourceId: proposalId,
        outcome: 'allowed',
        summary: `Amended proposal "${proposal.title}" from v${oldVersion} to v${amendment.nextVersion}; prior approvals invalidated.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      if (!actor.isSandbox) {
        notifyParticipants('proposal-amended', proposalId, (email) =>
          sendIntroductionAmendedEmail(email, parsed.data.title || proposal.title, amendment.nextVersion!),
        );
      }
      const projected = await loadProjectedProposal(proposalId, actor.organizationId, actor);
      res.json({ introduction: projected, previousVersion: oldVersion, nextVersion: amendment.nextVersion });
    } catch (err) {
      console.error('PATCH /introductions/:id/edit failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to amend introduction proposal.' });
    }
  });

  // POST /api/v1/introductions/:id/decline (non-leaking)
  router.post('/introductions/:id/decline', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const proposalId = idParsed.data.id;
      const declineParsed = z
        .object({
          actAsRole: z.enum(['requester', 'counterparty', 'connector']).optional(),
          suppressFuture: z.boolean().nullable().optional(),
        })
        .optional()
        .safeParse(req.body);
      if (!declineParsed.success) {
        res.status(400).json({ error: firstFieldMessage(declineParsed.error, 'Invalid decline payload.') });
        return;
      }
      const body = declineParsed.data ?? {};
      const requestedRole = actor.isSandbox && body.actAsRole ? body.actAsRole : 'requester';
      let role: 'requester' | 'counterparty' | 'connector' = requestedRole;

      const [proposal] = await db
        .select()
        .from(s.introductionProposals)
        .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.organizationId, actor.organizationId)));
      if (!proposal) {
        res.status(404).json({ error: 'Proposal not found.' });
        return;
      }
      if (TERMINAL_STATES.has(proposal.state as IntroductionState) || isRevealedState(proposal.state as IntroductionState)) {
        res.status(409).json({ error: 'This proposal cannot be declined in its current state.' });
        return;
      }

      if (!actor.isSandbox) {
        const [selfRoleRow] = await db
          .select({ id: s.introductionParticipants.id, role: s.introductionParticipants.role })
          .from(s.introductionParticipants)
          .where(
            and(
              eq(s.introductionParticipants.proposalId, proposalId),
              or(
                eq(s.introductionParticipants.userId, actor.userId),
                and(
                  isNull(s.introductionParticipants.userId),
                  eq(sql`lower(${s.introductionParticipants.email})`, String(actor.email || '').toLowerCase()),
                ),
              ),
            ),
          )
          .limit(1);
        if (!selfRoleRow) {
          res.status(403).json({ error: 'Only a designated participant may decline this proposal.' });
          return;
        }
        role = selfRoleRow.role as 'requester' | 'counterparty' | 'connector';
      }

      let [part] = await db
        .select()
        .from(s.introductionParticipants)
        .where(and(eq(s.introductionParticipants.proposalId, proposalId), eq(s.introductionParticipants.role, role)));
      if (part) {
        const ownsPart =
          part.userId === actor.userId ||
          (part.userId === null && String(part.email || '').toLowerCase() === String(actor.email || '').toLowerCase());
        if (!actor.isSandbox && !ownsPart) {
          res.status(403).json({ error: 'Only the matching participant may decline their own consent row.' });
          return;
        }
      }
      if (!part) {
        // Live workspaces: the rejecting actor may be the participant themselves
        // even when the simulated role label does not match their participant row.
        const [selfPart] = await db
          .select()
          .from(s.introductionParticipants)
          .where(
            and(
              eq(s.introductionParticipants.proposalId, proposalId),
              or(
                eq(s.introductionParticipants.userId, actor.userId),
                and(
                  isNull(s.introductionParticipants.userId),
                  eq(sql`lower(${s.introductionParticipants.email})`, String(actor.email || '').toLowerCase()),
                ),
              ),
            ),
          )
          .limit(1);
        part = selfPart ?? null;
      }
      if (!part && !actor.isSandbox) {
        res.status(403).json({ error: 'Only a designated participant may decline this proposal.' });
        return;
      }
      if (part) {
        await db
          .update(s.introductionParticipants)
          .set({ approvalStatus: 'declined', respondedAt: new Date() })
          .where(eq(s.introductionParticipants.id, part.id));
      }

      await db
        .update(s.introductionProposals)
        .set({ state: 'declined', updatedAt: new Date() })
        .where(eq(s.introductionProposals.id, proposalId));

      await db.insert(s.introductionEvents).values({
        id: `ie_${crypto.randomBytes(5).toString('hex')}`,
        proposalId,
        fromState: proposal.state,
        toState: 'declined',
        actorLabel: role === 'requester' ? actor.displayName : `${role} (blind)`,
        summary: 'Proposal declined before identity disclosure. Undisclosed identities remain permanently hidden.',
      });

      if (body.suppressFuture) {
        // Suppress future pairing between the declining actor and their opposite
        // party on this proposal (requester -> counterparty, counterparty -> requester),
        // never another participant's counterparty row.
        const otherRows = await db
          .select({ id: s.introductionParticipants.id, role: s.introductionParticipants.role, personId: s.introductionParticipants.personId })
          .from(s.introductionParticipants)
          .where(and(eq(s.introductionParticipants.proposalId, proposalId), ne(s.introductionParticipants.role, role)));
        const preferred = role === 'counterparty' ? 'requester' : 'counterparty';
        const other =
          otherRows.find((r) => r.role === preferred && r.personId) ??
          otherRows.find((r) => r.personId);
        if (other?.personId) {
          await db.insert(s.suppressionRules).values({
            id: `sup_${crypto.randomBytes(6).toString('hex')}`,
            organizationId: actor.organizationId,
            subjectKey: actor.userId,
            counterpartyKey: other.personId,
            ruleReason: 'repeated_decline',
            active: true,
          });
        }
      }

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'introduction.declined',
        resourceType: 'introduction',
        resourceId: proposalId,
        summary: 'Proposal declined without disclosing undisclosed identities.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      if (!actor.isSandbox) {
        notifyParticipants('proposal-declined', proposalId, (email) => sendDeclineEmail(email, proposal.title));
      }
      const projected = await loadProjectedProposal(proposalId, actor.organizationId, actor);
      res.json({ introduction: projected });
    } catch {
      res.status(500).json({ error: 'Unable to decline proposal.' });
    }
  });

  // POST /api/v1/introductions/:id/withdraw (revoke consent prior to disclosure)
  router.post('/introductions/:id/withdraw', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const proposalId = idParsed.data.id;
      const [proposal] = await db
        .select()
        .from(s.introductionProposals)
        .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.organizationId, actor.organizationId)));
      if (!proposal) {
        res.status(404).json({ error: 'Proposal not found.' });
        return;
      }

      const check = evaluateWithdrawAction({
        id: proposal.id,
        state: proposal.state as IntroductionState,
        version: proposal.version,
        requiresConnector: proposal.requiresConnector,
        expiresAt: proposal.expiresAt,
        participants: [],
      });
      if (!check.ok) {
        res.status(409).json({ error: friendlyReason(check.reason) });
        return;
      }
      if (!canTransition(proposal.state as IntroductionState, 'withdrawn')) {
        res.status(409).json({ error: 'This proposal can no longer be withdrawn in its current state.' });
        return;
      }

      const partRowsAll = await db
        .select()
        .from(s.introductionParticipants)
        .where(eq(s.introductionParticipants.proposalId, proposalId));
      const actorPart =
        partRowsAll.find((p) => p.userId === actor.userId) ||
        partRowsAll.find(
          (p) =>
            p.userId === null &&
            String(p.email || '').toLowerCase() === String(actor.email || '').toLowerCase(),
        );
      if (!actor.isSandbox && !actorPart) {
        res.status(403).json({ error: 'Only a designated participant may withdraw consent on this proposal.' });
        return;
      }

      const [withdrawn] = await db
        .update(s.introductionProposals)
        .set({ state: 'withdrawn', updatedAt: new Date(), version: sql`${s.introductionProposals.version} + 1` })
        .where(
          and(
            eq(s.introductionProposals.id, proposalId),
            eq(s.introductionProposals.state, proposal.state),
            eq(s.introductionProposals.version, proposal.version),
          ),
        )
        .returning({ id: s.introductionProposals.id });
      if (!withdrawn) {
        res.status(409).json({ error: 'The proposal changed while you were withdrawing. Refresh and try again.' });
        return;
      }
      if (actor.isSandbox) {
        await db
          .update(s.introductionParticipants)
          .set({ approvalStatus: 'withdrawn', respondedAt: new Date() })
          .where(and(eq(s.introductionParticipants.proposalId, proposalId), eq(s.introductionParticipants.role, 'requester')));
      } else {
        await db
          .update(s.introductionParticipants)
          .set({ approvalStatus: 'withdrawn', respondedAt: new Date() })
          .where(
            and(
              eq(s.introductionParticipants.proposalId, proposalId),
              or(
                eq(s.introductionParticipants.userId, actor.userId),
                and(
                  isNull(s.introductionParticipants.userId),
                  eq(sql`lower(${s.introductionParticipants.email})`, String(actor.email || '').toLowerCase()),
                ),
              ),
            ),
          );
      }
      const revokedRows = await db
        .update(s.consentRecords)
        .set({ revocationState: 'revoked' })
        .where(
          actor.isSandbox
            ? eq(s.consentRecords.proposalId, proposalId)
            : and(
                eq(s.consentRecords.proposalId, proposalId),
                eq(s.consentRecords.userId, actor.userId),
                eq(s.consentRecords.revocationState, 'active'),
              ),
        )
        .returning({ id: s.consentRecords.id });
      for (const row of revokedRows) {
        await db.insert(s.consentRevocations).values({
          id: `crev_${crypto.randomBytes(6).toString('hex')}`,
          consentRecordId: row.id,
          revokedByUserId: actor.userId,
          reason: 'Withdrew pre-disclosure consent via introduction withdrawal',
        });
      }

      await db.insert(s.introductionEvents).values({
        id: `ie_${crypto.randomBytes(5).toString('hex')}`,
        proposalId,
        fromState: proposal.state,
        toState: 'withdrawn',
        actorLabel: actor.displayName,
        summary: 'Consent withdrawn prior to identity release. Proposal closed cleanly.',
      });

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'consent.revoked',
        resourceType: 'introduction',
        resourceId: proposalId,
        summary: 'Withdrew pre-disclosure consent and revoked linked consent records.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      if (!actor.isSandbox) {
        notifyParticipants('proposal-withdrawn', proposalId, (email) => sendWithdrawalEmail(email, proposal.title));
      }
      const projected = await loadProjectedProposal(proposalId, actor.organizationId, actor);
      res.json({ introduction: projected });
    } catch {
      res.status(500).json({ error: 'Unable to withdraw consent.' });
    }
  });

  // Operator terminals: cancel / block / fail honour the state machine's promised
  // exit states (cancelled / blocked / failed), including the policy_check escape.
  async function operatorTerminal(req: AuthedRequest, res: Response, target: 'cancelled' | 'blocked' | 'failed'): Promise<void> {
    const actor = req.actor!;
    const idParsed = idParamSchema.safeParse(req.params);
    if (!idParsed.success) {
      res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
      return;
    }
    const proposalId = idParsed.data.id;
    const [proposal] = await db
      .select()
      .from(s.introductionProposals)
      .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.organizationId, actor.organizationId)));
    if (!proposal) {
      res.status(404).json({ error: 'Introduction proposal not found.' });
      return;
    }
    const from = proposal.state as IntroductionState;
    if (!canTransition(from, target)) {
      res.status(409).json({ error: `This proposal cannot move to ${target} from its current state.` });
      return;
    }
    const operator =
      proposal.createdByUserId === actor.userId ||
      actor.role === 'org_admin' ||
      (actor.isSandbox && actor.sandboxPersona === 'org_admin');
    if (!operator) {
      res.status(403).json({ error: 'Only the proposal creator or a workspace administrator may close this proposal.' });
      return;
    }
    await db
      .update(s.introductionProposals)
      .set({ state: target, updatedAt: new Date() })
      .where(eq(s.introductionProposals.id, proposalId));
    await db.insert(s.introductionEvents).values({
      id: `ie_${crypto.randomBytes(5).toString('hex')}`,
      proposalId,
      fromState: from,
      toState: target,
      actorLabel: actor.displayName,
      summary: `Operator moved proposal from ${from} to ${target}.`,
    });
    await appendAuditEvent({
      organizationId: actor.organizationId,
      actorUserId: actor.userId,
      actorLabel: actor.displayName,
      action: `introduction.${target}`,
      resourceType: 'introduction',
      resourceId: proposalId,
      outcome: 'allowed',
      summary: `Operator transition ${from} -> ${target}.`,
      correlationId: req.correlationId,
      isDemo: actor.isSandbox,
    });
    res.json({ ok: true, state: target });
  }

  router.post('/introductions/:id/cancel', async (req: AuthedRequest, res) => {
    try {
      await operatorTerminal(req, res, 'cancelled');
    } catch {
      res.status(500).json({ error: 'Unable to cancel introduction proposal.' });
    }
  });
  router.post('/introductions/:id/block', async (req: AuthedRequest, res) => {
    try {
      await operatorTerminal(req, res, 'blocked');
    } catch {
      res.status(500).json({ error: 'Unable to block introduction proposal.' });
    }
  });
  router.post('/introductions/:id/fail', async (req: AuthedRequest, res) => {
    try {
      await operatorTerminal(req, res, 'failed');
    } catch {
      res.status(500).json({ error: 'Unable to mark introduction proposal failed.' });
    }
  });

  // POST /api/v1/introductions/:id/contact-share (separate post-reveal permission!)
  router.post('/introductions/:id/contact-share', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const proposalId = idParsed.data.id;
      const shareParsed = z.object({ share: z.boolean().nullable().optional() }).optional().safeParse(req.body);
      if (!shareParsed.success) {
        res.status(400).json({ error: firstFieldMessage(shareParsed.error, 'Invalid contact share payload.') });
        return;
      }
      const share = Boolean(shareParsed.data?.share ?? false);

      const [proposal] = await db
        .select()
        .from(s.introductionProposals)
        .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.organizationId, actor.organizationId)));
      if (!proposal || !isRevealedState(proposal.state as IntroductionState)) {
        res.status(409).json({ error: 'Contact sharing can only be changed after mutual identity reveal.' });
        return;
      }
      // Consent is per participant: only a participant may flip their OWN contact-sharing
      // flag (sandbox previews keep acting as the requester) (R3-F-02).
      const myRole = await participantRoleFor(actor, proposalId);
      if (!actor.isSandbox && !myRole) {
        res.status(403).json({ error: 'Only a participant of this introduction may change contact sharing.' });
        return;
      }
      const shareRole = myRole || 'requester';

      await db
        .update(s.introductionParticipants)
        .set({ contactShared: share })
        .where(and(eq(s.introductionParticipants.proposalId, proposalId), eq(s.introductionParticipants.role, shareRole)));

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: share ? 'consent.contact_shared' : 'consent.contact_unshared',
        resourceType: 'introduction',
        resourceId: proposalId,
        summary: share ? 'Authorized direct email visibility inside introduction room.' : 'Disabled direct email visibility.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      const projected = await loadProjectedProposal(proposalId, actor.organizationId, actor);
      res.json({ introduction: projected });
    } catch {
      res.status(500).json({ error: 'Unable to update contact-sharing preference.' });
    }
  });

  // POST /api/v1/introductions/:id/messages
  router.post('/introductions/:id/messages', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const proposalId = idParsed.data.id;
      const msgParsed = z.object({ body: z.string().nullable().optional() }).optional().safeParse(req.body);
      if (!msgParsed.success) {
        res.status(400).json({ error: firstFieldMessage(msgParsed.error, 'Invalid message payload.') });
        return;
      }
      const body = String(msgParsed.data?.body ?? '').trim();
      if (!body || body.length > 2000) {
        res.status(400).json({ error: 'Message must be between 1 and 2000 characters.' });
        return;
      }
      const [room] = await db
        .select()
        .from(s.introductionRooms)
        .where(and(eq(s.introductionRooms.proposalId, proposalId), eq(s.introductionRooms.organizationId, actor.organizationId)));
      if (!room) {
        res.status(404).json({ error: 'Introduction room is not open yet.' });
        return;
      }
      const myRole = await participantRoleFor(actor, proposalId);
      if (!actor.isSandbox && !myRole) {
        res.status(403).json({ error: 'Only a participant of this introduction may post in its room.' });
        return;
      }

      const messageId = `msg_${crypto.randomBytes(6).toString('hex')}`;
      const [msg] = await db
        .insert(s.introductionMessages)
        .values({
          id: messageId,
          roomId: room.id,
          senderRole: myRole || 'requester',
          senderName: actor.displayName,
          body: encryptPiiField('introductionMessage.body', messageId, body),
        })
        .returning();

      res.status(201).json({ message: decryptIntroductionMessageRow(msg) });
    } catch {
      res.status(500).json({ error: 'Unable to send message.' });
    }
  });

  // POST /api/v1/introductions/:id/schedule
  router.post('/introductions/:id/schedule', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const proposalId = idParsed.data.id;
      const slotParsed = z.object({ slot: z.string().nullable().optional() }).optional().safeParse(req.body);
      if (!slotParsed.success) {
        res.status(400).json({ error: firstFieldMessage(slotParsed.error, 'Invalid meeting slot.') });
        return;
      }
      const slot = String(slotParsed.data?.slot ?? '').trim();
      if (!slot) {
        res.status(400).json({ error: 'Select a meeting slot.' });
        return;
      }
      const [proposal] = await db
        .select()
        .from(s.introductionProposals)
        .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.organizationId, actor.organizationId)));
      // Only an active (or already-scheduled) introduction may be scheduled: a completed
      // one must never re-enter meeting_scheduled (R3-F-04).
      if (!proposal || !(proposal.state === 'introduction_active' || proposal.state === 'meeting_scheduled')) {
        res.status(409).json({ error: 'Introduction must be active before scheduling.' });
        return;
      }
      const myRole = await participantRoleFor(actor, proposalId);
      if (!actor.isSandbox && !myRole) {
        res.status(403).json({ error: 'Only a participant of this introduction may schedule it.' });
        return;
      }
      await db
        .update(s.introductionProposals)
        .set({ state: 'meeting_scheduled', scheduledSlot: slot, updatedAt: new Date() })
        .where(eq(s.introductionProposals.id, proposalId));
      await db.insert(s.introductionEvents).values({
        id: `ie_${crypto.randomBytes(5).toString('hex')}`,
        proposalId,
        fromState: proposal.state,
        toState: 'meeting_scheduled',
        actorLabel: actor.displayName,
        summary: `Selected preferred meeting slot: ${slot} (no external calendar invite sent automatically).`,
      });
      const projected = await loadProjectedProposal(proposalId, actor.organizationId, actor);
      res.json({ introduction: projected });
    } catch {
      res.status(500).json({ error: 'Unable to schedule introduction.' });
    }
  });

  // POST /api/v1/introductions/:id/feedback
  router.post('/introductions/:id/feedback', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const proposalId = idParsed.data.id;
      const schema = z.object({
        rating: z.number().int().min(1).max(5),
        note: z.string().max(1000).optional().default(''),
        markCompleted: z.boolean().optional().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a rating between 1 and 5.') });
        return;
      }
      const [proposal] = await db
        .select()
        .from(s.introductionProposals)
        .where(and(eq(s.introductionProposals.id, proposalId), eq(s.introductionProposals.organizationId, actor.organizationId)));
      if (!proposal || !isRevealedState(proposal.state as IntroductionState)) {
        res.status(409).json({ error: 'Feedback is only available for active introductions.' });
        return;
      }
      // Only a participant may write feedback, and only on their own participant row (R3-F-05).
      const myRole = await participantRoleFor(actor, proposalId);
      if (!actor.isSandbox && !myRole) {
        res.status(403).json({ error: 'Only a participant of this introduction may leave feedback.' });
        return;
      }
      await db
        .update(s.introductionParticipants)
        .set({ feedbackRating: parsed.data.rating, feedbackNote: parsed.data.note })
        .where(and(eq(s.introductionParticipants.proposalId, proposalId), eq(s.introductionParticipants.role, myRole || 'requester')));
      if (parsed.data.markCompleted) {
        await db
          .update(s.introductionProposals)
          .set({ state: 'completed', updatedAt: new Date() })
          .where(eq(s.introductionProposals.id, proposalId));
      }
      try {
        const [counterparty] = await db
          .select({ personId: s.introductionParticipants.personId })
          .from(s.introductionParticipants)
          .where(and(eq(s.introductionParticipants.proposalId, proposalId), eq(s.introductionParticipants.role, 'counterparty')))
          .limit(1);
        let counterpartyPersonId = counterparty?.personId ?? null;
        if (!counterpartyPersonId && proposal.matchId) {
          const [matchRow] = await db
            .select({ personId: s.matchCandidates.personId })
            .from(s.matchCandidates)
            .where(eq(s.matchCandidates.id, proposal.matchId))
            .limit(1);
          counterpartyPersonId = matchRow?.personId ?? null;
        }
        if (counterpartyPersonId) {
          await recordIntroductionOutcome({
            actor,
            proposalId,
            counterpartyPersonId,
            rating: parsed.data.rating,
            isDemo: actor.isSandbox,
          });
        }
      } catch (err) {
        console.error('Introduction relationship compounding failed:', err instanceof Error ? err.message : err);
      }
      const projected = await loadProjectedProposal(proposalId, actor.organizationId, actor);
      res.json({ introduction: projected });
    } catch {
      res.status(500).json({ error: 'Unable to record feedback.' });
    }
  });

  // POST /api/v1/introductions/:id/brief (Gemini)
  router.post('/introductions/:id/brief', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await usageGate(res, actor.organizationId, 'ai_tasks', actor.userId))) return;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const proposalId = idParsed.data.id;
      const projected = await loadProjectedProposal(proposalId, actor.organizationId, actor);
      if (!projected || !projected.isRevealed) {
        res.status(409).json({ error: 'Introduction brief can only be generated after mutual reveal.' });
        return;
      }
      const myRole = await participantRoleFor(actor, proposalId);
      if (!actor.isSandbox && !myRole) {
        res.status(403).json({ error: 'Only a participant of this introduction may generate its brief.' });
        return;
      }
      const result = await draftIntroBriefWithAi({
        headline: projected.title,
        sector: projected.sectorLabel,
        region: projected.regionLabel,
        overlapReasons: projected.sharedOverlapReasons,
        participantLabels: projected.participants.map((p) => `${p.label} (${p.title || p.role})`),
      }, { organizationId: actor.organizationId, isDemo: actor.isSandbox });
      // The room is addressed by proposal id in this endpoint; resolve the
      // room id first so the brief's AAD stays bound to the actual row id.
      const [roomRow] = await db
        .select({ id: s.introductionRooms.id })
        .from(s.introductionRooms)
        .where(eq(s.introductionRooms.proposalId, proposalId));
      if (roomRow) {
        await db
          .update(s.introductionRooms)
          .set({
            brief: encryptPiiField('introductionRoom.brief', roomRow.id, result.data.brief),
            suggestedTopics: result.data.suggestedTopics,
          })
          .where(eq(s.introductionRooms.id, roomRow.id));
      }
      if (!(await consumeUsage(res, actor.organizationId, 'ai_tasks', 1, actor.userId))) return;
      res.json({ ...result.data, model: result.model });
    } catch (err) {
      if (err instanceof AiUnavailableError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to generate introduction brief.' });
    }
  });

  return router;
}
