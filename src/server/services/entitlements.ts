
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
import { subscriptionKeepsAccess } from '../../domain/subscriptionAccess.ts';
import { requireEntitlement, resolveEntitlements, resolvedUsageLimit } from './commercial/entitlements.ts';
import { creditFundedOverageAllowed, recordUsage, UsageLimitError } from './commercial/usageLedger.ts';
import { applicableCreditBudgets, getUsableCreditBalance } from './commercial/credits.ts';

export interface Entitlement {
  planKey: PlanKey;
  planName: string;
  seatLimit: number;
  extraSeats: number;
  subscriptionStatus: string;
  addons: string[];
  features?: Record<string, { enabled: boolean; limitValue: number | null; unit: string; source: string }>;
}

export type JsonRes = { status: (code: number) => { json: (body: unknown) => void } };

/** A seat-room write failed after partial writes: roll the locked transaction back. */
export class SeatRoomWriteFailed extends Error {}

/**
 * The invitation accept compare-and-set lost inside the locked seat room; carries
 * the HTTP status/message the accept handler should answer with.
 */
export class SeatRoomClaimError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Loads the org's subscription entitlement. Falls back to the organization's
 * planTier when no subscription row exists yet (defensive; provisioned
 * workspaces always carry a subscription row).
 */
export async function loadEntitlement(organizationId: string): Promise<Entitlement | null> {
  const resolved = await resolveEntitlements(organizationId);
  if (resolved) {
    return {
      planKey: resolved.planKey,
      planName: resolved.planName,
      seatLimit: resolved.seatLimit,
      extraSeats: resolved.extraSeats,
      subscriptionStatus: resolved.subscriptionStatus,
      addons: resolved.addons,
      features: resolved.features,
    };
  }
  const [org] = await bypassScope(() =>
    db
      .select({ planTier: s.organizations.planTier })
      .from(s.organizations)
      .where(eq(s.organizations.id, organizationId)),
  );
  const tier = ((org?.planTier as PlanKey) || 'free') as PlanKey;
  const planDef = BILLING_PLANS[tier] ?? BILLING_PLANS.free;
  return {
    planKey: tier,
    planName: planDef.name,
    seatLimit: planDef.includedSeats,
    extraSeats: 0,
    subscriptionStatus: 'none',
    addons: [],
  };
}

export interface FeatureGate {
  ok: boolean;
  status: number;
  message: string;
}

export async function requireFeature(organizationId: string, feature: PlanFeature): Promise<FeatureGate> {
  return requireEntitlement(organizationId, feature);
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
  return bypassScope(() => seatUsageOn(db, organizationId));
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
    .select({ roleKey: s.workspaceInvitations.roleKey, status: s.workspaceInvitations.status, expiresAt: s.workspaceInvitations.expiresAt })
    .from(s.workspaceInvitations)
    .where(eq(s.workspaceInvitations.organizationId, organizationId));
  const nowMs = Date.now();
  // C-05: an expired pending invitation has not been swept yet but must not keep
  // reserving a seat; otherwise abandoned invites silently block paid seats.
  const pendingSeats = invRows.filter(
    (i) =>
      i.status === 'pending' &&
      roleConsumesSeat(i.roleKey) &&
      new Date(i.expiresAt).getTime() > nowMs,
  ).length;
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
  writeInside?: (tx: typeof db) => Promise<unknown>,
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
      // B3: the subscription precondition is re-validated inside the lock; a
      // disable/payment-failed webhook that commits between the pre-check above
      // and this transaction must fail the room instead of granting seats.
      const [freshSub] = await tx
        .select()
        .from(s.subscriptions)
        .where(eq(s.subscriptions.organizationId, organizationId))
        .limit(1);
      if (!subscriptionKeepsAccess(freshSub ?? null)) return false;
      const usage = await seatUsageOn(tx, organizationId);
      if (usage.available < seatsNeeded) return false;
      if (writeInside) {
        const writeOk = await writeInside(tx);
        if (writeOk === false) throw new SeatRoomWriteFailed();
      }
      return true;
    });
  } catch (err) {
    room = false;
    if (err instanceof SeatRoomWriteFailed) return false;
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
      const limitValue = resolvedUsageLimit(ent, metricKey);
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

/**
 * Rejects with 402 when the org is at/over its plan allowance for the metric.
 * Credit-funded overage meters pass when the wallet has enough usable credits
 * for the next unit; the atomic debit in reserveUsage remains the final guard.
 */
export async function usageGate(res: JsonRes, organizationId: string, metricKey: string, actorUserId?: string | null): Promise<boolean> {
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
    // Credit-funded overage is authorized by the atomic debit in reserveUsage;
    // the gate must not pre-emptively block it. A meter without credit-funded
    // overage keeps the hard limit here.
    const [meter] = await bypassScope(() =>
      db
        .select({ allowOverage: s.usageMeters.allowOverage, creditCost: s.usageMeters.creditCost })
        .from(s.usageMeters)
        .where(eq(s.usageMeters.featureKey, metricKey))
        .limit(1),
    );
    if (!creditFundedOverageAllowed(meter)) {
      res.status(402).json({
        error: `Usage limit reached for ${meta.label.toLowerCase()} (${row.quantity}/${row.limitValue} this period). Upgrade your plan to raise the allowance.`,
        code: 'USAGE_LIMIT_REACHED',
        metricKey,
      });
      return false;
    }
    const requiredCredits = Math.max(1, Math.ceil(meter?.creditCost ?? 0));
    const usableCredits = await bypassScope(() => getUsableCreditBalance(organizationId));
    if (usableCredits < requiredCredits) {
      res.status(402).json({
        error: `Not enough usable credits for ${meta.label.toLowerCase()} overage (${usableCredits} usable, ${requiredCredits} needed for the next unit). Purchase credits or upgrade your plan to continue.`,
        code: 'INSUFFICIENT_CREDITS',
        metricKey,
      });
      return false;
    }
    if (actorUserId) {
      const budgets = await bypassScope(() => applicableCreditBudgets(db, organizationId, actorUserId));
      const blockedBudget = budgets.find((budget) => budget.remaining < requiredCredits);
      if (blockedBudget) {
        res.status(402).json({
          error: `Your credit budget allows ${blockedBudget.remaining} more credits, but ${requiredCredits} are needed for the next ${meta.label.toLowerCase()} overage. Ask an administrator to adjust the budget or purchase additional capacity.`,
          code: 'INSUFFICIENT_CREDITS',
          metricKey,
        });
        return false;
      }
    }
  }
  return true;
}

