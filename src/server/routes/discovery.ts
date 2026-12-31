import crypto from 'node:crypto';
import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { db } from '../../db/index.ts';
import { pageMeta, parsePageQuery } from '../pagination.ts';
import * as s from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { evaluateMatch } from '../../domain/matchEngine.ts';
import { blockedEntityDecision, type BlockRule } from '../../domain/edgeFallbacks.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { consumeUsage, usageGate } from '../services/entitlements.ts';
import { explainMatchWithAi, AiUnavailableError } from '../services/ai.ts';

export function createDiscoveryRouter(): Router {
  const router = createSafeRouter();

  // GET /api/v1/discover
  router.get('/discover', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const querySchema = z.object({
        mode: z.preprocess((v) => (v === undefined || v === '' ? undefined : v), z.enum(['intent', 'relationship', 'internal_network', 'federated', 'event_ecosystem', 'serendipity', 'offer_reciprocal']).default('intent')),
        q: z.string().optional().default(''),
        industry: z.string().optional().default(''),
        region: z.string().optional().default(''),
      });
      const queryParsed = querySchema.safeParse(req.query);
      if (!queryParsed.success) {
        res.status(400).json({ error: firstFieldMessage(queryParsed.error, 'Invalid discovery query.') });
        return;
      }
      const mode = queryParsed.data.mode;
      const q = queryParsed.data.q.trim().toLowerCase();
      const industry = queryParsed.data.industry.trim().toLowerCase();
      const region = queryParsed.data.region.trim().toLowerCase();
      const page = parsePageQuery(req.query, { defaultLimit: 50, maxLimit: 200 });
      if (!page.ok) {
        res.status(400).json({ error: page.error });
        return;
      }

      const [ppl, cos, rels, runs, blockRows, supRows] = await Promise.all([
        db.select().from(s.people).where(eq(s.people.organizationId, actor.organizationId)).orderBy(asc(s.people.id)),
        db.select().from(s.companies).where(eq(s.companies.organizationId, actor.organizationId)),
        db.select().from(s.relationships).where(eq(s.relationships.organizationId, actor.organizationId)),
        db.select().from(s.discoveryRuns).where(eq(s.discoveryRuns.organizationId, actor.organizationId)).orderBy(desc(s.discoveryRuns.createdAt)).limit(5),
        db.select().from(s.blocks).where(eq(s.blocks.userId, actor.userId)),
        db.select().from(s.suppressionRules).where(and(eq(s.suppressionRules.organizationId, actor.organizationId), eq(s.suppressionRules.subjectKey, actor.userId), eq(s.suppressionRules.active, true))),
      ]);

      const blockRules: BlockRule[] = blockRows.map((b) => ({ targetType: b.targetType as BlockRule['targetType'], targetValue: b.targetValue }));
      const suppressedIds = new Set(supRows.map((r) => r.counterpartyKey));
      const cMap = new Map(cos.map((c) => [c.id, c]));
      const selfPerson = ppl.find((p) => p.linkedUserId === actor.userId);
      const directNeighbors = new Set<string>();
      for (const r of rels) {
        if (r.visibilityScope === 'private_agent' && r.ownerUserId !== actor.userId) continue;
        if (selfPerson && r.fromPersonId === selfPerson.id) directNeighbors.add(r.toPersonId);
        if (selfPerson && r.toPersonId === selfPerson.id) directNeighbors.add(r.fromPersonId);
      }

      const items = ppl
        .filter((p) => p.linkedUserId !== actor.userId)
        .filter((p) => p.visibilityScope !== 'never_match')
        .filter((p) => p.visibilityScope !== 'private_agent' || p.ownerUserId === actor.userId)
        .filter((p) => {
          if (suppressedIds.has(p.id)) return false;
          const co = p.companyId ? cMap.get(p.companyId) : null;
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
        .filter((p) => {
          if (mode === 'federated') return p.isFederated;
          if (mode === 'event_ecosystem') return p.nodeKind === 'event' || p.nodeKind === 'community';
          if (mode === 'relationship') return !directNeighbors.has(p.id) && p.nodeKind === 'person';
          if (mode === 'internal_network') return directNeighbors.has(p.id) || !p.isFederated;
          return true;
        })
        .filter((p) => {
          if (industry && !p.industry.toLowerCase().includes(industry)) return false;
          if (region && !p.region.toLowerCase().includes(region)) return false;
          if (!q) return true;
          const co = p.companyId ? cMap.get(p.companyId) : null;
          const hay = [
            p.anonymizedDescriptor,
            p.industry,
            p.region,
            ...p.expertise,
            ...p.declaredOffers,
            co?.anonymizedLabel ?? '',
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        })
        .map((p) => {
          const co = p.companyId ? cMap.get(p.companyId) : null;
          const isDirect = directNeighbors.has(p.id);
          // Blind-by-default for non-direct external/federated records!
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
            lastConfirmedAt: p.lastConfirmedAt,
            isDemo: p.isDemo,
          };
        });

      if (items.length > 0) {
        if (!(await consumeUsage(res, actor.organizationId, 'discovery_runs', 1, actor.userId))) return;
      }
      const pageItems = items.slice(page.offset, page.offset + page.limit);
      res.json({
        mode,
        results: pageItems,
        recentRuns: runs,
        ...pageMeta(items.length, page.limit, page.offset, pageItems.length),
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
        mode: z.enum(['intent', 'relationship', 'internal_network', 'federated', 'event_ecosystem', 'serendipity', 'offer_reciprocal']).default('intent'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Select an active intention to run discovery.') });
        return;
      }

      const [intent] = await db
        .select()
        .from(s.intents)
        .where(and(eq(s.intents.id, parsed.data.intentId), eq(s.intents.organizationId, actor.organizationId)));
      if (!intent) {
        res.status(404).json({ error: 'Intention not found.' });
        return;
      }

      const [exclusions, ppl, cos, rels, supRows, blockRows] = await Promise.all([
        db.select().from(s.intentExclusions).where(eq(s.intentExclusions.intentId, intent.id)),
        db.select().from(s.people).where(eq(s.people.organizationId, actor.organizationId)),
        db.select().from(s.companies).where(eq(s.companies.organizationId, actor.organizationId)),
        db.select().from(s.relationships).where(eq(s.relationships.organizationId, actor.organizationId)),
        db.select().from(s.suppressionRules).where(and(eq(s.suppressionRules.organizationId, actor.organizationId), eq(s.suppressionRules.subjectKey, actor.userId), eq(s.suppressionRules.active, true))),
        db.select().from(s.blocks).where(eq(s.blocks.userId, actor.userId)),
      ]);

      const cMap = new Map(cos.map((c) => [c.id, c]));
      const suppressedIds = new Set(supRows.map((r) => r.counterpartyKey));
      const blockRules: BlockRule[] = blockRows.map((b) => ({ targetType: b.targetType as BlockRule['targetType'], targetValue: b.targetValue }));
      const selfPerson = ppl.find((p) => p.linkedUserId === actor.userId);

      // Compute 2-hop connector map
      const adj = new Map<string, string[]>();
      for (const r of rels) {
        if (r.visibilityScope === 'private_agent' && r.ownerUserId !== actor.userId) continue;
        adj.set(r.fromPersonId, [...(adj.get(r.fromPersonId) ?? []), r.toPersonId]);
        adj.set(r.toPersonId, [...(adj.get(r.toPersonId) ?? []), r.fromPersonId]);
      }

      let createdOrUpdated = 0;
      let suppressedCount = 0;

      for (const p of ppl) {
        if (p.linkedUserId === actor.userId || p.nodeKind !== 'person') continue;
        if (p.visibilityScope === 'private_agent' && p.ownerUserId !== actor.userId) continue;
        const co = p.companyId ? cMap.get(p.companyId) : null;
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
        if (suppressedIds.has(p.id) || blockDecision.blocked) {
          suppressedCount += 1;
          continue;
        }

        // Check if 2-hop connector exists
        let connectorId: string | null = null;
        if (selfPerson) {
          const myNeighbors = adj.get(selfPerson.id) ?? [];
          for (const n of myNeighbors) {
            if (n !== p.id && (adj.get(n) ?? []).includes(p.id)) {
              connectorId = n;
              break;
            }
          }
        }

        const freshnessDays = Math.max(
          1,
          Math.floor((Date.now() - new Date(p.lastConfirmedAt).getTime()) / 86_400_000),
        );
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
            hasWarmPath: Boolean(connectorId),
            pathHops: connectorId ? 2 : undefined,
            freshnessDays,
            visibilityScope: p.visibilityScope,
            companyName: co?.name,
          },
        );

        if (!ev.eligible) {
          suppressedCount += 1;
          continue;
        }
        if (ev.compositeScore < 55) continue;

        const matchId = `m_${crypto.randomBytes(6).toString('hex')}`;
        await db
          .insert(s.matchCandidates)
          .values({
            id: matchId,
            organizationId: actor.organizationId,
            userId: actor.userId,
            intentId: intent.id,
            personId: p.id,
            connectorPersonId: connectorId,
            discoveryMode: parsed.data.mode,
            status: 'new',
            compositeScore: ev.compositeScore,
            confidenceBand: ev.confidenceBand,
            provenanceTier: ev.provenanceTier,
            freshnessDays,
            signals: ev.signals,
            anonymizedSummary: ev.anonymizedSummary,
            policyEligible: true,
            expiresAt: new Date(Date.now() + 30 * 86_400_000),
            isDemo: actor.isSandbox,
          })
          .onConflictDoUpdate({
            target: [s.matchCandidates.intentId, s.matchCandidates.personId],
            set: {
              compositeScore: ev.compositeScore,
              confidenceBand: ev.confidenceBand,
              signals: ev.signals,
              freshnessDays,
              discoveryMode: parsed.data.mode,
            },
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
          mode: parsed.data.mode,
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
          source: `Mode: ${parsed.data.mode}`,
          status: 'completed',
          policyCheckResult: 'allowed',
          summary: `Evaluated candidates: ${createdOrUpdated} eligible matches, ${suppressedCount} suppressed by exclusions/blocks/never_match.`,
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
        summary: `Discovery (${parsed.data.mode}) found ${createdOrUpdated} matches and suppressed ${suppressedCount}.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      if (!(await consumeUsage(res, actor.organizationId, 'discovery_runs', 1, actor.userId))) return;

      res.json({ run, candidatesFound: createdOrUpdated, suppressedCount });
    } catch (err) {
      console.error('POST /discover/run failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to run discovery.' });
    }
  });

  // MATCHES
  router.get('/matches', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [rows, intents, ppl] = await Promise.all([
        db.select().from(s.matchCandidates).where(eq(s.matchCandidates.organizationId, actor.organizationId)).orderBy(desc(s.matchCandidates.compositeScore)),
        db.select({ id: s.intents.id, title: s.intents.title, category: s.intents.category }).from(s.intents).where(eq(s.intents.organizationId, actor.organizationId)),
        db.select({ id: s.people.id, anonymizedDescriptor: s.people.anonymizedDescriptor, industry: s.people.industry, region: s.people.region, verificationStatus: s.people.verificationStatus }).from(s.people).where(eq(s.people.organizationId, actor.organizationId)),
      ]);
      const iMap = new Map(intents.map((i) => [i.id, i]));
      const pMap = new Map(ppl.map((p) => [p.id, p]));
      res.json({
        matches: rows.map((m) => ({
          ...m,
          intentTitle: iMap.get(m.intentId)?.title || 'Objective',
          intentCategory: iMap.get(m.intentId)?.category || 'general',
          anonymizedDescriptor: pMap.get(m.personId)?.anonymizedDescriptor || 'Qualified professional',
          industry: pMap.get(m.personId)?.industry || '',
          region: pMap.get(m.personId)?.region || '',
          hasConnectorPath: Boolean(m.connectorPersonId),
        })),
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
        });
      }

      res.json({ ok: true, status: nextStatus });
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
      const mode = queryParsed.data.mode; // individual | organizational | team | opportunity | intro_path | development
      const q = queryParsed.data.q.trim().toLowerCase();
      const depthRaw = queryParsed.data.depth ?? NaN;
      const depth = Number.isFinite(depthRaw) ? Math.min(6, Math.max(1, Math.floor(depthRaw))) : 3;

      const [ppl, cos, rels] = await Promise.all([
        db.select().from(s.people).where(eq(s.people.organizationId, actor.organizationId)),
        db.select().from(s.companies).where(eq(s.companies.organizationId, actor.organizationId)),
        db.select().from(s.relationships).where(eq(s.relationships.organizationId, actor.organizationId)),
      ]);
      const cMap = new Map(cos.map((c) => [c.id, c]));

      // Strict privacy boundary: never expose another colleague's private_agent contacts!
      const visiblePeople = ppl.filter(
        (p) =>
          p.visibilityScope !== 'never_match' &&
          (p.visibilityScope !== 'private_agent' || p.ownerUserId === actor.userId),
      );
      const visibleIds = new Set(visiblePeople.map((p) => p.id));

      const visibleEdges = rels.filter(
        (r) =>
          visibleIds.has(r.fromPersonId) &&
          visibleIds.has(r.toPersonId) &&
          (r.visibilityScope !== 'private_agent' || r.ownerUserId === actor.userId),
      );

      const selfNode = visiblePeople.find((p) => p.linkedUserId === actor.userId) || visiblePeople[0];
      const selfId = selfNode?.id ?? '';

      // Compute BFS hop distance from self
      const dist = new Map<string, number>();
      if (selfId) {
        dist.set(selfId, 0);
        const queue: string[] = [selfId];
        while (queue.length > 0) {
          const cur = queue.shift()!;
          const d = dist.get(cur)!;
          for (const e of visibleEdges) {
            const nxt = e.fromPersonId === cur ? e.toPersonId : e.toPersonId === cur ? e.fromPersonId : null;
            if (nxt && !dist.has(nxt)) {
              dist.set(nxt, d + 1);
              queue.push(nxt);
            }
          }
        }
      }

      const nodes = visiblePeople
        .filter((p) => {
          if (mode === 'team') return p.companyId === selfNode?.companyId;
          if (mode === 'individual') return (dist.get(p.id) ?? 9) <= Math.min(2, depth);
          if (mode === 'opportunity') return p.isFederated || p.nodeKind !== 'person' || p.id === selfId;
          if (mode === 'intro_path') return (dist.get(p.id) ?? 9) <= Math.min(3, depth);
          return true;
        })
        .filter((p) => {
          if (!q) return true;
          const co = p.companyId ? cMap.get(p.companyId) : null;
          return (
            p.fullName.toLowerCase().includes(q) ||
            p.industry.toLowerCase().includes(q) ||
            p.region.toLowerCase().includes(q) ||
            (co?.name.toLowerCase().includes(q) ?? false)
          );
        })
        .map((p) => {
          const hop = dist.get(p.id) ?? 3;
          const co = p.companyId ? cMap.get(p.companyId) : null;
          return {
            id: p.id,
            label: p.fullName,
            title: p.title,
            company: co?.name || '',
            industry: p.industry,
            region: p.region,
            nodeKind: p.nodeKind,
            hop,
            isSelf: p.id === selfId,
            isFederated: p.isFederated,
            visibilityScope: p.visibilityScope,
            verificationStatus: p.verificationStatus,
            source: p.source,
            expertise: p.expertise,
            lastConfirmedAt: p.lastConfirmedAt,
            isDemo: p.isDemo,
          };
        });

      const nodeIdSet = new Set(nodes.map((n) => n.id));
      const edges = visibleEdges
        .filter((e) => nodeIdSet.has(e.fromPersonId) && nodeIdSet.has(e.toPersonId))
        .map((e) => ({
          id: e.id,
          source: e.fromPersonId,
          target: e.toPersonId,
          relationshipType: e.relationshipType,
          strength: e.strength,
          verificationStatus: e.verificationStatus,
          provenanceSource: e.source,
          visibilityScope: e.visibilityScope,
          confidence: e.confidence,
        }));

      res.json({
        mode,
        centerNodeId: selfId,
        nodes,
        edges,
        hiddenPrivateCount: ppl.length - visiblePeople.length,
      });
    } catch (err) {
      console.error('GET /network failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load relationship graph.' });
    }
  });

  // GET /api/v1/network/paths/:personId (BFS shortest authorized path)
  router.get('/network/paths/:personId', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ personId: z.string().min(1).max(256).regex(/^[^\x00-\x1F\x7F]+$/) }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid person reference.') });
        return;
      }
      const targetId = paramsParsed.data.personId;
      const [ppl, rels] = await Promise.all([
        db.select().from(s.people).where(eq(s.people.organizationId, actor.organizationId)),
        db.select().from(s.relationships).where(eq(s.relationships.organizationId, actor.organizationId)),
      ]);
      const pMap = new Map(
        ppl
          .filter((p) => p.visibilityScope !== 'never_match' && (p.visibilityScope !== 'private_agent' || p.ownerUserId === actor.userId))
          .map((p) => [p.id, p]),
      );
      if (!pMap.has(targetId)) {
        res.status(404).json({ error: 'Target node is not accessible in your authorized scope.' });
        return;
      }
      const self = Array.from(pMap.values()).find((p) => p.linkedUserId === actor.userId);
      if (!self) {
        res.json({ path: [] });
        return;
      }

      const prev = new Map<string, string | null>([[self.id, null]]);
      const queue = [self.id];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur === targetId) break;
        for (const e of rels) {
          if (e.visibilityScope === 'private_agent' && e.ownerUserId !== actor.userId) continue;
          const nxt = e.fromPersonId === cur ? e.toPersonId : e.toPersonId === cur ? e.fromPersonId : null;
          if (nxt && pMap.has(nxt) && !prev.has(nxt)) {
            prev.set(nxt, cur);
            queue.push(nxt);
          }
        }
      }

      if (!prev.has(targetId)) {
        res.json({ path: [], requiresConnector: false });
        return;
      }

      const chain: Array<{ id: string; label: string; title: string; role: string; approvalRequired: boolean }> = [];
      let cur: string | null = targetId;
      while (cur) {
        const person = pMap.get(cur)!;
        chain.unshift({
          id: person.id,
          label: person.fullName,
          title: person.title,
          role: cur === self.id ? 'You' : cur === targetId ? 'Target' : 'Intermediary connector',
          approvalRequired: cur !== self.id,
        });
        cur = prev.get(cur) ?? null;
      }

      res.json({ path: chain, hopCount: chain.length - 1, requiresConnector: chain.length > 2 });
    } catch {
      res.status(500).json({ error: 'Unable to compute relationship path.' });
    }
  });

  return router;
}
