
import crypto from 'node:crypto';
import { and, desc, eq, not, sql } from 'drizzle-orm';
import { db, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import {
  planFeatureAvailable,
  planFeatureNotInPlanMessage,
  roleConsumesSeat,
  usageOverLimit,
  planActiveStandingIntentLimit,
  intentLimitMessage,
  usageLimitForPlan,
  usageMetricLabel,
  USAGE_METRIC_KEYS,
  type PlanFeature,
  type UsageMetricKey,
} from '../../domain/entitlements.ts';
import { BILLING_PLANS, type PlanKey } from '../../domain/billingAndTools.ts';
import { subscriptionKeepsAccess, trialActive } from '../../domain/subscriptionAccess.ts';

export interface Entitlement {
  planKey: PlanKey;
  planName: string;
  seatLimit: number;
  extraSeats: number;
  subscriptionStatus: string;
  addons: string[];
}

export type JsonRes = { status: (code: number) => { json: (body: unknown) => void } };

/**
 * Loads the org's subscription entitlement. Falls back to the organization's
 * planTier when no subscription row exists yet (defensive; provisioned
 * workspaces always carry a subscription row).
 */
export async function loadEntitlement(organizationId: string): Promise<Entitlement | null> {
  return bypassScope(async () => {
  const [sub] = await db
    .select()
    .from(s.subscriptions)
    .where(eq(s.subscriptions.organizationId, organizationId));
  if (sub) {
    // Active trial: Professional-plan-equivalent entitlements only, through the
    // virtual professional plan (1 included seat, professional seat/usage/
    // retention caps, no enterprise features). trialActive() itself checks the
    // clamped two-day trial window; an expired trial keeps its real planKey so
    // entitlement gates stay strict until the tenant upgrades.
    if (sub.status === 'trial' && trialActive(sub)) {
      const trialPlan = BILLING_PLANS.professional;
      return {
        planKey: 'professional',
        planName: 'Trial - Professional',
        seatLimit: trialPlan.includedSeats,
        extraSeats: 0,
        subscriptionStatus: sub.status,
        addons: Array.isArray(sub.addons) ? (sub.addons as string[]) : [],
      };
    }
    return {
      planKey: (sub.planKey as PlanKey) || 'professional',
      planName: sub.planName || sub.planKey || 'Professional',
      seatLimit: typeof sub.seatLimit === 'number' ? sub.seatLimit : 0,
      extraSeats: typeof sub.extraSeats === 'number' ? sub.extraSeats : 0,
      subscriptionStatus: sub.status,
      addons: Array.isArray(sub.addons) ? (sub.addons as string[]) : [],
    };
  }
  const [org] = await db
    .select({ planTier: s.organizations.planTier })
    .from(s.organizations)
    .where(eq(s.organizations.id, organizationId));
  const tier = ((org?.planTier as PlanKey) || 'professional') as PlanKey;
  const planDef = BILLING_PLANS[tier] ?? BILLING_PLANS.professional;
  return {
    planKey: tier,
    planName: tier.charAt(0).toUpperCase() + tier.slice(1),
    seatLimit: planDef.includedSeats,
    extraSeats: 0,
    subscriptionStatus: 'none',
    addons: [],
  };
  });
}

export interface FeatureGate {
  ok: boolean;
  status: number;
  message: string;
}

export async function requireFeature(organizationId: string, feature: PlanFeature): Promise<FeatureGate> {
  const ent = await loadEntitlement(organizationId);
  if (!ent) return { ok: false, status: 403, message: planFeatureNotInPlanMessage(null, feature) };
  const [subRow] = await bypassScope(() =>
    db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, organizationId)).limit(1),
  );
  if (!subscriptionKeepsAccess(subRow ?? null)) {
    return {
      ok: false,
      status: 402,
      message: 'Your subscription is not active right now; this feature requires an active subscription. Renew or upgrade to continue.',
    };
  }
  if (!planFeatureAvailable(ent.planKey, feature)) {
    return { ok: false, status: 403, message: planFeatureNotInPlanMessage(ent.planName, feature) };
  }
  return { ok: true, status: 200, message: '' };
}

