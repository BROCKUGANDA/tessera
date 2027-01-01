import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalTokens, jaccard, overlapCoefficient, phraseIncludes, rankDocuments } from './textSimilarity.ts';
import { bestPaths, buildGraph, computeCentrality, recommendConnectors, type GraphEdge } from './graphEngine.ts';
import { evaluateMatch, type CandidateProfile, type IntentCriteria } from './matchEngine.ts';
import { rankCandidates } from './rankingEngine.ts';
import { aggregateEvidenceConfidence, computeRelationshipHealth, decayStrength } from './relationshipEngine.ts';
import { modeAllows } from './discoveryModes.ts';
import { matchesSuppression } from './edgeFallbacks.ts';

const intent: IntentCriteria = {
  title: 'European climate infrastructure founders',
  description: 'Looking for Series A founders building grid storage software.',
  category: 'founder',
  industries: ['Climate Tech'],
  geographies: ['Europe'],
  seniority: 'C-Level',
  expertise: ['Grid storage', 'Energy software'],
  desiredOutcome: 'Evaluate Series A lead investment',
  exclusions: [],
};

const candidate: CandidateProfile = {
  id: 'cand_1',
  anonymizedDescriptor: 'CEO of a grid optimization startup',
  industry: 'Climate Tech',
  region: 'Europe',
  seniority: 'CEO',
  expertise: ['Grid storage', 'Energy software'],
  declaredOffers: ['Series A investment opportunity'],
  declaredNeeds: ['Lead climate investor'],
  availability: 'open',
  verificationStatus: 'confirmed',
  hasWarmPath: true,
  pathHops: 2,
  pathScore: 0.9,
  freshnessDays: 3,
  visibilityScope: 'approved_network',
};

test('text similarity canonicalizes synonyms, stopwords, phrases and ranks documents', () => {
  const aiTokens = canonicalTokens('AI infrastructure for machine learning');
  assert.ok(aiTokens.includes('ai'));
  assert.ok(!aiTokens.includes('artificial'));
  assert.ok(!aiTokens.includes('for'));
  assert.equal(jaccard([], ['ai']), 0);
  assert.equal(overlapCoefficient([], []), 0);
  assert.equal(overlapCoefficient(['ai', 'data'], ['ai', 'climate', 'data']), 1);
  assert.equal(phraseIncludes(['chair', 'manufacturing'], ['ai']), false);
  assert.equal(phraseIncludes(['ai', 'infrastructure'], ['ai']), true);
  const ranked = rankDocuments(
    'climate founders',
    [
      { id: 'a', title: 'Unrelated note', body: 'Some climate founders text' },
      { id: 'b', title: 'Climate founders', body: 'Other' },
    ],
    (d) => [
      { text: d.title, weight: 3 },
      { text: d.body, weight: 1 },
    ],
  );
  assert.equal(ranked[0]?.id, 'b');
  assert.ok((ranked[0]?.score ?? 0) > (ranked[1]?.score ?? 0));
});

test('graph engine finds strongest weighted paths, connectors and centrality', () => {
  const edges: GraphEdge[] = [
    { id: 'e1', from: 'a', to: 'b', strength: 0.9, confidence: 0.9, verificationStatus: 'confirmed' },
    { id: 'e2', from: 'b', to: 'c', strength: 0.8, confidence: 0.8, verificationStatus: 'confirmed' },
    { id: 'e3', from: 'a', to: 'c', strength: 0.3, confidence: 0.3, verificationStatus: 'inferred' },
  ];
  const graph = buildGraph(edges);
  const paths = bestPaths(graph, 'a', 'c', { maxHops: 4, maxPaths: 3 });
  assert.equal(paths.length, 2);
  assert.deepEqual(paths[0]?.nodeIds, ['a', 'b', 'c']);
  assert.equal(paths[0]?.connectorId, 'b');
  assert.equal(paths[0]?.hopCount, 2);
  assert.ok((paths[0]?.score ?? 0) > (paths[1]?.score ?? 0));
  assert.deepEqual(bestPaths(graph, 'a', 'missing'), []);
  const centrality = computeCentrality(buildGraph(edges.slice(0, 2)));
  assert.equal(centrality.get('b')?.degree, 2);
  assert.ok((centrality.get('b')?.pagerank ?? 0) > (centrality.get('a')?.pagerank ?? 0));
  assert.ok((centrality.get('b')?.betweenness ?? 0) > 0);
  const connectors = recommendConnectors(graph, 'a', ['c'], { maxHops: 4, limit: 5 });
  assert.equal(connectors[0]?.personId, 'b');
  assert.equal(connectors[0]?.pathsThrough, 1);
});

