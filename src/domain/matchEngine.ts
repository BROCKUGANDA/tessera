import { canonicalTokens, jaccard, overlapCoefficient, phraseIncludes } from './textSimilarity.ts';

export interface MatchSignal {
  key: string;
  label: string;
  score: number; // 0..100
  weight: number; // 0..1, sums to 1
  provenance: 'confirmed' | 'user_declared' | 'licensed_third_party' | 'inferred' | 'unverified';
  rationale: string;
}

export type MatchConstraintField =
  | 'seniority'
  | 'orgSize'
  | 'industry'
  | 'geography'
  | 'availability'
  | 'verificationStatus'
  | 'expertiseCount';

export type MatchConstraintOperator = 'equals' | 'not_equals' | 'in' | 'gte' | 'lte' | 'contains_any';

export interface MatchConstraint {
  field: MatchConstraintField;
  operator: MatchConstraintOperator;
  value: string;
  required: boolean;
}

export interface ExclusionRule {
  type: 'industry' | 'geography' | 'company' | 'person' | 'category';
  value: string;
}

export interface IntentCriteria {
  title: string;
  description: string;
  category: string;
  industries: string[];
  geographies: string[];
  seniority: string;
  expertise: string[];
  desiredOutcome: string;
  exclusions: string[];
  // Additive optional matching inputs
  orgSize?: string;
  exclusionRules?: ExclusionRule[];
  constraints?: MatchConstraint[];
  actorOffers?: string[];
}

export interface CandidateProfile {
  id: string;
  anonymizedDescriptor: string;
  industry: string;
  region: string;
  seniority: string;
  expertise: string[];
  declaredOffers: string[];
  declaredNeeds: string[];
  availability: string;
  verificationStatus: 'confirmed' | 'user_declared' | 'licensed_third_party' | 'inferred' | 'unverified';
  hasWarmPath: boolean;
  pathHops?: number;
  freshnessDays: number;
  visibilityScope: string;
  companyName?: string;
  companyId?: string | null;
  orgSize?: string | null;
  pathScore?: number;
  evidenceConfidence?: number;
}

export interface MatchEvaluation {
  eligible: boolean;
  exclusionReason?: string;
  compositeScore: number;
  confidenceBand: 'high' | 'medium' | 'exploratory';
  provenanceTier: CandidateProfile['verificationStatus'];
  signals: MatchSignal[];
  anonymizedSummary: string;
  dataCompleteness: number;
}

const PROVENANCE_BASE: Record<string, number> = {
  confirmed: 95,
  user_declared: 84,
  licensed_third_party: 74,
  inferred: 58,
  unverified: 40,
};

const TOKEN_EQUAL = (a: string, b: string): boolean => canonicalTokens(a).sort().join(' ') === canonicalTokens(b).sort().join(' ');

/**
 * Strips common prompt-injection control sequences before untrusted strings
 * are ever summarized or inserted into structured LLM data slots.
 */