/** Writes the 403 entitlement rejection and returns false when the feature is missing. */
export async function featureGate(res: JsonRes, organizationId: string, feature: PlanFeature): Promise<boolean> {
  const gate = await requireFeature(organizationId, feature);
  if (!gate.ok) {
    res.status(gate.status).json({ error: gate.message });
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Seats
// ---------------------------------------------------------------------------
export interface SeatUsage {
  capacity: number;
  activeSeats: number;
  pendingSeats: number;
  available: number;
}

export async function seatUsage(organizationId: string): Promise<SeatUsage> {
  return bypassScope(async () => {
  const ent = await loadEntitlement(organizationId);
  const capacity = Math.max(0, ent ? ent.seatLimit : 0);

  const memberRows = await db
    .select({ roleKey: s.organizationMembers.roleKey, status: s.organizationMembers.status })
    .from(s.organizationMembers)
    .where(eq(s.organizationMembers.organizationId, organizationId));
  const activeSeats = memberRows.filter((m) => m.status === 'active' && roleConsumesSeat(m.roleKey)).length;

  const invRows = await db
    .select({ roleKey: s.workspaceInvitations.roleKey, status: s.workspaceInvitations.status })
    .from(s.workspaceInvitations)
    .where(eq(s.workspaceInvitations.organizationId, organizationId));
  const pendingSeats = invRows.filter((i) => i.status === 'pending' && roleConsumesSeat(i.roleKey)).length;

  return {
    capacity,
    activeSeats,
    pendingSeats,
    available: Math.max(0, capacity - activeSeats - pendingSeats),
  };
  });
}

async function seatUsageOn(q: typeof db, organizationId: string): Promise<SeatUsage> {
  const ent = await loadEntitlement(organizationId);
  const capacity = Math.max(0, ent ? ent.seatLimit : 0);
  const memberRows = await q
    .select({ roleKey: s.organizationMembers.roleKey, status: s.organizationMembers.status })
    .from(s.organizationMembers)
    .where(eq(s.organizationMembers.organizationId, organizationId));
  const activeSeats = memberRows.filter((m) => m.status === 'active' && roleConsumesSeat(m.roleKey)).length;
  const invRows = await q
    .select({ roleKey: s.workspaceInvitations.roleKey, status: s.workspaceInvitations.status })
    .from(s.workspaceInvitations)
    .where(eq(s.workspaceInvitations.organizationId, organizationId));
  const pendingSeats = invRows.filter((i) => i.status === 'pending' && roleConsumesSeat(i.roleKey)).length;
  return { capacity, activeSeats, pendingSeats, available: Math.max(0, capacity - activeSeats - pendingSeats) };
}

/**
 * Rejects with 402 when fewer than `seatsNeeded` seats are free. Pending
 * invitations reserve their seat until accepted, revoked, or expired.
 *
 * The check runs inside a transaction that takes pg_advisory_xact_lock on the
 * organization, so concurrent invites/accepts serialize: the seat-consuming
 * write passed as `writeInside` commits inside the same locked transaction and
 * is visible to the next waiter before its check.
 */
export async function seatRoom(
  res: JsonRes,
  organizationId: string,
  seatsNeeded = 1,
  writeInside?: (tx: typeof db) => Promise<void>,
): Promise<boolean> {
  const ent = await loadEntitlement(organizationId);
  const [subRow] = await bypassScope(() =>
    db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, organizationId)).limit(1),
  );
  if (!subscriptionKeepsAccess(subRow ?? null)) {
    res.status(402).json({
      error: 'Your subscription is not active right now; seat changes require an active subscription. Renew or upgrade to continue.',
    });
    return false;
  }
  // Check-and-reserve inside one advisory-locked transaction: concurrent
  // invites/accepts serialize on the organization's lock, re-read seat usage
  // inside the lock, and commit the seat-consuming write in the same transaction
  // so the next waiter observes it before its own check.
  let room = false;
  try {
    room = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${organizationId}))`);
      const usage = await seatUsageOn(tx, organizationId);
      if (usage.available < seatsNeeded) return false;
      if (writeInside) await writeInside(tx);
      return true;
    });
  } catch (err) {
    room = false;
    throw err;
  }
  if (!room) {
    const usage = await seatUsage(organizationId);
    res.status(402).json({
      error:
        usage.capacity > 0
          ? `Seat limit reached (${usage.activeSeats + usage.pendingSeats}/${usage.capacity} seats committed). Purchase extra seats or upgrade your plan to add members.`
          : 'No active subscription seat allowance configured for this organization.',
    });
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Usage bars / metered quotas (usage_records rows written per period)
// ---------------------------------------------------------------------------
export interface UsageRow {
  id: string;
  metricKey: string;
  label: string;
  unit: string;
  description: string;
  quantity: number;
  limitValue: number;
  periodLabel: string;
  overLimit: boolean;
}

export function currentPeriodLabel(date: Date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function activeAgentCount(organizationId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)` })
    .from(s.agents)
    .where(and(eq(s.agents.organizationId, organizationId), eq(s.agents.status, 'active')));
  return Number(row?.count ?? 0);
}

/**
 * Returns every plan usage metric for the current billing period, aligned to the
 * organization's current plan. Rows are synthesized at zero when the workspace
 * has not used a metric yet, so meters always reflect the chosen plan's limits.
 */