test('match engine uses nine weighted signals, preserves provenance and does not inflate missing data', () => {
  const good = evaluateMatch(intent, candidate);
  assert.equal(good.eligible, true);
  assert.equal(good.signals.length, 9);
  assert.equal(Math.round(good.signals.reduce((sum, s) => sum + s.weight, 0) * 100) / 100, 1);
  assert.ok(good.compositeScore >= 75);
  assert.equal(good.confidenceBand, 'high');
  assert.equal(good.provenanceTier, 'confirmed');

  const sparse = evaluateMatch(intent, {
    ...candidate,
    declaredOffers: [],
    expertise: [],
    declaredNeeds: [],
    seniority: '',
  });
  assert.equal(sparse.eligible, true);
  const complementarity = sparse.signals.find((s) => s.key === 'intent_complementarity');
  assert.equal(complementarity?.score, 50);
  assert.equal(complementarity?.provenance, 'unverified');
  assert.ok(sparse.dataCompleteness < 1);

  const never = evaluateMatch(intent, { ...candidate, visibilityScope: 'never_match' });
  assert.equal(never.eligible, false);
  assert.equal(never.compositeScore, 0);

  const excludedByTypedRule = evaluateMatch(
    { ...intent, exclusionRules: [{ type: 'industry', value: 'climate' }] },
    candidate,
  );
  assert.equal(excludedByTypedRule.eligible, false);
  assert.match(excludedByTypedRule.exclusionReason ?? '', /Excluded/);

  const boundary = evaluateMatch(
    { ...intent, exclusionRules: [{ type: 'company', value: 'AI' }] },
    { ...candidate, companyName: 'Chair Manufacturing' },
  );
  assert.equal(boundary.eligible, true);

  const failedConstraint = evaluateMatch(
    { ...intent, constraints: [{ field: 'seniority', operator: 'equals', value: 'VP', required: true }] },
    candidate,
  );
  assert.equal(failedConstraint.eligible, false);
  assert.match(failedConstraint.exclusionReason ?? '', /Constraint not met/);

  const nonRequiredConstraint = evaluateMatch(
    { ...intent, constraints: [{ field: 'seniority', operator: 'equals', value: 'VP', required: false }] },
    candidate,
  );
  assert.equal(nonRequiredConstraint.eligible, true);
});

test('ranking engine applies feedback, freshness, diversity, company caps and deterministic tie-breaks', () => {
  const base = {
    personLabel: 'Climate founder in Europe',
    industry: 'Climate Tech',
    expertise: ['grid storage'],
    compositeScore: 80,
    freshnessDays: 5,
    priority: 'high' as const,
  };
  const excluded = rankCandidates([
    { ...base, personId: 'p1', feedback: { relevant: 0, notRelevant: 2, falsePositive: 0, duplicate: 0, exclude: 0 } },
    { ...base, personId: 'p2' },
  ]);
  const excludedEntry = excluded.find((r) => r.personId === 'p1');
  assert.equal(excludedEntry?.excluded, true);
  assert.equal(excluded[0]?.personId, 'p2');
  assert.equal(excluded[excluded.length - 1]?.personId, 'p1');

  const boosted = rankCandidates([
    { ...base, personId: 'a', compositeScore: 70, feedback: { relevant: 2, notRelevant: 0, falsePositive: 0, duplicate: 0, exclude: 0 } },
    { ...base, personId: 'b', compositeScore: 70, feedback: { relevant: 0, notRelevant: 1, falsePositive: 0, duplicate: 0, exclude: 0 } },
  ]);
  assert.equal(boosted[0]?.personId, 'a');
  assert.ok((boosted[0]?.rankScore ?? 0) > (boosted[1]?.rankScore ?? 0));

  const diverse = rankCandidates([
    { ...base, personId: 'near1', companyId: 'co1', personLabel: 'Climate founder Europe', industry: 'Climate Tech' },
    { ...base, personId: 'near2', companyId: 'co2', personLabel: 'Climate founder Europe', industry: 'Climate Tech' },
    { ...base, personId: 'other', companyId: 'co3', personLabel: 'Healthcare operator Asia', industry: 'Healthcare', expertise: ['hospital ops'] },
  ]);
  assert.equal(diverse[0]?.personId, 'near1');
  assert.equal(diverse[1]?.personId, 'other');

  const capped = rankCandidates([
    { ...base, personId: 'c1', companyId: 'same' },
    { ...base, personId: 'c2', companyId: 'same' },
    { ...base, personId: 'c3', companyId: 'same' },
    { ...base, personId: 'c4', companyId: 'other' },
  ]);
  assert.equal(capped[capped.length - 1]?.personId, 'c3');
  assert.ok(capped.findIndex((r) => r.personId === 'c4') < capped.findIndex((r) => r.personId === 'c3'));

  const fresh = rankCandidates([
    { ...base, personId: 'stale', freshnessDays: 300, compositeScore: 80 },
    { ...base, personId: 'fresh', freshnessDays: 1, compositeScore: 80 },
  ]);
  assert.equal(fresh[0]?.personId, 'fresh');

  const tieA = rankCandidates([{ ...base, personId: 'b' }, { ...base, personId: 'a' }]);
  const tieB = rankCandidates([{ ...base, personId: 'a' }, { ...base, personId: 'b' }]);
  assert.deepEqual(tieA.map((r) => r.personId), tieB.map((r) => r.personId));
});