/** Atomically increments a metered usage counter for the current period. */
export async function incrementUsage(
  organizationId: string,
  metricKey: UsageMetricKey,
  delta: number = 1,
  _periodLabel: string = currentPeriodLabel(),
  actorUserId?: string | null,
  idempotencyKey?: string | null,
): Promise<number> {
  const reservation = await recordUsage({
    organizationId,
    featureKey: metricKey,
    quantity: delta,
    idempotencyKey: idempotencyKey?.trim() || `legacy:${organizationId}:${metricKey}:${crypto.randomUUID()}`,
    billable: true,
    actorUserId,
  });
  return reservation.quantity;
}

/** Atomically consumes quota or sends a 402 before the caller reports success. */
export async function consumeUsage(
  res: JsonRes,
  organizationId: string,
  metricKey: UsageMetricKey,
  delta: number = 1,
  actorUserId?: string | null,
  idempotencyKey?: string | null,
): Promise<boolean> {
  try {
    await incrementUsage(organizationId, metricKey, delta, undefined, actorUserId, idempotencyKey);
    return true;
  } catch (err) {
    if (err instanceof UsageLimitError) {
      res.status(err.status).json({ error: err.message, code: err.code, metricKey: err.metricKey });
      return false;
    }
    throw err;
  }
}

/**
 * Synchronises the active_agents meter with the live count of active agents and
 * refreshes the plan limit. Called when an agent's status changes.
 */
export async function syncActiveAgentsUsage(organizationId: string, periodLabel: string = currentPeriodLabel()): Promise<number> {
  return bypassScope(async () => {
    const ent = await loadEntitlement(organizationId);
    const limitValue = resolvedUsageLimit(ent, 'active_agents');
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
    const planKey = planKeyOverride ?? ent?.planKey ?? 'free';
    const effectiveAddons = addons.length > 0 ? addons : (ent?.addons ?? []);
    const existingRows = await db
      .select()
      .from(s.usageRecords)
      .where(and(eq(s.usageRecords.organizationId, organizationId), eq(s.usageRecords.periodLabel, periodLabel)));
    const byMetric = new Map(existingRows.map((row) => [row.metricKey, row]));
    const activeCount = await activeAgentCount(organizationId);
    for (const metricKey of USAGE_METRIC_KEYS) {
      const limitValue = ent ? resolvedUsageLimit(ent, metricKey) : usageLimitForPlan(planKey, metricKey, effectiveAddons);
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
  const configuredIntentLimit = ent?.features?.['active_standing_intents']?.limitValue;
  const limit = configuredIntentLimit == null ? planActiveStandingIntentLimit(ent ? ent.planKey : null) : configuredIntentLimit;
  if (!Number.isFinite(limit)) return true;
  const current = await countActiveStandingIntents(organizationId, excludeIntentId);
  if (current >= limit) {
    res.status(402).json({ error: intentLimitMessage(ent ? ent.planName : null, limit) });
    return false;
  }
  return true;
}