export async function listUsage(organizationId: string, periodLabel: string = currentPeriodLabel()): Promise<UsageRow[]> {
  const ent = await loadEntitlement(organizationId);
  const planKey = ent?.planKey ?? 'professional';
  return bypassScope(async () => {
    const rows = await db
      .select()
      .from(s.usageRecords)
      .where(and(eq(s.usageRecords.organizationId, organizationId), eq(s.usageRecords.periodLabel, periodLabel)))
      .orderBy(desc(s.usageRecords.recordedAt));
    const byMetric = new Map<string, typeof s.usageRecords.$inferSelect>();
    for (const row of rows) if (!byMetric.has(row.metricKey)) byMetric.set(row.metricKey, row);
    return USAGE_METRIC_KEYS.map((metricKey) => {
      const row = byMetric.get(metricKey);
      const limitValue = usageLimitForPlan(planKey, metricKey, ent?.addons ?? []);
      const quantity = typeof row?.quantity === 'number' ? row.quantity : 0;
      const meta = usageMetricLabel(metricKey);
      return {
        id: row?.id ?? `usage_${metricKey}_${periodLabel}`,
        metricKey,
        label: meta.label,
        unit: meta.unit,
        description: meta.description,
        quantity,
        limitValue,
        periodLabel,
        overLimit: usageOverLimit(quantity, limitValue),
      };
    });
  });
}

export async function currentUsage(organizationId: string, metricKey: string): Promise<UsageRow | null> {
  const rows = await listUsage(organizationId);
  return rows.find((row) => row.metricKey === metricKey) ?? null;
}

/** Rejects with 402 when the org is at/over its plan allowance for the metric. */
export async function usageGate(res: JsonRes, organizationId: string, metricKey: string): Promise<boolean> {
  const ent = await loadEntitlement(organizationId);
  const [subRow] = await bypassScope(() =>
    db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, organizationId)).limit(1),
  );
  if (!subscriptionKeepsAccess(subRow ?? null)) {
    res.status(402).json({
      error: 'Your subscription is not active right now; paid usage meters require an active subscription. Renew or upgrade to continue.',
      code: 'SUBSCRIPTION_INACTIVE',
      metricKey,
    });
    return false;
  }
  const row = await currentUsage(organizationId, metricKey);
  if (!row) return true;
  if (!Number.isFinite(row.limitValue)) return true;
  const meta = usageMetricLabel(metricKey);
  if (row.limitValue <= 0) {
    res.status(402).json({
      error: `${meta.label} are not included in your current plan. Upgrade your plan to unlock ${meta.label.toLowerCase()}.`,
      code: 'PLAN_USAGE_NOT_INCLUDED',
      metricKey,
    });
    return false;
  }
  if (usageOverLimit(row.quantity, row.limitValue)) {
    res.status(402).json({
      error: `Usage limit reached for ${meta.label.toLowerCase()} (${row.quantity}/${row.limitValue} this period). Upgrade your plan to raise the allowance.`,
      code: 'USAGE_LIMIT_REACHED',
      metricKey,
    });
    return false;
  }
  return true;
}

/** Atomically increments a metered usage counter for the current period. */
export async function incrementUsage(
  organizationId: string,
  metricKey: UsageMetricKey,
  delta: number = 1,
  periodLabel: string = currentPeriodLabel(),
): Promise<number> {
  return bypassScope(async () => {
    const ent = await loadEntitlement(organizationId);
    const limitValue = usageLimitForPlan(ent?.planKey ?? 'professional', metricKey, ent?.addons ?? []);
    if (!Number.isFinite(limitValue)) return 0;
    const [existing] = await db
      .select()
      .from(s.usageRecords)
      .where(
        and(
          eq(s.usageRecords.organizationId, organizationId),
          eq(s.usageRecords.metricKey, metricKey),
          eq(s.usageRecords.periodLabel, periodLabel),
        ),
      )
      .limit(1);
    if (existing) {
      const [updated] = await db
        .update(s.usageRecords)
        .set({ quantity: existing.quantity + delta, limitValue, recordedAt: new Date() })
        .where(eq(s.usageRecords.id, existing.id))
        .returning();
      return updated?.quantity ?? existing.quantity + delta;
    }
    const quantity = Math.max(0, delta);
    await db.insert(s.usageRecords).values({
      id: `use_${crypto.randomBytes(6).toString('hex')}`,
      organizationId,
      metricKey,
      quantity,
      limitValue,
      periodLabel,
      isDemo: false,
    });
    return quantity;
  });
}

/**
 * Synchronises the active_agents meter with the live count of active agents and
 * refreshes the plan limit. Called when an agent's status changes.
 */
