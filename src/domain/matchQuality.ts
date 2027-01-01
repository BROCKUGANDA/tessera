export interface FeedbackCounts {
  relevant: number;
  notRelevant: number;
  falsePositive: number;
  duplicate: number;
  exclude: number;
}

export function positiveFeedbackCount(f: FeedbackCounts): number {
  return Math.max(0, f.relevant);
}

export function negativeFeedbackCount(f: FeedbackCounts): number {
  return Math.max(0, f.notRelevant) + Math.max(0, f.falsePositive) + Math.max(0, f.exclude);
}

export function precisionProxy(positive: number, negative: number): number {
  const p = Math.max(0, positive);
  const n = Math.max(0, negative);
  const denom = p + n;
  return denom === 0 ? 0 : p / denom;
}

export function rate(numerator: number, denominator: number): number {
  const d = Number(denominator);
  if (!Number.isFinite(d) || d <= 0) return 0;
  const n = Number(numerator);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n / d;
}

/** Wilson score lower bound for a binomial proportion. */
export function wilsonLowerBound(positive: number, total: number, z = 1.96): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const n = total;
  const phat = Math.max(0, Math.min(1, positive / n));
  const zz = z * z;
  const denominator = 1 + zz / n;
  const center = phat + zz / (2 * n);
  const margin = z * Math.sqrt((phat * (1 - phat) + zz / (4 * n)) / n);
  return Math.max(0, (center - margin) / denominator);
}
