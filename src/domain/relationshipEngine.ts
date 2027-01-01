import { verificationWeight } from './graphEngine.ts';

export interface RelationshipHealthParams {
  strength: number; // 0..1
  daysSinceLastConfirmed: number;
  recentNotesCount: number;
  status: string;
  evidenceConfidence?: number;
  evidenceCount?: number;
  meetingsCompleted?: number;
  completedIntroductions?: number;
  endorsements?: number;
}

export interface RelationshipHealthResult {
  score: number;
  band: 'warm' | 'steady' | 'cooling' | 'dormant';
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

export function computeRelationshipHealth(params: RelationshipHealthParams): RelationshipHealthResult {
  if (params.status === 'archived') return { score: 20, band: 'dormant' };
  const strength = params.strength > 1 ? params.strength / 100 : clamp01(params.strength);
  const base = strength * 50;
  const recency = Math.max(0, 35 - Math.max(0, params.daysSinceLastConfirmed) * 0.45);
  const notes = Math.min(10, Math.max(0, params.recentNotesCount) * 3.5);
  const evidence = Math.min(
    15,
    clamp01(params.evidenceConfidence ?? 0) * 10 + Math.min(5, Math.max(0, params.evidenceCount ?? 0) * 1),
  );
  const interactions = Math.min(
    10,
    Math.min(4, Math.max(0, params.meetingsCompleted ?? 0)) * 1.5 +
      Math.min(4, Math.max(0, params.completedIntroductions ?? 0)) * 2 +
      Math.min(2, Math.max(0, params.endorsements ?? 0)),
  );
  const score = Math.round(Math.max(5, Math.min(100, base + recency + notes + evidence + interactions)));
  const band = score >= 78 ? 'warm' : score >= 58 ? 'steady' : score >= 38 ? 'cooling' : 'dormant';
  return { score, band };
}

export function decayStrength(strength: number, days: number, halfLifeDays = 90): number {
  if (!Number.isFinite(days) || days <= 0) return clamp01(strength);
  return clamp01(strength * Math.pow(0.5, days / Math.max(1, halfLifeDays)));
}

export interface EvidenceInput {
  verificationStatus: string;
  confidence: number;
  lastConfirmedAt?: Date | string | null;
}

export function aggregateEvidenceConfidence(
  rows: EvidenceInput[],
  now: Date = new Date(),
): { confidence: number; count: number } {
  if (rows.length === 0) return { confidence: 0, count: 0 };
  let total = 0;
  for (const row of rows) {
    const raw = row.lastConfirmedAt ? new Date(row.lastConfirmedAt) : null;
    const days = raw && !Number.isNaN(raw.getTime()) ? Math.max(0, (now.getTime() - raw.getTime()) / 86_400_000) : 180;
    const recency = Math.max(0.5, 1 - days / 180);
    total += clamp01(row.confidence) * verificationWeight(row.verificationStatus) * recency;
  }
  return { confidence: Math.round((total / rows.length) * 10000) / 10000, count: rows.length };
}
