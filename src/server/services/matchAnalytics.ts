import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { precisionProxy, wilsonLowerBound, rate } from '../../domain/matchQuality.ts';

export interface DiscoveryMatchAnalytics {
  windowDays: number;
  runs: number;
  candidates: number;
  proposed: number;
  accepted: number;
  dismissed: number;
  suppressed: number;
  saved: number;
  feedback: {
    relevant: number;
    notRelevant: number;
    falsePositive: number;
    duplicate: number;
    excludeEntity: number;
    positiveRate: number;
    precisionLowerBound: number;
  };
  byMode: Array<{ mode: string; count: number }>;
  scoreBands: Array<{ band: string; count: number }>;
  generatedAt: string;
}

export async function getDiscoveryMatchAnalytics(orgId: string, windowDays = 30): Promise<DiscoveryMatchAnalytics> {
  const days = Math.max(1, Math.min(365, Math.floor(windowDays)));
  const since = new Date(Date.now() - days * 86_400_000);

  const [runs, candidates, feedbackRows] = await Promise.all([
    db
      .select({ count: sql<number>`cast(count(*) as int)` })
      .from(s.discoveryRuns)
      .where(and(eq(s.discoveryRuns.organizationId, orgId), gte(s.discoveryRuns.createdAt, since))),
    db
      .select({
        status: s.matchCandidates.status,
        mode: s.matchCandidates.discoveryMode,
        compositeScore: s.matchCandidates.compositeScore,
      })
      .from(s.matchCandidates)
      .where(and(eq(s.matchCandidates.organizationId, orgId), gte(s.matchCandidates.createdAt, since))),
    db
      .select({ verdict: s.matchFeedback.verdict })
      .from(s.matchFeedback)
      .innerJoin(s.matchCandidates, eq(s.matchFeedback.matchId, s.matchCandidates.id))
      .where(and(eq(s.matchCandidates.organizationId, orgId), gte(s.matchFeedback.createdAt, since))),
  ]);

  const statusCount = (status: string) => candidates.filter((c) => c.status === status).length;
  const modeCounts = new Map<string, number>();
  const bands = new Map<string, number>([
    ['high', 0],
    ['medium', 0],
    ['exploratory', 0],
  ]);
  for (const candidate of candidates) {
    modeCounts.set(candidate.mode, (modeCounts.get(candidate.mode) ?? 0) + 1);
    const score = Number(candidate.compositeScore ?? 0);
    const band = score >= 78 ? 'high' : score >= 60 ? 'medium' : 'exploratory';
    bands.set(band, (bands.get(band) ?? 0) + 1);
  }

  const feedback = {
    relevant: feedbackRows.filter((f) => f.verdict === 'relevant').length,
    notRelevant: feedbackRows.filter((f) => f.verdict === 'not_relevant').length,
    falsePositive: feedbackRows.filter((f) => f.verdict === 'false_positive').length,
    duplicate: feedbackRows.filter((f) => f.verdict === 'duplicate').length,
    excludeEntity: feedbackRows.filter((f) => f.verdict === 'exclude_entity').length,
  };
  const positive = feedback.relevant;
  const negative = feedback.notRelevant + feedback.falsePositive + feedback.excludeEntity;
  const total = positive + negative;

  return {
    windowDays: days,
    runs: Number(runs[0]?.count ?? 0),
    candidates: candidates.length,
    proposed: statusCount('proposed'),
    accepted: statusCount('accepted'),
    dismissed: statusCount('dismissed'),
    suppressed: statusCount('suppressed'),
    saved: statusCount('saved'),
    feedback: {
      ...feedback,
      positiveRate: Math.round(rate(positive, total) * 1000) / 1000,
      precisionLowerBound: Math.round(wilsonLowerBound(positive, total) * 1000) / 1000,
    },
    byMode: [...modeCounts.entries()]
      .map(([mode, count]) => ({ mode, count }))
      .sort((a, b) => b.count - a.count || a.mode.localeCompare(b.mode)),
    scoreBands: [...bands.entries()].map(([band, count]) => ({ band, count })),
    generatedAt: new Date().toISOString(),
  };
}
