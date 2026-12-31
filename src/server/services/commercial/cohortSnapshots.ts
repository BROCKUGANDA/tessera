import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';

/**
 * Monthly cohort baselines for revenue retention.
 *
 * One snapshot per paying workspace per calendar month (UTC) is captured by
 * the lifecycle worker on its first tick of the month. NRR/GRR are computed
 * only between two consecutive *closed* months (a month is closed once the
 * following month has started): an open month is still moving, and history
 * from before capture was deployed does not exist, so neither is estimated.
 */

export interface CohortSnapshotRow {
  organizationId: string;
  periodStart: Date | string;
  mrrUsdMinor: number;
}

export interface CohortRetentionSummary {
  available: boolean;
  baselinePeriodStart: string | null;
  latestPeriodStart: string | null;
  closedPeriods: string[];
  snapshotCount: number;
  cohortOrganizationCount: number;
  /** Baseline MRR (USD minor) of the cohort: workspaces paying in the baseline month. */
  baselineMrrUsdMinor: number;
  /** Same cohort's MRR in the latest closed month (missing row = churned to zero). */
  currentMrrUsdMinor: number;
  /** Cohort MRR capped at baseline per workspace: expansion excluded (GRR numerator). */
  retainedMrrUsdMinor: number;
  churnedOrganizationCount: number;
  contractedOrganizationCount: number;
  expandedOrganizationCount: number;
  nrrPercent: number | null;
  grrPercent: number | null;
  note: string;
}

