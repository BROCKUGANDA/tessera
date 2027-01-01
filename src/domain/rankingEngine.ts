import { canonicalTokens, jaccard } from './textSimilarity.ts';

export interface FeedbackSummary {
  relevant: number;
  notRelevant: number;
  falsePositive: number;
  duplicate: number;
  exclude: number;
}

export interface RankableCandidate {
  personId: string;
  personLabel: string;
  companyId?: string | null;
  companyName?: string | null;
  industry: string;
  expertise: string[];
  compositeScore: number;
  freshnessDays: number;
  priority: 'high' | 'medium' | 'low';
  feedback?: FeedbackSummary;
  pathScore?: number;
  noveltyHint?: number;
}

export interface RankedCandidate {
  personId: string;
  rankScore: number;
  excluded: boolean;
  exclusionReason?: string;
}

export interface RankOptions {
  diversityLambda?: number;
  maxPerCompany?: number;
}

const PRIORITY_BOOST: Record<RankableCandidate['priority'], number> = {
  high: 3,
  medium: 1.5,
  low: 0,
};

export function noveltyScore(input: {
  freshnessDays: number;
  feedback?: FeedbackSummary;
  timesSeen?: number;
  hasWarmPath?: boolean;
  compositeScore: number;
}): number {
  const feedback = input.feedback;
  let score = 0;
  const timesSeen = Math.max(0, input.timesSeen ?? 0);
  const hasNegative = (feedback?.notRelevant ?? 0) + (feedback?.falsePositive ?? 0) + (feedback?.exclude ?? 0) > 0;
  const hasPositive = (feedback?.relevant ?? 0) > 0;

  if (timesSeen === 0 && !hasNegative) score += 4;
  if (input.freshnessDays <= 30) score += 2;
  if (!input.hasWarmPath) score += 1; // exploration: favor unexplored paths in serendipity mode
  if (input.compositeScore >= 55 && input.compositeScore <= 70) score += 2; // adjacent-but-not-obvious
  if (timesSeen > 0) score -= Math.min(4, timesSeen);
  if (hasNegative) score -= 3;
  if (hasPositive) score -= 1; // already known-good; still eligible but less "serendipitous"
  if (input.compositeScore < 55) score -= 2;

  return Math.max(0, Math.min(10, Math.round(score * 100) / 100));
}

export function rankCandidates(
  candidates: RankableCandidate[],
  { diversityLambda = 0.72, maxPerCompany = 2 }: RankOptions = {},
): RankedCandidate[] {
  const excluded: RankedCandidate[] = [];
  const active: Array<{
    candidate: RankableCandidate;
    adjusted: number;
    tokens: string[];
  }> = [];

  for (const candidate of candidates) {
    const feedback = candidate.feedback;
    if (feedback && (feedback.exclude > 0 || feedback.notRelevant + feedback.falsePositive >= 2)) {
      excluded.push({
        personId: candidate.personId,
        rankScore: 0,
        excluded: true,
        exclusionReason: feedback.exclude > 0 ? 'Excluded by feedback.' : 'Repeated negative feedback.',
      });
      continue;
    }
    const feedbackDelta = feedback
      ? Math.min(6, feedback.relevant * 3) -
        Math.min(10, feedback.notRelevant * 5) -
        Math.min(14, feedback.falsePositive * 6) -
        Math.min(6, feedback.duplicate * 2)
      : 0;
    const freshnessMultiplier = 1 - Math.min(0.15, Math.max(0, candidate.freshnessDays) / 365);
    const novelty = Math.max(0, Math.min(10, candidate.noveltyHint ?? 0));
    const adjusted = Math.max(
      0,
      Math.min(100, (candidate.compositeScore + PRIORITY_BOOST[candidate.priority] + feedbackDelta + novelty) * freshnessMultiplier),
    );
    active.push({
      candidate,
      adjusted: Math.round(adjusted * 100) / 100,
      tokens: canonicalTokens(`${candidate.personLabel} ${candidate.industry} ${candidate.expertise.join(' ')}`),
    });
  }

  const selected: Array<{ candidate: RankableCandidate; adjusted: number; tokens: string[]; capped: boolean }> = [];
  const remaining = [...active];
  const companyCounts = new Map<string, number>();

  while (remaining.length > 0) {
    const uncapped = remaining.filter((item) => {
      const companyId = item.candidate.companyId;
      if (!companyId) return true;
      return (companyCounts.get(companyId) ?? 0) < maxPerCompany;
    });
    const pool = uncapped.length > 0 ? uncapped : remaining;
    let bestIndex = 0;
    let bestValue = -Infinity;
    for (let i = 0; i < pool.length; i += 1) {
      const item = pool[i]!;
      const maxSimilarity = selected.length === 0
        ? 0
        : Math.max(...selected.map((chosen) => jaccard(item.tokens, chosen.tokens)));
      const value = diversityLambda * (item.adjusted / 100) - (1 - diversityLambda) * maxSimilarity;
      const bestItem = pool[bestIndex]!;
      const bestMaxSim = selected.length === 0
        ? 0
        : Math.max(...selected.map((chosen) => jaccard(bestItem.tokens, chosen.tokens)));
      const bestValueRounded = Math.round((diversityLambda * (bestItem.adjusted / 100) - (1 - diversityLambda) * bestMaxSim) * 1e9);
      const valueRounded = Math.round(value * 1e9);
      if (
        valueRounded > bestValueRounded ||
        (valueRounded === bestValueRounded &&
          (item.adjusted > bestItem.adjusted ||
            (item.adjusted === bestItem.adjusted &&
              (item.candidate.freshnessDays < bestItem.candidate.freshnessDays ||
                (item.candidate.freshnessDays === bestItem.candidate.freshnessDays &&
                  item.candidate.personId.localeCompare(bestItem.candidate.personId) < 0)))))
      ) {
        bestIndex = i;
        bestValue = value;
      }
    }
    void bestValue;
    const [picked] = pool.splice(bestIndex, 1);
    if (!picked) break;
    const capped = !uncapped.includes(picked);
    selected.push({ ...picked, capped });
    if (picked.candidate.companyId) {
      companyCounts.set(picked.candidate.companyId, (companyCounts.get(picked.candidate.companyId) ?? 0) + 1);
    }
    const remainingIndex = remaining.indexOf(picked);
    if (remainingIndex >= 0) remaining.splice(remainingIndex, 1);
  }

  const ordered = selected.sort((a, b) => Number(a.capped) - Number(b.capped));
  const ranked: RankedCandidate[] = ordered.map((item) => ({
    personId: item.candidate.personId,
    rankScore: item.adjusted,
    excluded: false,
  }));
  return [...ranked, ...excluded];
}
