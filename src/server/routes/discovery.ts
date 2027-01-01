import crypto from 'node:crypto';
import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { db } from '../../db/index.ts';
import { pageMeta, parsePageQuery } from '../pagination.ts';
import * as s from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { evaluateMatch, sanitizeUntrustedText, type ExclusionRule, type MatchEvaluation, type MatchSignal } from '../../domain/matchEngine.ts';
import { blockedEntityDecision, matchesSuppression, type BlockRule } from '../../domain/edgeFallbacks.ts';
import { canonicalTokens, overlapCoefficient } from '../../domain/textSimilarity.ts';
import { modeAllows, type DiscoveryMode } from '../../domain/discoveryModes.ts';
import { bestPaths, computeCentrality, recommendConnectors, type GraphPath } from '../../domain/graphEngine.ts';
import { noveltyScore, rankCandidates, type FeedbackSummary } from '../../domain/rankingEngine.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { consumeUsage, usageGate } from '../services/entitlements.ts';
import { explainMatchWithAi, AiUnavailableError } from '../services/ai.ts';
import {
  computePathsFromSelf,
  ensureSelfPerson,
  loadActorGraph,
  persistRelationshipPaths,
  refreshRelationshipHealth,
} from '../services/relationshipGraph.ts';
import {
  loadFeedbackSummary,
  persistMatchExplanations,
  recomputeCandidateRank,
  rerankIntentCandidates,
  upsertMatchCandidateWithExplanations,
} from '../services/ranking.ts';
import { rankDiscoveryQuery } from '../services/search.ts';
import { getDiscoveryMatchAnalytics } from '../services/matchAnalytics.ts';

const MODES = ['intent', 'relationship', 'internal_network', 'federated', 'event_ecosystem', 'serendipity', 'offer_reciprocal'] as const;

function exclusionRuleType(value: string): ExclusionRule['type'] {
  if (value === 'industry' || value === 'geography' || value === 'company' || value === 'person' || value === 'category') return value;
  return 'category';
}

async function loadEventRsvpUserIds(orgId: string): Promise<Set<string>> {
  const events = await db
    .select({ id: s.salonEvents.id })
    .from(s.salonEvents)
    .where(and(eq(s.salonEvents.organizationId, orgId), eq(s.salonEvents.matchingEnabled, true)));
  if (events.length === 0) return new Set();
  const rsvps = await db
    .select({ userId: s.salonEventRsvps.userId })
    .from(s.salonEventRsvps)
    .where(
      and(
        inArray(s.salonEventRsvps.eventId, events.map((e) => e.id)),
        eq(s.salonEventRsvps.status, 'attending'),
        eq(s.salonEventRsvps.openToBlindMatch, true),
      ),
    );
  return new Set(rsvps.map((r) => r.userId));
}

