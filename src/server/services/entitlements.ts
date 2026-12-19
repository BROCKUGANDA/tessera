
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
  type PlanFeature,
} from '../../domain/entitlements.ts';
import type { PlanKey } from '../../domain/billingAndTools.ts';

export interface Entitlement {
  planKey: PlanKey;
  planName: string;
  seatLimit: number;
  extraSeats: number;
  subscriptionStatus: string;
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
    return {
      planKey: (sub.planKey as PlanKey) || 'professional',
      planName: sub.planName || sub.planKey || 'Professional',
      seatLimit: typeof sub.seatLimit === 'number' ? sub.seatLimit : 0,
      extraSeats: typeof sub.extraSeats === 'number' ? sub.extraSeats : 0,
      subscriptionStatus: sub.status,
    };
  }
  const [org] = await db
    .select({ planTier: s.organizations.planTier })
    .from(s.organizations)
    .where(eq(s.organizations.id, organizationId));
  const tier = ((org?.planTier as PlanKey) || 'professional') as PlanKey;
  return {
    planKey: tier,
    planName: tier.charAt(0).toUpperCase() + tier.slice(1),
    seatLimit: 0,
    extraSeats: 0,
    subscriptionStatus: 'none',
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
  if (
    ent.subscriptionStatus !== 'none' &&
    ent.subscriptionStatus !== 'active' &&
    ent.subscriptionStatus !== 'trial'
  ) {
    return {
      ok: false,
      status: 402,
      message: `Subscription is ${ent.subscriptionStatus}; this feature requires an active subscription. Renew or upgrade to continue.`,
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

/**
 * Rejects with 402 when fewer than `seatsNeeded` seats are free. Pending
 * invitations reserve their seat until accepted, revoked, or expired.
 */
export async function seatRoom(res: JsonRes, organizationId: string, seatsNeeded = 1): Promise<boolean> {
  const ent = await loadEntitlement(organizationId);
  if (ent && ent.subscriptionStatus !== 'none' && ent.subscriptionStatus !== 'active' && ent.subscriptionStatus !== 'trial') {
    res.status(402).json({
      error: `Subscription is ${ent.subscriptionStatus}; seat changes require an active subscription. Renew or upgrade to continue.`,
    });
    return false;
  }
  const usage = await seatUsage(organizationId);
  if (usage.available < seatsNeeded) {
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
  quantity: number;
  limitValue: number;
  periodLabel: string;
}

export async function currentUsage(organizationId: string, metricKey: string): Promise<UsageRow | null> {
  return bypassScope(async () => {
  const [row] = await db
    .select()
    .from(s.usageRecords)
    .where(and(eq(s.usageRecords.organizationId, organizationId), eq(s.usageRecords.metricKey, metricKey)))
    .orderBy(desc(s.usageRecords.recordedAt))
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    metricKey: row.metricKey,
    quantity: typeof row.quantity === 'number' ? row.quantity : 0,
    limitValue: typeof row.limitValue === 'number' ? row.limitValue : 0,
    periodLabel: row.periodLabel || '',
  };
  });
}

/** Rejects with 402 when the org is already at/over its metered cap for the metric. */
export async function usageGate(res: JsonRes, organizationId: string, metricKey: string): Promise<boolean> {
  const row = await currentUsage(organizationId, metricKey);
  if (row && usageOverLimit(row.quantity, row.limitValue)) {
    res.status(402).json({
      error: `Usage limit reached for ${metricKey.replace(/_/g, ' ')} (${row.quantity}/${row.limitValue} this period). Upgrade your plan to raise the cap.`,
    });
    return false;
  }
  return true;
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