test('relationship engine preserves health bands, decays strength and aggregates evidence', () => {
  assert.equal(
    computeRelationshipHealth({ strength: 0.9, daysSinceLastConfirmed: 3, recentNotesCount: 2, status: 'active' }).band,
    'warm',
  );
  assert.equal(
    computeRelationshipHealth({ strength: 0.5, daysSinceLastConfirmed: 70, recentNotesCount: 0, status: 'active' }).band,
    'dormant',
  );
  assert.equal(computeRelationshipHealth({ strength: 0.9, daysSinceLastConfirmed: 1, recentNotesCount: 1, status: 'archived' }).band, 'dormant');
  assert.equal(decayStrength(1, 90), 0.5);
  assert.equal(decayStrength(1, 0), 1);
  const agg = aggregateEvidenceConfidence([
    { verificationStatus: 'confirmed', confidence: 0.9, lastConfirmedAt: new Date() },
    { verificationStatus: 'unverified', confidence: 0.4, lastConfirmedAt: new Date() },
  ]);
  assert.equal(agg.count, 2);
  assert.ok(agg.confidence > 0.4 && agg.confidence < 0.9);
});

test('discovery modes and suppression helper enforce their rules', () => {
  const candidateMode = { id: 'p', linkedUserId: 'u1', isFederated: true, nodeKind: 'person', directNeighbor: false, hasWarmPath: true };
  const ctx = { eventRsvpUserIds: new Set(['u1']) };
  assert.equal(modeAllows('intent', candidateMode, ctx), true);
  assert.equal(modeAllows('relationship', candidateMode, ctx), true);
  assert.equal(modeAllows('federated', candidateMode, ctx), true);
  assert.equal(modeAllows('internal_network', candidateMode, ctx), false);
  assert.equal(modeAllows('event_ecosystem', candidateMode, ctx), true);
  assert.equal(modeAllows('relationship', { ...candidateMode, directNeighbor: true }, ctx), false);

  const now = new Date();
  const rules = [
    { id: 'r1', subjectKey: 'organization', counterpartyKey: 'p1', ruleReason: 'org_policy', active: true },
    { id: 'r2', subjectKey: 'user_1', counterpartyKey: 'acme.com', ruleReason: 'user_block', active: true },
    { id: 'r3', subjectKey: 'user_1', counterpartyKey: 'expired', ruleReason: 'org_policy', active: true, expiresAt: new Date(now.getTime() - 1000) },
  ];
  assert.equal(matchesSuppression({ id: 'p1' }, rules, 'user_1', now).suppressed, true);
  assert.equal(matchesSuppression({ id: 'p2', email: 'x@acme.com' }, rules, 'user_1', now).suppressed, true);
  assert.equal(matchesSuppression({ id: 'expired' }, rules, 'user_1', now).suppressed, false);
  assert.equal(matchesSuppression({ id: 'p1' }, rules, 'other_user', now).suppressed, true);
});
