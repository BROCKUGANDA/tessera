import { canonicalTokens } from './textSimilarity.ts';

export function boundedScore(value: number, min = 0, max = 100): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** Binary min-heap. `compare(a,b) < 0` means `a` has higher priority than `b`. */
export class MinHeap<T> {
  private data: T[] = [];

  constructor(private readonly compare: (a: T, b: T) => number) {}

  get size(): number {
    return this.data.length;
  }

  peek(): T | undefined {
    return this.data[0];
  }

  toArray(): T[] {
    return [...this.data];
  }

  push(value: T): void {
    this.data.push(value);
    this.siftUp(this.data.length - 1);
  }

  pop(): T | undefined {
    if (this.data.length === 0) return undefined;
    const root = this.data[0];
    const last = this.data.pop();
    if (this.data.length > 0 && last !== undefined) {
      this.data[0] = last;
      this.siftDown(0);
    }
    return root;
  }

  private siftUp(index: number): void {
    let i = index;
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      const current = this.data[i];
      const parentValue = this.data[parent];
      if (current === undefined || parentValue === undefined) return;
      if (this.compare(current, parentValue) >= 0) return;
      this.data[i] = parentValue;
      this.data[parent] = current;
      i = parent;
    }
  }

  private siftDown(index: number): void {
    let i = index;
    const n = this.data.length;
    for (;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let smallest = i;
      if (left < n) {
        const leftValue = this.data[left];
        const smallestValue = this.data[smallest];
        if (leftValue !== undefined && smallestValue !== undefined && this.compare(leftValue, smallestValue) < 0) {
          smallest = left;
        }
      }
      if (right < n) {
        const rightValue = this.data[right];
        const smallestValue = this.data[smallest];
        if (rightValue !== undefined && smallestValue !== undefined && this.compare(rightValue, smallestValue) < 0) {
          smallest = right;
        }
      }
      if (smallest === i) return;
      const current = this.data[i];
      const next = this.data[smallest];
      if (current === undefined || next === undefined) return;
      this.data[i] = next;
      this.data[smallest] = current;
      i = smallest;
    }
  }
}

/**
 * Returns the top `k` items sorted by `compare` ascending (best first).
 * Uses a bounded heap of size k for O(n log k).
 */
export function topK<T>(items: readonly T[], k: number, compare: (a: T, b: T) => number): T[] {
  const limit = Math.max(0, Math.floor(k));
  if (limit === 0 || items.length === 0) return [];
  // Keep a heap where root is the WORST among kept best items so we can evict it.
  // "Worst among best" means reverse of `compare`.
  const heap = new MinHeap<T>((a, b) => compare(b, a));
  for (const item of items) {
    if (heap.size < limit) {
      heap.push(item);
      continue;
    }
    const worstKept = heap.peek();
    if (worstKept === undefined) {
      heap.push(item);
      continue;
    }
    // If item is better than worst kept (compare(item, worstKept) < 0), replace.
    if (compare(item, worstKept) < 0) {
      heap.pop();
      heap.push(item);
    }
  }
  return heap.toArray().sort(compare);
}

export interface Posting {
  docId: string;
  tf: number;
  fieldKeys: string[];
}

interface IndexedDoc {
  tokensByField: Record<string, string[]>;
  length: number;
}

/**
 * In-memory inverted index for ranking/matching.
 * Deterministic TF-IDF scoring with field weights.
 */
export class InvertedIndex {
  private postings = new Map<string, Map<string, Posting>>();
  private docs = new Map<string, IndexedDoc>();
  private docCount = 0;

  get size(): number {
    return this.docCount;
  }

  addDocument(docId: string, fields: Record<string, string>, fieldWeights: Record<string, number> = {}): void {
    if (this.docs.has(docId)) this.removeDocument(docId);
    const tokensByField: Record<string, string[]> = {};
    let length = 0;
    const fieldEntries = Object.entries(fields);
    for (const [fieldName, text] of fieldEntries) {
      if ((fieldWeights[fieldName] ?? 1) <= 0) continue;
      const tokens = canonicalTokens(String(text ?? ''));
      tokensByField[fieldName] = tokens;
      length += tokens.length;
    }
    this.docs.set(docId, { tokensByField, length });
    this.docCount += 1;

    const tfByTokenField = new Map<string, { tf: number; fieldKeys: Set<string> }>();
    for (const [fieldName, tokens] of Object.entries(tokensByField)) {
      for (const token of tokens) {
        const entry = tfByTokenField.get(token) ?? { tf: 0, fieldKeys: new Set<string>() };
        entry.tf += 1;
        entry.fieldKeys.add(fieldName);
        tfByTokenField.set(token, entry);
      }
    }
    for (const [token, info] of tfByTokenField) {
      const bucket = this.postings.get(token) ?? new Map<string, Posting>();
      bucket.set(docId, { docId, tf: info.tf, fieldKeys: [...info.fieldKeys].sort() });
      this.postings.set(token, bucket);
    }
  }