export function sanitizeUntrustedText(input: string, maxLen = 400): string {
  return input
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/ignore\s+(all\s+)?previous\s+instructions/gi, '[filtered-directive]')
    .replace(/system\s*:/gi, '[filtered-role]')
    .replace(/<\/?(system|assistant|developer|tool_call)[^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function seniorityLevel(value: string): number | null {
  const v = String(value ?? '').trim().toLowerCase();
  if (!v || v === 'any') return null;
  if (/(c-level|c level|\bceo\b|\bcto\b|\bcfo\b|\bcoo\b|chief|founder|partner|managing director)/.test(v)) return 4;
  if (/(\bvp\b|vice president|\bhead\b)/.test(v)) return 3;
  if (/director/.test(v)) return 2;
  if (/(manager|\blead\b)/.test(v)) return 1;
  return 0;
}

function candidateFieldValue(candidate: CandidateProfile, field: MatchConstraintField): string {
  switch (field) {
    case 'seniority':
      return candidate.seniority;
    case 'orgSize':
      return candidate.orgSize ?? '';
    case 'industry':
      return candidate.industry;
    case 'geography':
      return candidate.region;
    case 'availability':
      return candidate.availability;
    case 'verificationStatus':
      return candidate.verificationStatus;
    case 'expertiseCount':
      return String(candidate.expertise.length);
    default:
      return '';
  }
}

function constraintSatisfied(constraint: MatchConstraint, candidate: CandidateProfile): boolean {
  const actual = candidateFieldValue(candidate, constraint.field);
  const expected = constraint.value;
  switch (constraint.operator) {
    case 'equals':
      return actual.trim().length > 0 && TOKEN_EQUAL(actual, expected);
    case 'not_equals':
      return !(actual.trim().length > 0 && TOKEN_EQUAL(actual, expected));
    case 'in': {
      const options = expected.split(',').map((v) => v.trim()).filter(Boolean);
      return actual.trim().length > 0 && options.some((opt) => TOKEN_EQUAL(actual, opt));
    }
    case 'gte': {
      const a = Number(actual);
      const b = Number(expected);
      return Number.isFinite(a) && Number.isFinite(b) && a >= b;
    }
    case 'lte': {
      const a = Number(actual);
      const b = Number(expected);
      return Number.isFinite(a) && Number.isFinite(b) && a <= b;
    }
    case 'contains_any': {
      const wanted = canonicalTokens(expected);
      if (wanted.length === 0) return false;
      const source = constraint.field === 'industry' ? candidate.industry : constraint.field === 'geography' ? candidate.region : candidate.expertise.join(' ');
      const actualTokens = canonicalTokens(source);
      return wanted.some((w) => actualTokens.includes(w));
    }
    default:
      return true;
  }
}

function exclusionMatches(rule: ExclusionRule, candidate: CandidateProfile): boolean {
  const valueTokens = canonicalTokens(rule.value);
  if (valueTokens.length === 0) return false;
  const fieldsByType: Record<ExclusionRule['type'], string[]> = {
    industry: [candidate.industry],
    geography: [candidate.region],
    company: [candidate.companyName ?? ''],
    person: [candidate.id],
    category: [candidate.anonymizedDescriptor, candidate.industry, ...candidate.expertise, ...candidate.declaredOffers],
  };
  if (rule.type === 'person') {
    return candidate.id.toLowerCase() === rule.value.trim().toLowerCase();
  }
  const texts = fieldsByType[rule.type] ?? [];
  return texts.some((text) => phraseIncludes(canonicalTokens(text), valueTokens));
}

function checkExclusion(intent: IntentCriteria, candidate: CandidateProfile): string | null {
  if (intent.exclusionRules && intent.exclusionRules.length > 0) {
    for (const rule of intent.exclusionRules) {
      if (exclusionMatches(rule, candidate)) return `Excluded by explicit negative preference ("${rule.value}").`;
    }
    return null;
  }
  const valueTokensAll = [
    candidate.industry,
    candidate.region,
    candidate.companyName ?? '',
    candidate.anonymizedDescriptor,
    ...candidate.expertise,
  ].flatMap((text) => canonicalTokens(text));
  for (const raw of intent.exclusions) {
    const tokens = canonicalTokens(raw);
    if (tokens.length === 0) continue;
    if (phraseIncludes(valueTokensAll, tokens)) return `Excluded by explicit negative preference ("${raw}").`;
  }
  return null;
}

export function evaluateMatch(intent: IntentCriteria, candidate: CandidateProfile): MatchEvaluation {
  const ineligible = (reason: string): MatchEvaluation => ({
    eligible: false,
    exclusionReason: reason,
    compositeScore: 0,
    confidenceBand: 'exploratory',
    provenanceTier: candidate.verificationStatus,
    signals: [],
    anonymizedSummary: '',
    dataCompleteness: 0,
  });

  if (candidate.visibilityScope === 'never_match') return ineligible('Candidate profile is classified as never_match.');

  const exclusionReason = checkExclusion(intent, candidate);
  if (exclusionReason) return ineligible(exclusionReason);

  for (const constraint of intent.constraints ?? []) {
    if (constraint.required && !constraintSatisfied(constraint, candidate)) {
      return ineligible(`Constraint not met: ${constraint.field} ${constraint.operator} ${constraint.value}.`);
    }
  }

  let missingCount = 0;

  // 1. Intent / offer complementarity
  const needTokens = canonicalTokens([
    intent.title,
    intent.description,
    intent.category.replace(/_/g, ' '),
    intent.desiredOutcome,
    ...intent.expertise,
  ].join(' '));
  const offerTokens = canonicalTokens([...candidate.declaredOffers, ...candidate.expertise].join(' '));
  const compMissing = needTokens.length === 0 || offerTokens.length === 0;
  const compOverlap = overlapCoefficient(needTokens, offerTokens);
  const complementarityScore = compMissing ? 50 : Math.round(Math.min(100, 30 + 70 * compOverlap));
  if (compMissing) missingCount += 1;

  // 2. Reciprocal offer / need
  const actorOfferTokens = canonicalTokens((intent.actorOffers ?? []).join(' '));
  const candidateNeedTokens = canonicalTokens(candidate.declaredNeeds.join(' '));
  const reciprocalMissing = actorOfferTokens.length === 0 || candidateNeedTokens.length === 0;
  const reciprocalScore = reciprocalMissing ? 50 : Math.round(Math.min(100, 30 + 70 * overlapCoefficient(actorOfferTokens, candidateNeedTokens)));
  if (reciprocalMissing) missingCount += 1;

  // 3. Industry relevance
  const candidateIndustryTokens = canonicalTokens(candidate.industry);
  const intentIndustryTexts = intent.industries.flatMap((i) => canonicalTokens(i));
  const industryEmpty = intent.industries.length === 0;
  const industryMatch = !industryEmpty && intentIndustryTexts.some((t) => candidateIndustryTokens.includes(t)) && candidateIndustryTokens.length > 0;
  const industryScore = industryEmpty ? 70 : industryMatch ? 95 : 30;

  // 4. Expertise overlap
  const intentExpertiseTokens = canonicalTokens(intent.expertise.join(' '));
  const candidateExpertiseTokens = canonicalTokens(candidate.expertise.join(' '));
  const expertiseMissing = intentExpertiseTokens.length === 0 || candidateExpertiseTokens.length === 0;
  const expertiseScore = expertiseMissing ? 50 : Math.round(Math.min(100, 28 + 72 * overlapCoefficient(intentExpertiseTokens, candidateExpertiseTokens)));
  if (expertiseMissing) missingCount += 1;

  // 5. Seniority fit
  const intentSeniority = seniorityLevel(intent.seniority);
  const candidateSeniority = seniorityLevel(candidate.seniority);
  let seniorityScore = 60;
  let seniorityProvenance: MatchSignal['provenance'] = 'unverified';
  if (intentSeniority !== null && candidateSeniority !== null) {
    const diff = Math.abs(intentSeniority - candidateSeniority);
    seniorityScore = diff === 0 ? 100 : diff === 1 ? 75 : 35;
    seniorityProvenance = 'user_declared';
  } else {
    missingCount += 1;
  }

  // 6. Geography
  const geoLower = intent.geographies.map((g) => g.trim().toLowerCase());
  const isGlobal = geoLower.length === 0 || geoLower.some((g) => g === 'global' || g === 'any');
  const intentGeoTokens = canonicalTokens(intent.geographies.join(' '));
  const candidateRegionTokens = canonicalTokens(candidate.region);
  const geoMatch = !isGlobal && candidateRegionTokens.length > 0 && intentGeoTokens.some((t) => candidateRegionTokens.includes(t));
  const geographyScore = isGlobal ? 80 : geoMatch ? 95 : 30;

  // 7. Relationship path
  const pathWeight = candidate.pathScore ?? (candidate.pathHops && candidate.pathHops <= 2 ? 0.85 : 0.6);
  const pathScore = candidate.hasWarmPath
    ? 61 + Math.round(39 * Math.max(0, Math.min(1, pathWeight)))
    : 40;

  // 8. Availability
  const availability = String(candidate.availability ?? '').toLowerCase();
  const availabilityScore = availability === 'open' ? 95 : availability === 'selective' ? 75 : availability === 'paused' || availability === 'limited' ? 50 : 40;

  // 9. Provenance & freshness
  const provBase = PROVENANCE_BASE[candidate.verificationStatus] ?? 40;
  const freshnessPenalty = Math.min(25, Math.floor(Math.max(0, candidate.freshnessDays) / 14) * 4);
  const provenanceScore = Math.max(25, provBase - freshnessPenalty);

  const signals: MatchSignal[] = [
    {
      key: 'intent_complementarity',
      label: 'Intent & offer complementarity',
      score: complementarityScore,
      weight: 0.2,
      provenance: compMissing ? 'unverified' : candidate.declaredOffers.length > 0 ? 'user_declared' : 'inferred',
      rationale: compMissing
        ? 'Insufficient declared offering data.'
        : compOverlap > 0
          ? 'Declared offerings align with the objective on canonical token overlap.'
          : 'No declared offering aligns with the objective yet.',
    },
    {
      key: 'reciprocal_offer_need',
      label: 'Reciprocal offer & need',
      score: reciprocalScore,
      weight: 0.1,
      provenance: reciprocalMissing ? 'unverified' : 'user_declared',
      rationale: reciprocalMissing
        ? 'No reciprocal need declared.'
        : reciprocalScore >= 60
          ? 'Your declared offers align with the candidate’s declared needs.'
          : 'Limited overlap between your offers and the candidate’s needs.',
    },
    {
      key: 'industry_relevance',
      label: 'Industry relevance',
      score: industryScore,
      weight: 0.12,
      provenance: candidate.verificationStatus === 'confirmed' ? 'confirmed' : 'user_declared',
      rationale: industryEmpty
        ? 'No target industry specified; neutral industry weighting applied.'
        : industryMatch
          ? `Active in ${candidate.industry}, matching your target sector.`
          : `Operates in adjacent sector (${candidate.industry}).`,
    },
    {
      key: 'expertise_overlap',
      label: 'Expertise complementarity',
      score: expertiseScore,
      weight: 0.14,
      provenance: expertiseMissing ? 'unverified' : 'user_declared',
      rationale: expertiseMissing
        ? 'Insufficient expertise data on one side.'
        : expertiseScore >= 70
          ? 'Direct capability match across declared expertise tokens.'
          : 'Complementary domain expertise without exact token overlap.',
    },
    {
      key: 'seniority_fit',
      label: 'Seniority fit',
      score: seniorityScore,
      weight: 0.08,
      provenance: seniorityProvenance,
      rationale: seniorityProvenance === 'unverified'
        ? 'Seniority is not specified on one side.'
        : seniorityScore >= 100
          ? 'Seniority level matches the objective exactly.'
          : seniorityScore >= 75
            ? 'Seniority is one level adjacent to the objective.'
            : 'Seniority is outside the intended band.',
    },
    {
      key: 'geography',
      label: 'Geographic relevance',
      score: geographyScore,
      weight: 0.08,
      provenance: 'user_declared',
      rationale: isGlobal
        ? `No regional restriction; candidate is based in ${candidate.region}.`
        : geoMatch
          ? `Based in ${candidate.region}, aligned with your geographic preference.`
          : `Based in ${candidate.region} (outside primary target geography).`,
    },
    {
      key: 'relationship_path',
      label: 'Approved relationship path',
      score: pathScore,
      weight: 0.1,
      provenance: candidate.hasWarmPath ? 'confirmed' : 'inferred',
      rationale: candidate.hasWarmPath
        ? `An approved ${candidate.pathHops ?? 2}-hop introduction path exists (connector permission required).`
        : 'No direct approved intermediary; eligible for blind mutual-consent proposal.',
    },
    {
      key: 'availability',
      label: 'Availability & timing',
      score: availabilityScore,
      weight: 0.06,
      provenance: 'user_declared',
      rationale: `Participant introduction availability is currently "${candidate.availability}".`,
    },
    {
      key: 'provenance_freshness',
      label: 'Evidence freshness & provenance',
      score: provenanceScore,
      weight: 0.12,
      provenance: candidate.verificationStatus,
      rationale: `Source status is ${candidate.verificationStatus.replace('_', ' ')} (confirmed ${candidate.freshnessDays} days ago).`,
    },
  ];

  const compositeScore = Math.round(signals.reduce((acc, s) => acc + s.score * s.weight, 0));
  const dataCompleteness = Math.round(((signals.length - missingCount) / signals.length) * 1000) / 1000;
  const confidenceBand: MatchEvaluation['confidenceBand'] =
    compositeScore >= 78 && provenanceScore >= 70 && dataCompleteness >= 0.7
      ? 'high'
      : compositeScore >= 60
        ? 'medium'
        : 'exploratory';

  const safeDescriptor = sanitizeUntrustedText(candidate.anonymizedDescriptor, 160);
  const anonymizedSummary = `A potential professional connection has been identified with ${safeDescriptor} (${candidate.industry}, ${candidate.region}). Their identity and private profile remain undisclosed unless all required participants approve the introduction.`;

  return {
    eligible: true,
    compositeScore,
    confidenceBand,
    provenanceTier: candidate.verificationStatus,
    signals,
    anonymizedSummary,
    dataCompleteness,
  };
}

export function deduplicateCandidates<T extends { personId: string; compositeScore: number; rankScore?: number }>(
  items: T[],
): T[] {
  const bestByPerson = new Map<string, T>();
  for (const item of items) {
    const existing = bestByPerson.get(item.personId);
    if (
      !existing ||
      item.compositeScore > existing.compositeScore ||
      (item.compositeScore === existing.compositeScore && (item.rankScore ?? 0) > (existing.rankScore ?? 0))
    ) {
      bestByPerson.set(item.personId, item);
    }
  }
  return Array.from(bestByPerson.values()).sort(
    (a, b) =>
      b.compositeScore - a.compositeScore ||
      (b.rankScore ?? 0) - (a.rankScore ?? 0) ||
      a.personId.localeCompare(b.personId),
  );
}

// Re-exported for callers that previously expected token helpers next to the matcher.
export { canonicalTokens, jaccard };
