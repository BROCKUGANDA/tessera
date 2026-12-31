import { and, eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { assertTransition, type SubscriptionStatus } from '../../../domain/commercial/subscriptionState.ts';
import { appendAuditEvent } from '../audit.ts';
import { activateSubscriptionFromTransaction, type SubscriptionActivationResult } from '../paystack.ts';
import { getActivePlanVersion } from './catalog.ts';
import { syncUsageLimits } from '../entitlements.ts';
import { recordSubscriptionMovement } from './subscriptionMovements.ts';

type DbLike = typeof db;

export interface TransitionInput {
  subscriptionId: string;
  to: SubscriptionStatus;
  reason: string;
  actorUserId?: string | null;
  actorLabel?: string;
  correlationId?: string;
  dbInstance?: DbLike;
}

export async function transitionSubscription(input: TransitionInput): Promise<typeof s.subscriptions.$inferSelect> {
  const d = input.dbInstance ?? db;
  const outcome = await d.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(s.subscriptions)
      .where(eq(s.subscriptions.id, input.subscriptionId))
      .limit(1)
      .for('update');
    if (!current) throw new Error('Subscription not found.');
    assertTransition(current.status, input.to);
    const now = new Date();
    const patch: Partial<typeof s.subscriptions.$inferInsert> = {
      status: input.to,
      updatedAt: now,
    };
    if (input.to === 'cancelled') {
      patch.cancelledAt = now;
      patch.cancelAtPeriodEnd = true;
    }
    if (input.to === 'paused') patch.pausedAt = now;
    if (input.to === 'active') {
      patch.cancelledAt = null;
      patch.pausedAt = null;
      patch.cancelAtPeriodEnd = false;
      patch.cancelledReason = null;
    }
    const [updated] = await tx
      .update(s.subscriptions)
      .set(patch)
      .where(eq(s.subscriptions.id, current.id))
      .returning();
    // Recovery resolves pending dunning immediately: reminders scheduled
    // while past_due must not fire for a subscription that is active again.
    // (Inline update to avoid a dunning→provider→paystack import cycle.)
    if (input.to === 'active' && current.status === 'past_due') {
      await tx.update(s.dunningAttempts)
        .set({ status: 'resolved', executedAt: now, error: null })
        .where(and(eq(s.dunningAttempts.subscriptionId, current.id), eq(s.dunningAttempts.status, 'scheduled')));
    }
    await recordSubscriptionMovement(tx, {
      previous: current,
      next: updated,
      sourceReference: `transition:${input.to}:${input.reason}`,
      occurredAt: now,
    });
    return { current, updated };
  });
  await appendAuditEvent(
    {
      organizationId: outcome.current.organizationId,
      actorUserId: input.actorUserId ?? null,
      actorLabel: input.actorLabel ?? 'Subscription engine',
      action: 'billing.subscription_transition',
      resourceType: 'subscription',
      resourceId: outcome.current.id,
      summary: `${outcome.current.status} -> ${input.to}: ${input.reason}`,
      correlationId: input.correlationId,
      isDemo: outcome.current.isDemo,
    },
    d,
  );
  return outcome.updated;
}

export async function scheduleCancellation(orgId: string, reason: string, actorLabel = 'Workspace admin'): Promise<typeof s.subscriptions.$inferSelect> {
  const outcome = await db.transaction(async (tx) => {
    const [sub] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, orgId)).limit(1).for('update');
    if (!sub) throw new Error('Subscription not found.');
    const [updated] = await tx
      .update(s.subscriptions)
      .set({ cancelAtPeriodEnd: true, cancelAt: sub.renewsAt, cancelledReason: reason, updatedAt: new Date() })
      .where(eq(s.subscriptions.id, sub.id))
      .returning();
    return { sub, updated };
  });
  await appendAuditEvent({
    organizationId: orgId,
    actorLabel,
    action: 'billing.subscription_cancel_scheduled',
    resourceType: 'subscription',
    resourceId: outcome.sub.id,
    summary: `Scheduled cancellation at period end. Reason: ${reason}`,
    isDemo: outcome.sub.isDemo,
  });
  return outcome.updated;
}

export async function resumeSubscription(orgId: string, actorLabel = 'Workspace admin'): Promise<typeof s.subscriptions.$inferSelect> {
  const outcome = await db.transaction(async (tx) => {
    const [sub] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, orgId)).limit(1).for('update');
    if (!sub) throw new Error('Subscription not found.');
    const now = new Date();
    const lapsed = !sub.renewsAt || sub.renewsAt.getTime() <= now.getTime();
    const [updated] = await tx
      .update(s.subscriptions)
      .set({
        cancelAtPeriodEnd: false,
        cancelAt: null,
        cancelledReason: null,
        cancelledAt: null,
        pausedAt: null,
        updatedAt: now,
        ...(sub.status === 'cancelled' || sub.status === 'paused' || sub.status === 'unpaid'
          ? { status: 'active' }
          : {}),
      })
      .where(eq(s.subscriptions.id, sub.id))
      .returning();
    return { sub, updated, lapsed };
  });
  await appendAuditEvent({
    organizationId: orgId,
    actorLabel,
    action: 'billing.subscription_resumed',
    resourceType: 'subscription',
    resourceId: outcome.sub.id,
    summary: outcome.lapsed ? 'Subscription resumed; renewal period was recalculated.' : 'Subscription resumed.',
    isDemo: outcome.sub.isDemo,
  });
  return outcome.updated;
}

