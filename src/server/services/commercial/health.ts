import { and, eq, gte } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';

export interface HealthScoreResult {
  organizationId: string;
  score: number;
  band: 'healthy' | 'watch' | 'at_risk';
  factors: Record<string, unknown>;
}

export async function computeCustomerHealthScores(now: Date = new Date()): Promise<HealthScoreResult[]> {
  const orgs = await db.select({ id: s.organizations.id }).from(s.organizations);
  const results: HealthScoreResult[] = [];
  for (const org of orgs) {
    const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, org.id)).limit(1);
    const members = await db
      .select({ status: s.organizationMembers.status })
      .from(s.organizationMembers)
      .where(eq(s.organizationMembers.organizationId, org.id));
    const usage = await db
      .select({ quantity: s.usageEvents.quantity })
      .from(s.usageEvents)
      .where(and(eq(s.usageEvents.organizationId, org.id), gte(s.usageEvents.occurredAt, new Date(now.getTime() - 30 * 86_400_000))));
    const openCases = await db
      .select({ id: s.supportCases.id })
      .from(s.supportCases)
      .where(and(eq(s.supportCases.organizationId, org.id), eq(s.supportCases.status, 'open')));

    let score = 50;
    const factors: Record<string, unknown> = {};
    if (sub) {
      factors.subscriptionStatus = sub.status;
      if (sub.status === 'active') score += 25;
      else if (sub.status === 'trialing') score += 10;
      else if (sub.status === 'past_due') score -= 20;
      else if (sub.status === 'unpaid') score -= 30;
      else if (sub.status === 'cancelled' || sub.status === 'expired') score -= 40;
      const activeMembers = members.filter((m) => m.status === 'active').length;
      const utilization = sub.seatLimit > 0 ? activeMembers / sub.seatLimit : 0;
      factors.seatUtilization = Number(utilization.toFixed(3));
      if (utilization >= 0.75) score += 5;
      if (sub.renewsAt) {
        const daysToRenewal = Math.round((sub.renewsAt.getTime() - now.getTime()) / 86_400_000);
        factors.daysToRenewal = daysToRenewal;
        if (daysToRenewal >= 0 && daysToRenewal <= 14) score += 5;
      }
    } else {
      score -= 20;
      factors.subscriptionStatus = 'none';
    }
    const usageCount = usage.reduce((sum, row) => sum + Number(row.quantity), 0);
    factors.usageEventsLast30d = usageCount;
    if (usageCount > 0) score += 10;
    factors.openSupportCases = openCases.length;
    if (openCases.length > 0) score -= 5;
    score = Math.max(0, Math.min(100, score));
    const band: HealthScoreResult['band'] = score >= 75 ? 'healthy' : score >= 50 ? 'watch' : 'at_risk';
    await db
      .insert(s.customerHealthScores)
      .values({ organizationId: org.id, score, band, factors, computedAt: now })
      .onConflictDoUpdate({
        target: s.customerHealthScores.organizationId,
        set: { score, band, factors, computedAt: now },
      });
    results.push({ organizationId: org.id, score, band, factors });
  }
  return results;
}