export function createDiscoveryRouter(): Router {
  const router = createSafeRouter();

  // GET /api/v1/discover
  router.get('/discover', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const querySchema = z.object({
        mode: z.preprocess((v) => (v === undefined || v === '' ? undefined : v), z.enum(MODES).default('intent')),
        q: z.string().optional().default(''),
        industry: z.string().optional().default(''),
        region: z.string().optional().default(''),
      });
      const queryParsed = querySchema.safeParse(req.query);
      if (!queryParsed.success) {
        res.status(400).json({ error: firstFieldMessage(queryParsed.error, 'Invalid discovery query.') });
        return;
      }
      const mode = queryParsed.data.mode as DiscoveryMode;
      const q = queryParsed.data.q.trim();
      const industry = queryParsed.data.industry.trim().toLowerCase();
      const region = queryParsed.data.region.trim().toLowerCase();
      const page = parsePageQuery(req.query, { defaultLimit: 50, maxLimit: 200 });
      if (!page.ok) {
        res.status(400).json({ error: page.error });
        return;
      }

      const [runs, blockRows, supRows, offerRows, eventRsvpUserIds] = await Promise.all([
        db.select().from(s.discoveryRuns).where(eq(s.discoveryRuns.organizationId, actor.organizationId)).orderBy(desc(s.discoveryRuns.createdAt)).limit(5),
        db.select().from(s.blocks).where(eq(s.blocks.userId, actor.userId)),
        db.select().from(s.suppressionRules).where(and(eq(s.suppressionRules.organizationId, actor.organizationId), eq(s.suppressionRules.active, true))),
        db.select().from(s.offers).where(and(eq(s.offers.organizationId, actor.organizationId), eq(s.offers.userId, actor.userId), eq(s.offers.status, 'active'))),
        loadEventRsvpUserIds(actor.organizationId),
      ]);
      const graphData = await loadActorGraph(actor);
      const blockRules: BlockRule[] = blockRows.map((b) => ({ targetType: b.targetType as BlockRule['targetType'], targetValue: b.targetValue }));
      const selfPerson = graphData.selfId ? graphData.people.get(graphData.selfId) ?? null : null;
      const directNeighbors = new Set<string>();
      if (graphData.selfId) {
        for (const entry of graphData.graph.get(graphData.selfId) ?? []) directNeighbors.add(entry.neighbor);
      }
      const actorOfferTokens = canonicalTokens(offerRows.flatMap((o) => [o.title, o.category, o.description]).join(' '));

      const visiblePeople = [...graphData.people.values()];
      const allCandidates = visiblePeople.map((p) => {
        const co = p.companyId ? graphData.companies.get(p.companyId) : null;
        const paths = graphData.selfId && graphData.selfId !== p.id
          ? bestPaths(graphData.graph, graphData.selfId, p.id, { maxHops: 4, maxPaths: 1 })
          : [];
        return { p, co, paths };
      });

      const items = allCandidates
        .filter(({ p }) => p.linkedUserId !== actor.userId && p.id !== selfPerson?.id)
        .filter(({ p, co }) => {
          const suppression = matchesSuppression(
            { id: p.id, email: p.email, companyName: co?.name ?? null, industry: p.industry },
            supRows,
            actor.userId,
          );
          if (suppression.suppressed) return false;
          return !blockedEntityDecision(
            {
              id: p.id,
              fullName: p.fullName,
              email: p.email,
              companyId: p.companyId,
              companyName: co?.name ?? null,
              industry: p.industry,
              region: p.region,
            },
            blockRules,
          ).blocked;
        })
        .filter(({ p, paths }) =>
          modeAllows(
            mode,
            {
              id: p.id,
              linkedUserId: p.linkedUserId,
              isFederated: p.isFederated,
              nodeKind: p.nodeKind,
              directNeighbor: directNeighbors.has(p.id),
              hasWarmPath: paths.length > 0,
            },
            { eventRsvpUserIds },
          ),
        )
        .filter(({ p }) => {
          if (mode !== 'offer_reciprocal') return true;
          const needs = canonicalTokens([...p.declaredNeeds, ...p.expertise].join(' '));
          return actorOfferTokens.length > 0 && needs.length > 0 && overlapCoefficient(actorOfferTokens, needs) > 0;
        })
        .filter(({ p, co }) => {
          if (industry && !p.industry.toLowerCase().includes(industry)) return false;
          if (region && !p.region.toLowerCase().includes(region)) return false;
          if (!q) return true;
          const hay = [p.anonymizedDescriptor, p.industry, p.region, ...p.expertise, ...p.declaredOffers, co?.anonymizedLabel ?? ''].join(' ').toLowerCase();
          return canonicalTokens(q).some((token) => hay.includes(token));
        })
        .map(({ p, co, paths }) => {
          const isDirect = directNeighbors.has(p.id);
          const showIdentity = isDirect || p.nodeKind !== 'person';
          return {
            id: p.id,
            isIdentityVisible: showIdentity,
            displayLabel: showIdentity ? p.fullName : p.anonymizedDescriptor,
            organizationLabel: showIdentity ? co?.name || '' : co?.anonymizedLabel || 'Undisclosed organization',
            industry: p.industry,
            region: p.region,
            seniority: p.seniority,
            nodeKind: p.nodeKind,
            expertise: p.expertise,
            declaredOffers: p.declaredOffers,
            availability: p.availability,
            verificationStatus: p.verificationStatus,
            isFederated: p.isFederated,
            federatedNetworkName: p.federatedNetworkName,
            hasDirectConnection: isDirect,
            hasWarmPath: paths.length > 0,
            lastConfirmedAt: p.lastConfirmedAt,
            isDemo: p.isDemo,
          };
        });

      const ordered = q ? rankDiscoveryQuery(q, items) : items;
      // Browsing/searching the discovery lens is a read and is intentionally NOT
      // metered: an explicit POST /discover/run is the billable discovery action.
      const pageItems = ordered.slice(page.offset, page.offset + page.limit);
      res.json({
        mode,
        results: pageItems,
        recentRuns: runs,
        ...pageMeta(ordered.length, page.limit, page.offset, pageItems.length),
      });
    } catch (err) {
      console.error('GET /discover failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to run discovery query.' });
    }
  });

  // POST /api/v1/discover/run
  router.post('/discover/run', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await usageGate(res, actor.organizationId, 'discovery_runs', actor.userId))) return;
      const schema = z.object({
        intentId: z.string().min(2),
        mode: z.enum(MODES).default('intent'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Select an active intention to run discovery.') });
        return;
      }
      const mode = parsed.data.mode as DiscoveryMode;

      const [intent] = await db
        .select()
        .from(s.intents)
        .where(and(eq(s.intents.id, parsed.data.intentId), eq(s.intents.organizationId, actor.organizationId)));
      if (!intent) {
        res.status(404).json({ error: 'Intention not found.' });
        return;
      }

      const [exclusions, constraintRows, supRows, blockRows, offerRows, eventRsvpUserIds, feedbackSummary] = await Promise.all([
        db.select().from(s.intentExclusions).where(eq(s.intentExclusions.intentId, intent.id)),
        db.select().from(s.intentConstraints).where(eq(s.intentConstraints.intentId, intent.id)),
        db.select().from(s.suppressionRules).where(and(eq(s.suppressionRules.organizationId, actor.organizationId), eq(s.suppressionRules.active, true))),
        db.select().from(s.blocks).where(eq(s.blocks.userId, actor.userId)),
        db.select().from(s.offers).where(and(eq(s.offers.organizationId, actor.organizationId), eq(s.offers.userId, actor.userId), eq(s.offers.status, 'active'))),
        loadEventRsvpUserIds(actor.organizationId),
        loadFeedbackSummary(actor.organizationId, actor.userId),
      ]);
      const graphData = await loadActorGraph(actor);
      const blockRules: BlockRule[] = blockRows.map((b) => ({ targetType: b.targetType as BlockRule['targetType'], targetValue: b.targetValue }));
      const directNeighbors = new Set<string>();
      if (graphData.selfId) {
        for (const entry of graphData.graph.get(graphData.selfId) ?? []) directNeighbors.add(entry.neighbor);
      }
      const personIds = [...graphData.people.values()].filter((p) => p.nodeKind === 'person' && p.linkedUserId !== actor.userId).map((p) => p.id);
      const pathsByTarget = computePathsFromSelf(graphData.graph, graphData.selfId, personIds);
      const actorOfferTokens = canonicalTokens(offerRows.flatMap((o) => [o.title, o.category, o.description]).join(' '));

      const exclusionRules: ExclusionRule[] = exclusions.map((e) => ({ type: exclusionRuleType(e.exclusionType), value: e.value }));
      const constraints = constraintRows.map((c) => ({
        field: c.field as 'seniority' | 'orgSize' | 'industry' | 'geography' | 'availability' | 'verificationStatus' | 'expertiseCount',
        operator: c.operator as 'equals' | 'not_equals' | 'in' | 'gte' | 'lte' | 'contains_any',
        value: c.value,
        required: c.required,
      }));

      const now = Date.now();
      const evaluated: Array<{
        person: typeof s.people.$inferSelect;
        company: typeof s.companies.$inferSelect | null;
        paths: GraphPath[];
        freshnessDays: number;
        evaluation: MatchEvaluation;
        connectorId: string | null;
      }> = [];
      let suppressedCount = 0;

      for (const p of graphData.people.values()) {
        if (p.linkedUserId === actor.userId || p.nodeKind !== 'person') continue;
        const co = p.companyId ? graphData.companies.get(p.companyId) ?? null : null;
        const suppression = matchesSuppression(
          { id: p.id, email: p.email, companyName: co?.name ?? null, industry: p.industry },
          supRows,
          actor.userId,
        );
        const blockDecision = blockedEntityDecision(
          {
            id: p.id,
            fullName: p.fullName,
            email: p.email,
            companyId: p.companyId,
            companyName: co?.name ?? null,
            industry: p.industry,
            region: p.region,
          },
          blockRules,
        );
        if (suppression.suppressed || blockDecision.blocked) {
          suppressedCount += 1;
          continue;
        }
        const paths = pathsByTarget.get(p.id) ?? [];
        const hasWarmPath = paths.length > 0;
        if (
          !modeAllows(
            mode,
            {
              id: p.id,
              linkedUserId: p.linkedUserId,
              isFederated: p.isFederated,
              nodeKind: p.nodeKind,
              directNeighbor: directNeighbors.has(p.id),
              hasWarmPath,
            },
            { eventRsvpUserIds },
          )
        ) {
          continue;
        }
        if (mode === 'offer_reciprocal') {
          const needs = canonicalTokens([...p.declaredNeeds, ...p.expertise].join(' '));
          if (actorOfferTokens.length === 0 || needs.length === 0 || overlapCoefficient(actorOfferTokens, needs) <= 0) continue;
        }
        const freshnessDays = Math.max(1, Math.floor((now - new Date(p.lastConfirmedAt).getTime()) / 86_400_000));
        const ev = evaluateMatch(
          {
            title: intent.title,
            description: intent.description,
            category: intent.category,
            industries: intent.industries,
            geographies: intent.geographies,
            seniority: intent.seniority,
            expertise: intent.expertise,
            desiredOutcome: intent.desiredOutcome,
            exclusions: exclusions.map((e) => e.value),
            orgSize: intent.orgSize,
            exclusionRules,
            constraints,
            actorOffers: offerRows.flatMap((o) => [o.title, o.category, o.description]),
          },
          {
            id: p.id,
            anonymizedDescriptor: p.anonymizedDescriptor,
            industry: p.industry,
            region: p.region,
            seniority: p.seniority,
            expertise: p.expertise,
            declaredOffers: p.declaredOffers,
            declaredNeeds: p.declaredNeeds,
            availability: p.availability,
            verificationStatus: p.verificationStatus as 'confirmed' | 'user_declared' | 'licensed_third_party' | 'inferred' | 'unverified',
            hasWarmPath,
            pathHops: paths[0]?.hopCount,
            freshnessDays,
            visibilityScope: p.visibilityScope,
            companyName: co?.name,
            companyId: p.companyId,
            orgSize: co?.sizeTier ?? null,
            pathScore: paths[0]?.score ?? 0,
          },
        );
        if (!ev.eligible) {
          suppressedCount += 1;
          continue;
        }
        if (ev.compositeScore < 55) continue;
        evaluated.push({ person: p, company: co, paths, freshnessDays, evaluation: ev, connectorId: paths[0]?.connectorId ?? null });
      }

      // Load existing candidates BEFORE ranking: the novelty signal inside the
      // rankCandidates mapper reads `existingByPerson`, and the weekly cap uses
      // `weeklyCount`. Declaring these after the mapper was a temporal-dead-zone
      // ReferenceError that crashed serendipity runs with eligible candidates.
      const existingRows = await db
        .select({ id: s.matchCandidates.id, personId: s.matchCandidates.personId, status: s.matchCandidates.status, createdAt: s.matchCandidates.createdAt })
        .from(s.matchCandidates)
        .where(and(eq(s.matchCandidates.organizationId, actor.organizationId), eq(s.matchCandidates.intentId, intent.id)));
      const existingByPerson = new Map(existingRows.map((r) => [r.personId, r]));
      const weeklyCount = existingRows.filter((r) => r.createdAt.getTime() >= now - 7 * 86_400_000).length;
      let remainingNew = Math.max(0, intent.maxWeeklyRecommendations - weeklyCount);

      const priority = (intent.priority as 'high' | 'medium' | 'low') ?? 'medium';
      const ranked = rankCandidates(
        evaluated.map((item) => ({
          personId: item.person.id,
          personLabel: sanitizeUntrustedText(item.person.anonymizedDescriptor, 160),
          companyId: item.person.companyId,
          industry: item.person.industry,
          expertise: item.person.expertise,
          compositeScore: item.evaluation.compositeScore,
          freshnessDays: item.freshnessDays,
          priority,
          feedback: feedbackSummary.get(item.person.id) as FeedbackSummary | undefined,
          pathScore: item.paths[0]?.score ?? 0,
          noveltyHint:
            mode === 'serendipity'
              ? noveltyScore({
                  freshnessDays: item.freshnessDays,
                  feedback: feedbackSummary.get(item.person.id) as FeedbackSummary | undefined,
                  timesSeen: existingByPerson.has(item.person.id) ? 1 : 0,
                  hasWarmPath: item.paths.length > 0,
                  compositeScore: item.evaluation.compositeScore,
                })
              : 0,
        })),
      );
      const rankByPerson = new Map(ranked.map((r) => [r.personId, r]));
      const orderedItems = evaluated
        .filter((item) => {
          const rank = rankByPerson.get(item.person.id);
          if (!rank) return false;
          if (rank.excluded) {
            suppressedCount += 1;
            return false;
          }
          return true;
        })
        .sort((a, b) => {
          const ra = rankByPerson.get(a.person.id);
          const rb = rankByPerson.get(b.person.id);
          return (rb?.rankScore ?? 0) - (ra?.rankScore ?? 0) || b.evaluation.compositeScore - a.evaluation.compositeScore || a.person.id.localeCompare(b.person.id);
        });

      let createdOrUpdated = 0;
      for (const item of orderedItems) {
        const existing = existingByPerson.get(item.person.id);
        if (existing?.status === 'suppressed') continue;
        if (!existing) {
          if (remainingNew <= 0) {
            suppressedCount += 1;
            continue;
          }
          remainingNew -= 1;
        }
        const rank = rankByPerson.get(item.person.id);
        await upsertMatchCandidateWithExplanations({
          orgId: actor.organizationId,
          userId: actor.userId,
          intentId: intent.id,
          personId: item.person.id,
          connectorPersonId: item.connectorId,
          discoveryMode: mode,
          evaluation: item.evaluation,
          rankScore: rank?.rankScore ?? item.evaluation.compositeScore,
          freshnessDays: item.freshnessDays,
          isDemo: actor.isSandbox,
        });
        createdOrUpdated += 1;
      }

      const runId = `disc_${crypto.randomBytes(6).toString('hex')}`;
      const [run] = await db
        .insert(s.discoveryRuns)
        .values({
          id: runId,
          organizationId: actor.organizationId,
          userId: actor.userId,
          intentId: intent.id,
          mode,
          queryText: intent.title,
          candidatesFound: createdOrUpdated,
          suppressedCount,
          status: 'completed',
          isDemo: actor.isSandbox,
        })
        .returning();

      const [discAgent] = await db
        .select({ id: s.agents.id })
        .from(s.agents)
        .where(eq(s.agents.organizationId, actor.organizationId))
        .limit(1);
      if (discAgent) {
        await db.insert(s.agentTasks).values({
          id: `tsk_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          agentId: discAgent.id,
          userId: actor.userId,
          traceId: `tr_${crypto.randomBytes(4).toString('hex')}`,
          taskType: 'discovery_run',
          purpose: `Discover candidates for "${intent.title}"`,
          source: `Mode: ${mode}`,
          status: 'completed',
          policyCheckResult: 'allowed',
          summary: `Evaluated candidates in ${mode} mode: ${createdOrUpdated} ranked matches, ${suppressedCount} suppressed by exclusions/blocks/never_match/caps.`,
          latencyMs: 95,
          isDemo: actor.isSandbox,
        });
      }

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'discovery.run',
        resourceType: 'intent',
        resourceId: intent.id,
        summary: `Discovery (${mode}) found ${createdOrUpdated} matches and suppressed ${suppressedCount}.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      // One billable run per persisted discovery_runs row; the stable key makes
      // a retried charge for the same run idempotent at the usage_events boundary.
      if (!(await consumeUsage(res, actor.organizationId, 'discovery_runs', 1, actor.userId, `discovery-run:${runId}`))) return;

      res.json({ run, candidatesFound: createdOrUpdated, suppressedCount });
    } catch (err) {
      console.error('POST /discover/run failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to run discovery.' });
    }
  });

  // MATCHES
  router.get('/matches/analytics', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const qp = z.object({
        days: z.coerce.number().int().min(1).max(365).default(30),
      }).safeParse(req.query);
      if (!qp.success) {
        res.status(400).json({ error: firstFieldMessage(qp.error, 'Invalid analytics query.') });
        return;
      }
      const analytics = await getDiscoveryMatchAnalytics(actor.organizationId, qp.data.days);
      res.json({ analytics });
    } catch (err) {
      console.error('GET /matches/analytics failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load match analytics.' });
    }
  });

  router.get('/matches', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const page = parsePageQuery(req.query, { defaultLimit: 200, maxLimit: 200 });
      if (!page.ok) {
        res.status(400).json({ error: page.error });
        return;
      }
      const querySchema = z.object({
        status: z.string().max(40).optional(),
        intentId: z.string().max(256).optional(),
        minScore: z.coerce.number().min(0).max(100).optional(),
      });
      const qp = querySchema.safeParse(req.query);
      if (!qp.success) {
        res.status(400).json({ error: firstFieldMessage(qp.error, 'Invalid match filters.') });
        return;
      }
      const conditions = [eq(s.matchCandidates.organizationId, actor.organizationId)];
      if (qp.data.status) conditions.push(eq(s.matchCandidates.status, qp.data.status));
      if (qp.data.intentId) conditions.push(eq(s.matchCandidates.intentId, qp.data.intentId));
      const rows = await db
        .select()
        .from(s.matchCandidates)
        .where(and(...conditions))
        .orderBy(desc(s.matchCandidates.rankScore), desc(s.matchCandidates.compositeScore), asc(s.matchCandidates.id));
      const now = Date.now();
      const activeRows = rows.filter((row) => {
        if (row.expiresAt && row.expiresAt.getTime() < now && !['dismissed', 'suppressed', 'proposed'].includes(row.status)) return false;
        if (qp.data.minScore !== undefined && row.rankScore < qp.data.minScore && row.compositeScore < qp.data.minScore) return false;
        return true;
      });
      const [intents, ppl] = await Promise.all([
        db.select({ id: s.intents.id, title: s.intents.title, category: s.intents.category }).from(s.intents).where(eq(s.intents.organizationId, actor.organizationId)),
        db.select({ id: s.people.id, anonymizedDescriptor: s.people.anonymizedDescriptor, industry: s.people.industry, region: s.people.region, verificationStatus: s.people.verificationStatus }).from(s.people).where(eq(s.people.organizationId, actor.organizationId)),
      ]);
      const iMap = new Map(intents.map((i) => [i.id, i]));
      const pMap = new Map(ppl.map((p) => [p.id, p]));
      const pageRows = activeRows.slice(page.offset, page.offset + page.limit);
      const matchIds = pageRows.map((r) => r.id);
      const explanationRows = matchIds.length > 0
        ? await db.select().from(s.matchExplanations).where(inArray(s.matchExplanations.matchId, matchIds))
        : [];
      const explanationsByMatch = new Map<string, Array<{ reason: string; evidenceSource: string; isInferred: boolean }>>();
      for (const row of explanationRows) {
        const list = explanationsByMatch.get(row.matchId) ?? [];
        list.push({ reason: row.reason, evidenceSource: row.evidenceSource, isInferred: row.isInferred });
        explanationsByMatch.set(row.matchId, list);
      }
      res.json({
        matches: pageRows.map((m) => ({
          ...m,
          intentTitle: iMap.get(m.intentId)?.title || 'Objective',
          intentCategory: iMap.get(m.intentId)?.category || 'general',
          anonymizedDescriptor: pMap.get(m.personId)?.anonymizedDescriptor || 'Qualified professional',
          industry: pMap.get(m.personId)?.industry || '',
          region: pMap.get(m.personId)?.region || '',
          hasConnectorPath: Boolean(m.connectorPersonId),
          explanations: explanationsByMatch.get(m.id) ?? [],
        })),
        total: activeRows.length,
        limit: page.limit,
        offset: page.offset,
      });
    } catch {
      res.status(500).json({ error: 'Unable to load matches.' });
    }
  });

  router.post('/matches/:id/feedback', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: z.string().min(1).max(256).regex(/^[^\x00-\x1F\x7F]+$/) }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid match reference.') });
        return;
      }
      const matchId = paramsParsed.data.id;
      const schema = z.object({
        verdict: z.enum(['relevant', 'not_relevant', 'false_positive', 'duplicate', 'exclude_entity']),
        note: z.string().max(600).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid feedback verdict.') });
        return;
      }
      const [match] = await db
        .select()
        .from(s.matchCandidates)
        .where(and(eq(s.matchCandidates.id, matchId), eq(s.matchCandidates.organizationId, actor.organizationId)));
      if (!match) {
        res.status(404).json({ error: 'Match not found.' });
        return;
      }

      await db.insert(s.matchFeedback).values({
        id: `mf_${crypto.randomBytes(6).toString('hex')}`,
        matchId,
        userId: actor.userId,
        verdict: parsed.data.verdict,
        note: parsed.data.note,
        isDemo: actor.isSandbox,
      });

      const nextStatus =
        parsed.data.verdict === 'relevant'
          ? 'saved'
          : parsed.data.verdict === 'exclude_entity'
            ? 'suppressed'
            : 'dismissed';
      await db.update(s.matchCandidates).set({ status: nextStatus }).where(eq(s.matchCandidates.id, matchId));

      if (parsed.data.verdict === 'exclude_entity') {
        await db.insert(s.suppressionRules).values({
          id: `sup_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          subjectKey: actor.userId,
          counterpartyKey: match.personId,
          ruleReason: 'user_block',
          active: true,
          isDemo: actor.isSandbox,
        });
      }

      if (parsed.data.verdict === 'not_relevant' || parsed.data.verdict === 'false_positive') {
        const feedbackRows = await db
          .select({ verdict: s.matchFeedback.verdict, personId: s.matchCandidates.personId })
          .from(s.matchFeedback)
          .innerJoin(s.matchCandidates, eq(s.matchFeedback.matchId, s.matchCandidates.id))
          .where(and(eq(s.matchCandidates.organizationId, actor.organizationId), eq(s.matchFeedback.userId, actor.userId)));
        const negativeForPerson = feedbackRows.filter(
          (r) => r.personId === match.personId && (r.verdict === 'not_relevant' || r.verdict === 'false_positive'),
        ).length;
        if (negativeForPerson >= 2) {
          const [existingRule] = await db
            .select({ id: s.suppressionRules.id })
            .from(s.suppressionRules)
            .where(
              and(
                eq(s.suppressionRules.organizationId, actor.organizationId),
                eq(s.suppressionRules.subjectKey, actor.userId),
                eq(s.suppressionRules.counterpartyKey, match.personId),
                eq(s.suppressionRules.ruleReason, 'repeated_decline'),
                eq(s.suppressionRules.active, true),
              ),
            )
            .limit(1);
          if (!existingRule) {
            await db.insert(s.suppressionRules).values({
              id: `sup_${crypto.randomBytes(6).toString('hex')}`,
              organizationId: actor.organizationId,
              subjectKey: actor.userId,
              counterpartyKey: match.personId,
              ruleReason: 'repeated_decline',
              active: true,
              isDemo: actor.isSandbox,
            });
          }
        }
      }

      const rankScore = await recomputeCandidateRank(matchId, actor.organizationId, actor.userId);
      res.json({ ok: true, status: nextStatus, rankScore });
    } catch {
      res.status(500).json({ error: 'Unable to submit feedback.' });
    }
  });

  router.post('/matches/:id/explain', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: z.string().min(1).max(256).regex(/^[^\x00-\x1F\x7F]+$/) }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid match reference.') });
        return;
      }
      const matchId = paramsParsed.data.id;
      const [match] = await db
        .select()
        .from(s.matchCandidates)
        .where(and(eq(s.matchCandidates.id, matchId), eq(s.matchCandidates.organizationId, actor.organizationId)));
      if (!match) {
        res.status(404).json({ error: 'Match not found.' });
        return;
      }
      if (!(await usageGate(res, actor.organizationId, 'ai_tasks', actor.userId))) return;
      const [intent] = await db.select().from(s.intents).where(eq(s.intents.id, match.intentId));
      const [person] = await db.select().from(s.people).where(eq(s.people.id, match.personId));
      const result = await explainMatchWithAi({
        intentTitle: intent?.title || 'Relationship objective',
        anonymizedDescriptor: person?.anonymizedDescriptor || 'Qualified professional',
        signals: match.signals.map((sg) => ({
          label: sg.label,
          score: sg.score,
          provenance: sg.provenance,
          rationale: sg.rationale,
        })),
      }, { organizationId: actor.organizationId, isDemo: actor.isSandbox });
      if (!(await consumeUsage(res, actor.organizationId, 'ai_tasks', 1, actor.userId))) return;
      await db
        .update(s.matchCandidates)
        .set({ aiExplanation: result.data.explanation })
        .where(eq(s.matchCandidates.id, matchId));
      await persistMatchExplanations(
        matchId,
        match.signals.map((signal) => ({ ...signal, provenance: signal.provenance as MatchSignal['provenance'] })),
        actor.isSandbox,
      );
      res.json({ ...result.data, model: result.model });
    } catch (err) {
      if (err instanceof AiUnavailableError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to generate explanation.' });
    }
  });

  // NETWORK GRAPH (6 viewing modes + strict visibility isolation)
  router.get('/network', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const querySchema = z.object({
        mode: z.preprocess((v) => (v === undefined || v === '' ? undefined : v), z.enum(['individual', 'organizational', 'team', 'opportunity', 'intro_path', 'development']).default('individual')),
        q: z.string().optional().default(''),
        depth: z.preprocess((v) => (v === undefined ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined), z.number().optional()),
      });
      const queryParsed = querySchema.safeParse(req.query);
      if (!queryParsed.success) {
        res.status(400).json({ error: firstFieldMessage(queryParsed.error, 'Invalid network query.') });
        return;
      }
      const mode = queryParsed.data.mode;
      const q = queryParsed.data.q.trim().toLowerCase();
      const depthRaw = queryParsed.data.depth ?? NaN;
      const depth = Number.isFinite(depthRaw) ? Math.min(6, Math.max(1, Math.floor(depthRaw))) : 3;

      const graphData = await loadActorGraph(actor);
      const centrality = computeCentrality(graphData.graph);
      const selfNode = graphData.selfId ? graphData.people.get(graphData.selfId) ?? null : null;
      const hopById = new Map<string, number>();
      if (graphData.selfId) {
        hopById.set(graphData.selfId, 0);
        for (const person of graphData.people.values()) {
          if (person.id === graphData.selfId) continue;
          const paths = bestPaths(graphData.graph, graphData.selfId, person.id, { maxHops: 6, maxPaths: 1 });
          if (paths[0]) hopById.set(person.id, paths[0].hopCount);
        }
      }

      const visiblePeople = [...graphData.people.values()];
      const nodes = visiblePeople
        .filter((p) => {
          const hop = hopById.get(p.id);
          if (mode === 'team') return p.companyId === selfNode?.companyId;
          if (mode === 'individual') return (hop ?? 9) <= Math.min(2, depth);
          if (mode === 'opportunity') return p.isFederated || p.nodeKind !== 'person' || p.id === graphData.selfId;
          if (mode === 'intro_path') return (hop ?? 9) <= Math.min(3, depth);
          return true;
        })
        .filter((p) => {
          if (!q) return true;
          const co = p.companyId ? graphData.companies.get(p.companyId) : null;
          return (
            p.fullName.toLowerCase().includes(q) ||
            p.industry.toLowerCase().includes(q) ||
            p.region.toLowerCase().includes(q) ||
            (co?.name.toLowerCase().includes(q) ?? false)
          );
        })
        .map((p) => {
          const co = p.companyId ? graphData.companies.get(p.companyId) : null;
          const cent = centrality.get(p.id);
          return {
            id: p.id,
            label: p.fullName,
            title: p.title,
            company: co?.name || '',
            industry: p.industry,
            region: p.region,
            nodeKind: p.nodeKind,
            hop: hopById.get(p.id) ?? 3,
            isSelf: p.id === graphData.selfId,
            isFederated: p.isFederated,
            visibilityScope: p.visibilityScope,
            verificationStatus: p.verificationStatus,
            source: p.source,
            expertise: p.expertise,
            lastConfirmedAt: p.lastConfirmedAt,
            isDemo: p.isDemo,
            degree: cent?.degree ?? 0,
            pagerank: cent?.pagerank ?? 0,
            betweenness: cent?.betweenness ?? 0,
          };
        });

      const nodeIdSet = new Set(nodes.map((n) => n.id));
      const edges = graphData.edges
        .filter((e) => nodeIdSet.has(e.from) && nodeIdSet.has(e.to))
        .map((e) => ({
          id: e.id,
          source: e.from,
          target: e.to,
          relationshipType: e.relationshipType ?? '',
          strength: e.strength,
          verificationStatus: e.verificationStatus,
          provenanceSource: e.source ?? '',
          visibilityScope: e.visibilityScope ?? '',
          confidence: e.confidence,
        }));

      res.json({
        mode,
        centerNodeId: graphData.selfId ?? '',
        nodes,
        edges,
        hiddenPrivateCount: 0,
      });
    } catch (err) {
      console.error('GET /network failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load relationship graph.' });
    }
  });

  // GET /api/v1/network/insights
  router.get('/network/insights', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const graphData = await loadActorGraph(actor);
      const centrality = computeCentrality(graphData.graph);
      const selfId = graphData.selfId;
      const targetIds = [...graphData.people.values()]
        .filter((p) => p.id !== selfId && p.nodeKind === 'person')
        .map((p) => p.id);
      const connectorRows = selfId ? recommendConnectors(graphData.graph, selfId, targetIds, { maxHops: 4, limit: 10 }) : [];
      const health = await refreshRelationshipHealth(actor.organizationId);
      const bands = { warm: 0, steady: 0, cooling: 0, dormant: 0 };
      for (const h of Object.values(health)) {
        if (h.band in bands) bands[h.band as keyof typeof bands] += 1;
      }
      const centralityRows = [...centrality.entries()]
        .map(([personId, c]) => ({
          personId,
          label: graphData.people.get(personId)?.fullName ?? 'Unknown',
          ...c,
        }))
        .sort((a, b) => b.pagerank - a.pagerank || a.personId.localeCompare(b.personId))
        .slice(0, 10);
      res.json({
        topConnectors: connectorRows.map((row) => ({
          ...row,
          label: graphData.people.get(row.personId)?.fullName ?? 'Unknown',
        })),
        centrality: centralityRows,
        health: bands,
      });
    } catch (err) {
      console.error('GET /network/insights failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to compute network insights.' });
    }
  });

  // GET /api/v1/network/paths/:personId (weighted multi-path engine + cache)
  router.get('/network/paths/:personId', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ personId: z.string().min(1).max(256).regex(/^[^\x00-\x1F\x7F]+$/) }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid person reference.') });
        return;
      }
      const targetId = paramsParsed.data.personId;
      const graphData = await loadActorGraph(actor);
      if (!graphData.people.has(targetId)) {
        res.status(404).json({ error: 'Target node is not accessible in your authorized scope.' });
        return;
      }
      const selfId = graphData.selfId;
      if (!selfId) {
        res.json({ path: [], hopCount: 0, requiresConnector: false, alternatives: [] });
        return;
      }
      const paths = bestPaths(graphData.graph, selfId, targetId, { maxHops: 4, maxPaths: 3 });
      await persistRelationshipPaths(actor.organizationId, selfId, new Map([[targetId, paths]]), actor.isSandbox);
      const toSteps = (path: GraphPath) =>
        path.nodeIds.map((nodeId) => {
          const person = graphData.people.get(nodeId);
          return {
            id: nodeId,
            label: person?.fullName ?? 'Unknown',
            title: person?.title ?? '',
            role: nodeId === selfId ? 'You' : nodeId === targetId ? 'Target' : 'Intermediary connector',
            approvalRequired: nodeId !== selfId,
          };
        });
      if (paths.length === 0) {
        res.json({ path: [], hopCount: 0, requiresConnector: false, alternatives: [] });
        return;
      }
      const primary = paths[0]!;
      res.json({
        path: toSteps(primary),
        hopCount: primary.hopCount,
        requiresConnector: primary.hopCount > 2,
        alternatives: paths.slice(1).map(toSteps),
      });
    } catch {
      res.status(500).json({ error: 'Unable to compute relationship path.' });
    }
  });

  return router;
}