function periodKey(periodStart: Date | string): string {
  const date = periodStart instanceof Date ? periodStart : new Date(periodStart);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function monthStartKey(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function previousMonthKey(key: string): string {
  const [yearText, monthText] = key.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  if (month === 1) return `${year - 1}-12`;
  return `${year}-${String(month - 1).padStart(2, '0')}`;
}

export function computeCohortRetention(rows: CohortSnapshotRow[], now: Date = new Date()): CohortRetentionSummary {
  const byPeriod = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const key = periodKey(row.periodStart);
    const orgs = byPeriod.get(key) ?? new Map<string, number>();
    orgs.set(row.organizationId, (orgs.get(row.organizationId) ?? 0) + Math.max(0, Number(row.mrrUsdMinor || 0)));
    byPeriod.set(key, orgs);
  }
  const allPeriods = [...byPeriod.keys()].sort();
  const currentMonth = monthStartKey(now);
  const closedPeriods = allPeriods.filter((key) => key < currentMonth);
  const base: CohortRetentionSummary = {
    available: false,
    baselinePeriodStart: null,
    latestPeriodStart: null,
    closedPeriods,
    snapshotCount: rows.length,
    cohortOrganizationCount: 0,
    baselineMrrUsdMinor: 0,
    currentMrrUsdMinor: 0,
    retainedMrrUsdMinor: 0,
    churnedOrganizationCount: 0,
    contractedOrganizationCount: 0,
    expandedOrganizationCount: 0,
    nrrPercent: null,
    grrPercent: null,
    note: '',
  };
  if (closedPeriods.length === 0) {
    return {
      ...base,
      note: rows.length === 0
        ? 'No cohort snapshots captured yet. The lifecycle worker captures one MRR baseline per workspace per month; retention metrics appear only after two consecutive closed months exist.'
        : 'Cohort snapshots exist but no month is closed yet; retention metrics are computed only from closed periods.',
    };
  }
  const latest = closedPeriods[closedPeriods.length - 1] as string;
  const baselineKey = previousMonthKey(latest);
  const baselineOrgs = byPeriod.get(baselineKey);
  if (!baselineOrgs) {
    return {
      ...base,
      latestPeriodStart: `${latest}-01T00:00:00.000Z`,
      note: `Latest closed cohort month is ${latest}, but the preceding month (${baselineKey}) has no snapshots, so no consecutive closed-period pair exists yet. Retention is not estimated across a gap.`,
    };
  }
  const latestOrgs = byPeriod.get(latest) ?? new Map<string, number>();
  let baselineTotal = 0;
  let currentTotal = 0;
  let retainedTotal = 0;
  let cohortCount = 0;
  let churned = 0;
  let contracted = 0;
  let expanded = 0;
  for (const [orgId, baselineMinor] of baselineOrgs) {
    if (baselineMinor <= 0) continue;
    cohortCount += 1;
    baselineTotal += baselineMinor;
    const currentMinor = latestOrgs.get(orgId) ?? 0;
    currentTotal += currentMinor;
    retainedTotal += Math.min(currentMinor, baselineMinor);
    if (currentMinor === 0) churned += 1;
    else if (currentMinor < baselineMinor) contracted += 1;
    else if (currentMinor > baselineMinor) expanded += 1;
  }
  if (baselineTotal <= 0) {
    return {
      ...base,
      baselinePeriodStart: `${baselineKey}-01T00:00:00.000Z`,
      latestPeriodStart: `${latest}-01T00:00:00.000Z`,
      note: `Closed cohort months ${baselineKey} and ${latest} exist but the baseline month had no paying workspaces, so retention percentages are undefined.`,
    };
  }
  const round1 = (value: number) => Number(value.toFixed(1));
  return {
    available: true,
    baselinePeriodStart: `${baselineKey}-01T00:00:00.000Z`,
    latestPeriodStart: `${latest}-01T00:00:00.000Z`,
    closedPeriods,
    snapshotCount: rows.length,
    cohortOrganizationCount: cohortCount,
    baselineMrrUsdMinor: baselineTotal,
    currentMrrUsdMinor: currentTotal,
    retainedMrrUsdMinor: retainedTotal,
    churnedOrganizationCount: churned,
    contractedOrganizationCount: contracted,
    expandedOrganizationCount: expanded,
    nrrPercent: round1((currentTotal / baselineTotal) * 100),
    grrPercent: round1((retainedTotal / baselineTotal) * 100),
    note: `Net revenue retention compares the ${baselineKey} paying cohort's MRR with ${latest} (closed months, USD-normalized). Expansion is included in NRR and excluded from GRR; churned workspaces count as zero.`,
  };
}

export interface CaptureCohortSnapshotResult {
  periodStart: string;
  captured: number;
  alreadyCaptured: boolean;
}

/**
 * Capture this month's per-workspace MRR baseline. Idempotent per month: the
 * first capture wins and later ticks in the same month never rewrite history.
 * Only workspaces with at least one active (non-demo) subscription are
 * written; a workspace missing from a later month is treated as churned to
 * zero by the retention computation.
 */
export async function captureCohortSnapshot(now: Date = new Date()): Promise<CaptureCohortSnapshotResult> {
  const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const existing = await db
    .select({ id: s.customerCohortSnapshots.id })
    .from(s.customerCohortSnapshots)
    .where(eq(s.customerCohortSnapshots.periodStart, periodStart))
    .limit(1);
  if (existing.length > 0) return { periodStart: periodStart.toISOString(), captured: 0, alreadyCaptured: true };

  const orgs = await db.select({ id: s.organizations.id }).from(s.organizations).where(eq(s.organizations.isDemo, false));
  const realOrgIds = new Set(orgs.map((org) => org.id));
  const activeSubs = await db
    .select({ organizationId: s.subscriptions.organizationId, monthlyPriceUsd: s.subscriptions.monthlyPriceUsd })
    .from(s.subscriptions)
    .where(and(eq(s.subscriptions.status, 'active'), eq(s.subscriptions.isDemo, false)));

  const perOrg = new Map<string, { mrrUsdMinor: number; count: number }>();
  for (const sub of activeSubs) {
    if (!realOrgIds.has(sub.organizationId)) continue;
    const current = perOrg.get(sub.organizationId) ?? { mrrUsdMinor: 0, count: 0 };
    current.mrrUsdMinor += Math.round(Number(sub.monthlyPriceUsd || 0) * 100);
    current.count += 1;
    perOrg.set(sub.organizationId, current);
  }

  let captured = 0;
  if (perOrg.size > 0) {
    const inserted = await db
      .insert(s.customerCohortSnapshots)
      .values([...perOrg.entries()].map(([organizationId, value]) => ({
        id: `cohort_${crypto.randomBytes(8).toString('hex')}`,
        organizationId,
        periodStart,
        mrrUsdMinor: value.mrrUsdMinor,
        activeSubscriptionCount: value.count,
        currency: 'USD',
      })))
      .onConflictDoNothing()
      .returning({ id: s.customerCohortSnapshots.id });
    captured = inserted.length;
  }
  return { periodStart: periodStart.toISOString(), captured, alreadyCaptured: captured === 0 && perOrg.size > 0 };
}