export async function syncActiveAgentsUsage(organizationId: string, periodLabel: string = currentPeriodLabel()): Promise<number> {
  return bypassScope(async () => {
    const ent = await loadEntitlement(organizationId);
    const limitValue = usageLimitForPlan(ent?.planKey ?? 'professional', 'active_agents');
    const quantity = await activeAgentCount(organizationId);
    const [existing] = await db
      .select()
      .from(s.usageRecords)
      .where(
        and(
          eq(s.usageRecords.organizationId, organizationId),
          eq(s.usageRecords.metricKey, 'active_agents'),
          eq(s.usageRecords.periodLabel, periodLabel),
        ),
      )
      .limit(1);
    if (existing) {
      await db
        .update(s.usageRecords)
        .set({ quantity, limitValue, recordedAt: new Date() })
        .where(eq(s.usageRecords.id, existing.id));
    } else {
      await db.insert(s.usageRecords).values({
        id: `use_${crypto.randomBytes(6).toString('hex')}`,
        organizationId,
        metricKey: 'active_agents',
        quantity,
        limitValue,
        periodLabel,
        isDemo: false,
      });
    }
    return quantity;
  });
}

/**
 * Re-aligns every usage meter to a plan after checkout, plan change or billing
 * activation. Creates missing current-period rows and overwrites stale limits.
 */
export async function syncUsageLimits(
  organizationId: string,
  planKeyOverride?: PlanKey,
  periodLabel: string = currentPeriodLabel(),
  addons: readonly string[] = [],
): Promise<UsageRow[]> {
  await bypassScope(async () => {
    const ent = planKeyOverride ? null : await loadEntitlement(organizationId);
    const planKey = planKeyOverride ?? ent?.planKey ?? 'professional';
    const effectiveAddons = addons.length > 0 ? addons : (ent?.addons ?? []);
    const existingRows = await db
      .select()
      .from(s.usageRecords)
      .where(and(eq(s.usageRecords.organizationId, organizationId), eq(s.usageRecords.periodLabel, periodLabel)));
    const byMetric = new Map(existingRows.map((row) => [row.metricKey, row]));
    const activeCount = await activeAgentCount(organizationId);
    for (const metricKey of USAGE_METRIC_KEYS) {
      const limitValue = usageLimitForPlan(planKey, metricKey, effectiveAddons);
      const existing = byMetric.get(metricKey);
      const quantity = metricKey === 'active_agents' ? activeCount : existing?.quantity ?? 0;
      if (existing) {
        await db
          .update(s.usageRecords)
          .set({ limitValue, ...(metricKey === 'active_agents' ? { quantity } : {}), recordedAt: new Date() })
          .where(eq(s.usageRecords.id, existing.id));
      } else {
        await db.insert(s.usageRecords).values({
          id: `use_${crypto.randomBytes(6).toString('hex')}`,
          organizationId,
          metricKey,
          quantity,
          limitValue,
          periodLabel,
          isDemo: false,
        });
      }
    }
  });
  return listUsage(organizationId, periodLabel);
}

/** Maintains subscriptions.seatsUsed as the count of active seat-consuming members. */
export async function syncSeatsUsed(organizationId: string): Promise<number> {
  return bypassScope(async () => {
    const memberRows = await db
      .select({ roleKey: s.organizationMembers.roleKey, status: s.organizationMembers.status })
      .from(s.organizationMembers)
      .where(eq(s.organizationMembers.organizationId, organizationId));
    const activeSeats = memberRows.filter((m) => m.status === 'active' && roleConsumesSeat(m.roleKey)).length;
    await db.update(s.subscriptions).set({ seatsUsed: activeSeats, updatedAt: new Date() }).where(eq(s.subscriptions.organizationId, organizationId));
    return activeSeats;
  });
}

export async function countActiveStandingIntents(organizationId: string, excludeIntentId?: string): Promise<number> {
  return bypassScope(async () => {
  const conditions = [
    eq(s.intents.organizationId, organizationId),
    eq(s.intents.status, 'active'),
    eq(s.intents.cadence, 'standing'),
  ];
  if (excludeIntentId) conditions.push(not(eq(s.intents.id, excludeIntentId)));
  const [row] = await db
    .select({ count: sql<number>`count(*)` })
    .from(s.intents)
    .where(and(...conditions));
  return Number(row?.count ?? 0);
  });
}

// ---------------------------------------------------------------------------
// Active standing intentions
// ---------------------------------------------------------------------------
export async function requireIntentRoom(
  res: JsonRes,
  organizationId: string,
  excludeIntentId?: string,
): Promise<boolean> {
  const ent = await loadEntitlement(organizationId);
  const limit = planActiveStandingIntentLimit(ent ? ent.planKey : null);
  if (!Number.isFinite(limit)) return true;
  const current = await countActiveStandingIntents(organizationId, excludeIntentId);
  if (current >= limit) {
    res.status(402).json({ error: intentLimitMessage(ent ? ent.planName : null, limit) });
    return false;
  }
  return true;
}
