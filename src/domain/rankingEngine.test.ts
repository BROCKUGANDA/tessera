import test from 'node:test';
import assert from 'node:assert/strict';
import { noveltyScore, rankCandidates } from './rankingEngine.ts';

test('noveltyScore favors unseen fresh candidates and penalizes negative feedback', () => {
  const freshUnseen = noveltyScore({
    freshnessDays: 5,
    timesSeen: 0,
    hasWarmPath: false,
    compositeScore: 62,
  });
  const seenNegative = noveltyScore({
    freshnessDays: 120,
    timesSeen: 2,
    hasWarmPath: true,
    compositeScore: 62,
    feedback: { relevant: 0, notRelevant: 2, falsePositive: 0, duplicate: 0, exclude: 0 },
  });
  assert.ok(freshUnseen > seenNegative);
  assert.ok(freshUnseen <= 10 && freshUnseen >= 0);
  assert.ok(seenNegative <= 10 && seenNegative >= 0);
});

test('rankCandidates preserves exclusion and ordering behavior', () => {
  const ranked = rankCandidates([
    {
      personId: 'p-good',
      personLabel: 'AI operator',
      companyId: 'c1',
      industry: 'AI',
      expertise: ['ml'],
      compositeScore: 82,
      freshnessDays: 10,
      priority: 'high',
    },
    {
      personId: 'p-bad',
      personLabel: 'Bad fit',
      companyId: 'c2',
      industry: 'Other',
      expertise: ['sales'],
      compositeScore: 90,
      freshnessDays: 10,
      priority: 'high',
      feedback: { relevant: 0, notRelevant: 2, falsePositive: 0, duplicate: 0, exclude: 0 },
    },
  ]);

  const good = ranked.find((r) => r.personId === 'p-good');
  const bad = ranked.find((r) => r.personId === 'p-bad');
  assert.equal(good?.excluded, false);
  assert.ok((good?.rankScore ?? 0) > 0);
  assert.equal(bad?.excluded, true);
  assert.equal(bad?.rankScore, 0);
});
