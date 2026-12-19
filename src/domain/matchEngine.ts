export interface MatchSignal {
  key: string;
  label: string;
  score: number; // 0..100
  weight: number; // 0..1, sums to 1
  provenance: 'confirmed' | 'user_declared' | 'licensed_third_party' | 'inferred' | 'unverified';
  rationale: string;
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
}

export interface MatchEvaluation {
  eligible: boolean;
  exclusionReason?: string;
  compositeScore: number;
  confidenceBand: 'high' | 'medium' | 'exploratory';
  provenanceTier: CandidateProfile['verificationStatus'];
  signals: MatchSignal[];
  anonymizedSummary: string;
}

function normalize(list: string[]): string[] {
  return list.map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function overlapRatio(a: string[], b: string[]): { ratio: number; matched: string[] } {
  const na = normalize(a);
  const nb = normalize(b);
  if (na.length === 0 || nb.length === 0) return { ratio: 0.4, matched: [] };
  const matched: string[] = [];
  for (const item of na) {
    if (nb.some((other) => other.includes(item) || item.includes(other))) {
      matched.push(item);
    }
  }
  return { ratio: matched.length / na.length, matched };
}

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

export function evaluateMatch(
  intent: IntentCriteria,
  candidate: CandidateProfile,
): MatchEvaluation {
  if (candidate.visibilityScope === 'never_match') {
    return {
      eligible: false,
      exclusionReason: 'Candidate profile is classified as never_match.',
      compositeScore: 0,
      confidenceBand: 'exploratory',
      provenanceTier: candidate.verificationStatus,
      signals: [],
      anonymizedSummary: '',
    };
  }

  const exclusions = normalize(intent.exclusions);
  const haystack = [
    candidate.industry,
    candidate.region,
    candidate.companyName ?? '',
    candidate.anonymizedDescriptor,
    ...candidate.expertise,
  ]
    .join(' ')
    .toLowerCase();

  for (const ex of exclusions) {
    if (ex.length >= 2 && haystack.includes(ex)) {
      return {
        eligible: false,
        exclusionReason: `Excluded by explicit negative preference ("${ex}").`,
        compositeScore: 0,
        confidenceBand: 'exploratory',
        provenanceTier: candidate.verificationStatus,
        signals: [],
        anonymizedSummary: '',
      };
    }
  }

  // Signal 1: Intent / Need-Offer Complementarity
  const offerTokens = [...candidate.declaredOffers, ...candidate.expertise];
  const needTokens = [
    intent.category.replace('_', ' '),
    ...intent.expertise,
    ...intent.desiredOutcome.split(/\s+/).filter((w) => w.length > 4),
  ];
  const comp = overlapRatio(needTokens.slice(0, 6), offerTokens);
  const complementarityScore = Math.round(Math.min(100, 35 + comp.ratio * 65));

  // Signal 2: Industry Relevance
  const indMatch = overlapRatio(intent.industries, [candidate.industry]);
  const industryScore =
    intent.industries.length === 0 ? 70 : indMatch.matched.length > 0 ? 94 : 32;

  // Signal 3: Geographic Relevance
  const geoMatch = overlapRatio(intent.geographies, [candidate.region]);
  const isGlobal = normalize(intent.geographies).some((g) => g === 'global' || g === 'any');
  const geographyScore =
    intent.geographies.length === 0 || isGlobal ? 80 : geoMatch.matched.length > 0 ? 95 : 35;

  // Signal 4: Expertise Overlap
  const expMatch = overlapRatio(intent.expertise, candidate.expertise);
  const expertiseScore = Math.round(Math.min(100, 28 + expMatch.ratio * 72));

  // Signal 5: Relationship Path Strength
  const pathScore = candidate.hasWarmPath
    ? candidate.pathHops && candidate.pathHops <= 2
      ? 92
      : 76
    : 45;

  // Signal 6: Availability & Timing
  const availabilityScore =
    candidate.availability === 'open'
      ? 95
      : candidate.availability === 'selective'
        ? 78
        : 25;

  // Signal 7: Provenance & Freshness
  const provBase =
    candidate.verificationStatus === 'confirmed'
      ? 95
      : candidate.verificationStatus === 'user_declared'
        ? 84
        : candidate.verificationStatus === 'licensed_third_party'
          ? 74
          : candidate.verificationStatus === 'inferred'
            ? 58
            : 40;
  const freshnessPenalty = Math.min(25, Math.floor(candidate.freshnessDays / 14) * 4);
  const provenanceScore = Math.max(25, provBase - freshnessPenalty);

  const signals: MatchSignal[] = [
    {
      key: 'intent_complementarity',
      label: 'Intent & offer complementarity',
      score: complementarityScore,
      weight: 0.24,
      provenance: candidate.declaredOffers.length > 0 ? 'user_declared' : 'inferred',
      rationale:
        comp.matched.length > 0
          ? `Declared offerings align with your objective across ${comp.matched.slice(0, 3).join(', ')}.`
          : 'Inferred thematic alignment; review additional context before proposing.',
    },
    {
      key: 'industry_relevance',
      label: 'Industry relevance',
      score: industryScore,
      weight: 0.18,
      provenance: candidate.verificationStatus === 'confirmed' ? 'confirmed' : 'user_declared',
      rationale:
        indMatch.matched.length > 0
          ? `Active in ${candidate.industry}, matching your target sector.`
          : `Operates in adjacent sector (${candidate.industry}).`,
    },
    {
      key: 'expertise_overlap',
      label: 'Expertise complementarity',
      score: expertiseScore,
      weight: 0.18,
      provenance: 'user_declared',
      rationale:
        expMatch.matched.length > 0
          ? `Direct capability match on ${expMatch.matched.slice(0, 3).join(', ')}.`
          : 'Complementary domain expertise without exact keyword overlap.',
    },
    {
      key: 'geography',
      label: 'Geographic relevance',
      score: geographyScore,
      weight: 0.12,
      provenance: 'user_declared',
      rationale:
        geoMatch.matched.length > 0 || isGlobal
          ? `Based in ${candidate.region}, aligned with your geographic preference.`
          : `Based in ${candidate.region} (outside primary target geography).`,
    },
    {
      key: 'relationship_path',
      label: 'Approved relationship path',
      score: pathScore,
      weight: 0.12,
      provenance: candidate.hasWarmPath ? 'confirmed' : 'inferred',
      rationale: candidate.hasWarmPath
        ? `An approved ${candidate.pathHops ?? 2}-hop introduction path exists (connector permission required).`
        : 'No direct approved intermediary; eligible for blind mutual-consent proposal.',
    },
    {
      key: 'availability',
      label: 'Availability & timing',
      score: availabilityScore,
      weight: 0.08,
      provenance: 'user_declared',
      rationale: `Participant introduction availability is currently "${candidate.availability}".`,
    },
    {
      key: 'provenance_freshness',
      label: 'Evidence freshness & provenance',
      score: provenanceScore,
      weight: 0.08,
      provenance: candidate.verificationStatus,
      rationale: `Source status is ${candidate.verificationStatus.replace('_', ' ')} (confirmed ${candidate.freshnessDays} days ago).`,
    },
  ];

  const compositeScore = Math.round(
    signals.reduce((acc, s) => acc + s.score * s.weight, 0),
  );

  const confidenceBand: MatchEvaluation['confidenceBand'] =
    compositeScore >= 78 && provenanceScore >= 70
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
    provenanceTier: candidate.verificationStatus === 'confirmed' ? 'user_declared' : 'inferred',
    signals,
    anonymizedSummary,
  };
}

export function deduplicateCandidates<T extends { personId: string; compositeScore: number }>(
  items: T[],
): T[] {
  const bestByPerson = new Map<string, T>();
  for (const item of items) {
    const existing = bestByPerson.get(item.personId);
    if (!existing || item.compositeScore > existing.compositeScore) {
      bestByPerson.set(item.personId, item);
    }
  }
  return Array.from(bestByPerson.values()).sort((a, b) => b.compositeScore - a.compositeScore);
}
