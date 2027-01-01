export const STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'and', 'the', 'of', 'to', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as',
  'is', 'are', 'be', 'or', 'it', 'this', 'that', 'our', 'your', 'their', 'we', 'you', 'they',
  'will', 'can', 'has', 'have', 'had', 'not', 'but', 'if', 'into', 'over', 'more', 'most',
]);

export const SYNONYM_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ['ai', 'artificial intelligence', 'ml', 'machine learning'],
  ['vc', 'venture capital'],
  ['gtm', 'go to market'],
  ['b2b'],
  ['saas'],
  ['fintech', 'financial technology'],
  ['climate', 'climate tech', 'cleantech', 'energy'],
  ['healthtech', 'health tech', 'healthcare'],
  ['recruiting', 'recruitment', 'executive search', 'talent'],
  ['capital', 'funding', 'investment', 'investor'],
  ['founder', 'entrepreneur'],
  ['design partner', 'design partnership'],
  ['blockchain', 'crypto', 'web3'],
  ['data', 'analytics'],
  ['security', 'cybersecurity'],
  ['legal', 'compliance'],
  ['operations', 'ops'],
  ['product', 'product management'],
];

const SYNONYM_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const group of SYNONYM_GROUPS) {
    const canonical = group[0];
    if (!canonical) continue;
    for (const term of group) map.set(term, canonical);
  }
  return map;
})();

/** Lowercase, strip punctuation, drop stopwords/short tokens, canonicalize synonyms, dedupe. */
export function canonicalTokens(input: string): string[] {
  const raw = String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of raw) {
    const canonical = SYNONYM_MAP.get(token) ?? token;
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  return out;
}

export function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let intersection = 0;
  for (const token of sa) if (sb.has(token)) intersection += 1;
  const union = sa.size + sb.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function overlapCoefficient(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let intersection = 0;
  for (const token of sa) if (sb.has(token)) intersection += 1;
  return intersection / Math.min(sa.size, sb.size);
}

/** Contiguous token-subsequence test; avoids raw substring false positives (e.g. "ai" vs "chair"). */
export function phraseIncludes(haystack: string[], phrase: string[]): boolean {
  if (haystack.length === 0 || phrase.length === 0) return false;
  if (phrase.length > haystack.length) return false;
  for (let i = 0; i <= haystack.length - phrase.length; i += 1) {
    let matched = true;
    for (let j = 0; j < phrase.length; j += 1) {
      if (haystack[i + j] !== phrase[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

export interface RankDocumentField {
  text: string;
  weight: number;
}

export interface RankedDocument {
  id: string;
  score: number;
}

/**
 * Field-weighted token-overlap ranking with prefix boost 1.5 and exact phrase boost 2.
 * Zero-score documents are dropped; ties break deterministically by id.
 */
export function rankDocuments<T extends { id: string }>(
  query: string,
  docs: T[],
  fields: (doc: T) => RankDocumentField[],
): RankedDocument[] {
  const queryTokens = canonicalTokens(query);
  if (queryTokens.length === 0) return [];
  const queryJoined = queryTokens.join(' ');
  const querySet = new Set(queryTokens);

  const scored: RankedDocument[] = [];
  for (const doc of docs) {
    let score = 0;
    const docFieldList = fields(doc);
    for (const field of docFieldList) {
      const tokens = canonicalTokens(field.text);
      if (tokens.length === 0) continue;
      const tokenSet = new Set(tokens);
      const tokenJoined = tokens.join(' ');
      let matchedWeight = 0;
      for (const qt of querySet) {
        if (tokenSet.has(qt)) {
          matchedWeight += 1;
          continue;
        }
        for (const dt of tokenSet) {
          if (dt.startsWith(qt) || qt.startsWith(dt)) {
            matchedWeight += 0.6;
            break;
          }
        }
      }
      if (matchedWeight === 0 && queryTokens.length === 1) continue;
      const ratio = matchedWeight / queryTokens.length;
      let fieldScore = ratio * field.weight;
      if (matchedWeight > 0 && (tokenJoined.includes(queryJoined) || docFieldList.some((f) => canonicalTokens(f.text).join(' ') === queryJoined))) {
        fieldScore *= 2;
      } else if (matchedWeight > 0) {
        fieldScore *= 1.5;
      }
      score += fieldScore;
    }
    if (score > 0) scored.push({ id: doc.id, score: Math.round(score * 1000) / 1000 });
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return scored;
}