export async function pauseSubscription(orgId: string, reason: string, actorLabel = 'Workspace admin'): Promise<typeof s.subscriptions.$inferSelect> {
  const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, orgId)).limit(1);
  if (!sub) throw new Error('Subscription not found.');
  return transitionSubscription({
    subscriptionId: sub.id,
    to: 'paused',
    reason,
    actorLabel,
  });
}

export async function scheduleDowngrade(orgId: string, targetPlanKey: string, effectiveAt: Date): Promise<typeof s.subscriptions.$inferSelect> {
  const [sub] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, orgId)).limit(1);
  if (!sub) throw new Error('Subscription not found.');
  const metadata = { ...(sub.metadata ?? {}), pendingDowngrade: { planKey: targetPlanKey, effectiveAt: effectiveAt.toISOString() } };
  const [updated] = await db.update(s.subscriptions).set({ metadata, updatedAt: new Date() }).where(eq(s.subscriptions.id, sub.id)).returning();
  return updated;
}

export async function applyScheduledChanges(now: Date, d: DbLike = db): Promise<number> {
  const rows = await d.select().from(s.subscriptions).where(eq(s.subscriptions.status, 'active'));
  let applied = 0;
  for (const sub of rows) {
    const rawMetadata: Record<string, unknown> = sub.metadata && typeof sub.metadata === 'object' ? { ...sub.metadata } : {};
    const pendingRaw = rawMetadata['pendingDowngrade'];
    if (!pendingRaw || typeof pendingRaw !== 'object') continue;
    const pendingPlan = 'planKey' in pendingRaw && typeof pendingRaw.planKey === 'string' ? pendingRaw.planKey : null;
    const pendingAt = 'effectiveAt' in pendingRaw && typeof pendingRaw.effectiveAt === 'string' ? pendingRaw.effectiveAt : null;
    if (!pendingPlan || !pendingAt || new Date(pendingAt).getTime() > now.getTime()) continue;
    const version = await getActivePlanVersion(pendingPlan);
    if (!version) continue;
    const metadata: Record<string, unknown> = { ...rawMetadata };
    delete metadata.pendingDowngrade;
    const [updatedSub] = await d
      .update(s.subscriptions)
      .set({
        planKey: version.planKey,
        planName: version.planName,
        planVersionId: version.id,
        billingCycle: sub.billingCycle,
        seatLimit: Math.min(sub.seatLimit, version.includedSeats + sub.extraSeats),
        monthlyPriceUsd: version.monthlyPriceUsd ?? 0,
        ...(version.planKey === 'free' ? { renewsAt: null, cancelAtPeriodEnd: false, cancelledReason: null } : {}),
        metadata,
        updatedAt: now,
      })
      .where(eq(s.subscriptions.id, sub.id))
      .returning();
    if (!updatedSub) continue;
    await recordSubscriptionMovement(d, {
      previous: sub,
      next: updatedSub,
      sourceReference: `scheduled-downgrade:${version.planKey}`,
      occurredAt: now,
    });
    const retentionDays = version.features['retention_days']?.limitValue;
    await d
      .update(s.organizations)
      .set({
        planTier: version.planKey,
        ...(typeof retentionDays === 'number' && retentionDays > 0 ? { retentionDays } : {}),
        updatedAt: now,
      })
      .where(eq(s.organizations.id, sub.organizationId));
    if (version.planKey === 'free') {
      await d
        .update(s.agents)
        .set({ status: 'paused', updatedAt: now })
        .where(and(eq(s.agents.organizationId, sub.organizationId), eq(s.agents.status, 'active')));
    }
    await syncUsageLimits(sub.organizationId).catch(() => undefined);
    await appendAuditEvent(
      {
        organizationId: sub.organizationId,
        actorLabel: 'Lifecycle worker',
        action: 'billing.downgrade_applied',
        resourceType: 'subscription',
        resourceId: sub.id,
        summary: `Scheduled downgrade to ${version.planName} applied.`,
        isDemo: sub.isDemo,
      },
      d,
    );
    applied += 1;
  }
  return applied;
}

export async function activateFromPayment(
  txId: string,
  meta: Parameters<typeof activateSubscriptionFromTransaction>[1] = {},
): Promise<SubscriptionActivationResult> {
  const result = await activateSubscriptionFromTransaction(txId, meta);
  if (result.transaction) {
    const version = await getActivePlanVersion(result.transaction.planKey);
    if (version) {
      await db
        .update(s.subscriptions)
        .set({ planVersionId: version.id, currentPeriodStart: new Date(), updatedAt: new Date() })
        .where(eq(s.subscriptions.organizationId, result.transaction.organizationId));
    }
  }
  return result;
}
