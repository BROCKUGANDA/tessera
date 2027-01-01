import crypto from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { MatchEvaluation, MatchSignal } from '../../domain/matchEngine.ts';
import { rankCandidates, type FeedbackSummary } from '../../domain/rankingEngine.ts';

export function loadFeedbackSummary(orgId: string, userId: string): Promise<Map<string, FeedbackSummary>> {
  return (async () => {
    const rows = await db
      .select({ verdict: s.matchFeedback.verdict, personId: s.matchCandidates.personId })
      .from(s.matchFeedback)
      .innerJoin(s.matchCandidates, eq(s.matchFeedback.matchId, s.matchCandidates.id))
      .where(and(eq(s.matchCandidates.organizationId, orgId), eq(s.matchFeedback.userId, userId)));
    const map = new Map<string, FeedbackSummary>();
    for (const row of rows) {
      const entry = map.get(row.personId) ?? { relevant: 0, notRelevant: 0, falsePositive: 0, duplicate: 0, exclude: 0 };
      if (row.verdict === 'relevant') entry.relevant += 1;
      else if (row.verdict === 'not_relevant') entry.notRelevant += 1;
      else if (row.verdict === 'false_positive') entry.falsePositive += 1;
      else if (row.verdict === 'duplicate') entry.duplicate += 1;
      else if (row.verdict === 'exclude_entity') entry.exclude += 1;
      map.set(row.personId, entry);
    }
    return map;
  })();
}

export async function persistMatchExplanations(
  matchId: string,
  signals: MatchSignal[],
  isDemo: boolean,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(s.matchExplanations).where(eq(s.matchExplanations.matchId, matchId));
    if (signals.length === 0) return;
    await tx.insert(s.matchExplanations).values(
      signals.map((signal) => ({
        id: `me_${crypto.randomBytes(6).toString('hex')}`,
        matchId,
        audience: 'authorized_owner' as const,
        reason: signal.rationale,
        evidenceSource: signal.provenance,
        isInferred: signal.provenance === 'inferred' || signal.provenance === 'unverified',
        isDemo,
      })),
    );
  });
}

export async function upsertMatchCandidateWithExplanations(params: {
  orgId: string;
  userId: string;
  intentId: string;
  personId: string;
  connectorPersonId: string | null;
  discoveryMode: string;
  evaluation: MatchEvaluation;
  rankScore: number;
  freshnessDays: number;
  isDemo: boolean;
}): Promise<{ id: string; created: boolean }> {
  const { orgId, userId, intentId, personId, connectorPersonId, discoveryMode, evaluation, rankScore, freshnessDays, isDemo } = params;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 86_400_000);
  const [existing] = await db
    .select({ id: s.matchCandidates.id })
    .from(s.matchCandidates)
    .where(and(eq(s.matchCandidates.intentId, intentId), eq(s.matchCandidates.personId, personId)))
    .limit(1);
  const newId = `m_${crypto.randomBytes(6).toString('hex')}`;
  const [row] = await db
    .insert(s.matchCandidates)
    .values({
      id: existing?.id ?? newId,
      organizationId: orgId,
      userId,
      intentId,
      personId,
      connectorPersonId,
      discoveryMode,
      status: 'new',
      compositeScore: evaluation.compositeScore,
      confidenceBand: evaluation.confidenceBand,
      provenanceTier: evaluation.provenanceTier,
      freshnessDays,
      signals: evaluation.signals,
      anonymizedSummary: evaluation.anonymizedSummary,
      policyEligible: true,
      expiresAt,
      isDemo,
      rankScore,
      rankedAt: now,
      rankingVersion: 1,
    })
    .onConflictDoUpdate({
      target: [s.matchCandidates.intentId, s.matchCandidates.personId],
      set: {
        connectorPersonId,
        discoveryMode,
        compositeScore: evaluation.compositeScore,
        rankScore,
        rankedAt: now,
        rankingVersion: 1,
        confidenceBand: evaluation.confidenceBand,
        provenanceTier: evaluation.provenanceTier,
        freshnessDays,
        signals: evaluation.signals,
        anonymizedSummary: evaluation.anonymizedSummary,
        expiresAt,
        policyEligible: true,
      },
    })
    .returning({ id: s.matchCandidates.id });
  const matchId = row?.id ?? existing?.id ?? newId;
  await persistMatchExplanations(matchId, evaluation.signals, isDemo);
  return { id: matchId, created: !existing };
}

/**
 * Re-rank the full candidate set for an intent so MMR diversity and feedback
 * signals are applied consistently (not in isolation).
 */
export async function rerankIntentCandidates(orgId: string, userId: string, intentId: string): Promise<number> {
  const [intent] = await db
    .select({ priority: s.intents.priority })
    .from(s.intents)
    .where(and(eq(s.intents.id, intentId), eq(s.intents.organizationId, orgId)))
    .limit(1);

  const candidates = await db
    .select()
    .from(s.matchCandidates)
    .where(and(eq(s.matchCandidates.organizationId, orgId), eq(s.matchCandidates.intentId, intentId)))
    .orderBy(desc(s.matchCandidates.createdAt))
    .limit(500);

  if (candidates.length === 0) return 0;

  const personIds = [...new Set(candidates.map((c) => c.personId))];
  const people = personIds.length > 0
    ? await db.select().from(s.people).where(inArray(s.people.id, personIds))
    : [];
  const personById = new Map(people.map((p) => [p.id, p]));
  const feedback = await loadFeedbackSummary(orgId, userId);

  const ranked = rankCandidates(
    candidates
      .filter((c) => c.status !== 'suppressed')
      .map((candidate) => {
        const person = personById.get(candidate.personId);
        return {
          personId: candidate.personId,
          personLabel: person?.anonymizedDescriptor ?? candidate.anonymizedSummary,
          companyId: person?.companyId ?? null,
          industry: person?.industry ?? '',
          expertise: person?.expertise ?? [],
          compositeScore: candidate.compositeScore,
          freshnessDays: candidate.freshnessDays,
          priority: (intent?.priority as 'high' | 'medium' | 'low' | undefined) ?? 'medium',
          feedback: feedback.get(candidate.personId),
        };
      }),
    { diversityLambda: 0.72, maxPerCompany: 2 },
  );

  const rankByPerson = new Map(ranked.map((r) => [r.personId, r.rankScore]));
  const now = new Date();
  await db.transaction(async (tx) => {
    for (const candidate of candidates) {
      const rankScore = rankByPerson.get(candidate.personId) ?? 0;
      await tx
        .update(s.matchCandidates)
        .set({ rankScore, rankedAt: now, rankingVersion: 1 })
        .where(and(eq(s.matchCandidates.id, candidate.id), eq(s.matchCandidates.organizationId, orgId)));
    }
  });

  return candidates.length;
}

export async function recomputeCandidateRank(
  matchId: string,
  orgId: string,
  userId: string,
): Promise<number | null> {
  const [candidate] = await db
    .select({ intentId: s.matchCandidates.intentId, organizationId: s.matchCandidates.organizationId })
    .from(s.matchCandidates)
    .where(and(eq(s.matchCandidates.id, matchId), eq(s.matchCandidates.organizationId, orgId)))
    .limit(1);
  if (!candidate) return null;
  await rerankIntentCandidates(orgId, userId, candidate.intentId);
  const [updated] = await db
    .select({ rankScore: s.matchCandidates.rankScore })
    .from(s.matchCandidates)
    .where(and(eq(s.matchCandidates.id, matchId), eq(s.matchCandidates.organizationId, orgId)))
    .limit(1);
  return updated?.rankScore ?? null;
}