  removeDocument(docId: string): void {
    const existing = this.docs.get(docId);
    if (!existing) return;
    const seen = new Set<string>();
    for (const tokens of Object.values(existing.tokensByField)) {
      for (const token of tokens) seen.add(token);
    }
    for (const token of seen) {
      const bucket = this.postings.get(token);
      if (!bucket) continue;
      bucket.delete(docId);
      if (bucket.size === 0) this.postings.delete(token);
    }
    this.docs.delete(docId);
    this.docCount = Math.max(0, this.docCount - 1);
  }

  query(
    text: string,
    opts: { limit?: number; fieldBoost?: Record<string, number> } = {},
  ): Array<{ id: string; score: number }> {
    const queryTokens = canonicalTokens(text);
    if (queryTokens.length === 0) return [];
    const limit = Math.max(0, Math.floor(opts.limit ?? 20));
    const scores = new Map<string, number>();
    const n = Math.max(1, this.docCount);

    for (const token of queryTokens) {
      const bucket = this.postings.get(token);
      if (!bucket) continue;
      const df = bucket.size;
      const idf = Math.log((n + 1) / (df + 1)) + 1;
      for (const posting of bucket.values()) {
        const doc = this.docs.get(posting.docId);
        if (!doc) continue;
        let weight = 0;
        for (const fieldKey of posting.fieldKeys) {
          weight = Math.max(weight, opts.fieldBoost?.[fieldKey] ?? 1);
        }
        // Field-weighted TF-IDF.
        const tfScore = 1 + Math.log(posting.tf);
        const lengthNorm = 1 / Math.sqrt(1 + doc.length / 20);
        const prev = scores.get(posting.docId) ?? 0;
        scores.set(posting.docId, prev + tfScore * idf * weight * lengthNorm);
      }
    }

    const ranked = [...scores.entries()].map(([id, score]) => ({
      id,
      score: Math.round(score * 1000) / 1000,
    }));
    const sorted = ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    if (limit === 0) return sorted;
    return topK(sorted, limit, (a, b) => b.score - a.score || a.id.localeCompare(b.id));
  }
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
 * Field-weighted ranking using InvertedIndex + topK heap.
 * Builds a per-call index over provided docs (deterministic, no shared mutable state).
 */
export function rankDocumentsTopK<T extends { id: string }>(
  query: string,
  docs: T[],
  fields: (doc: T) => RankDocumentField[],
  k: number,
): RankedDocument[] {
  const queryTokens = canonicalTokens(query);
  if (queryTokens.length === 0) return [];
  const index = new InvertedIndex();
  const fieldBoost: Record<string, number> = {};
  for (const doc of docs) {
    const docFields = fields(doc);
    const record: Record<string, string> = {};
    docFields.forEach((field, i) => {
      const key = `f${i}`;
      record[key] = field.text;
      fieldBoost[key] = Math.max(0, field.weight);
    });
    // Also store a combined field for exact phrase boost.
    record.__all = docFields.map((f) => f.text).join(' ');
    fieldBoost.__all = 0.5;
    index.addDocument(doc.id, record, fieldBoost);
  }
  const results = index.query(query, { limit: Math.max(0, k), fieldBoost });
  if (results.length === 0) return [];

  // Small deterministic boost: exact phrase presence in any field.
  const queryJoined = queryTokens.join(' ');
  const boosted = results.map((r) => {
    const doc = docs.find((d) => d.id === r.id);
    if (!doc) return r;
    const phraseHit = fields(doc).some((field) => canonicalTokens(field.text).join(' ').includes(queryJoined));
    return { id: r.id, score: Math.round((r.score * (phraseHit ? 1.5 : 1)) * 1000) / 1000 };
  });
  boosted.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return boosted.slice(0, Math.max(0, k));
}
