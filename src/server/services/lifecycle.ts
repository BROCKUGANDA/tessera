import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { appendAuditEvent } from './audit.ts';
import { disablePaystackSubscription } from './paystack.ts';

function positiveDays(raw: string | undefined, fallback: number): number {
  const value = Number(raw || fallback);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}
export function deletionGraceDays(): number { return positiveDays(process.env['PRIVACY_DELETION_GRACE_DAYS'], 30); }
export function dunningGraceDays(): number { return positiveDays(process.env['BILLING_DUNNING_GRACE_DAYS'], 7); }
export function scheduledDeletionAt(from: Date = new Date(), graceDays: number = deletionGraceDays()): Date { return new Date(from.getTime() + graceDays * 86_400_000); }
function splitCode(raw: string | null | undefined) { if (!raw) return null; const [code, token] = raw.split('|'); return code?.startsWith('SUB_') ? { code, token: token || null } : null; }

export interface LifecycleResult { purgedAccounts: number; skippedAccounts: number; purgedOrganizations: number; retentionRowsDeleted: number; billingTransitions: number; expiredProposals?: number; expiredConsents?: number; errors: string[]; }
type SystemDb = Parameters<Parameters<typeof withSystemDb>[0]>[0];

async function notifyAdmins(sys: SystemDb, organizationId: string, title: string, body: string, actionUrl: string) {
  const admins = await sys.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.organizationId, organizationId), eq(s.organizationMembers.status, 'active'), eq(s.organizationMembers.roleKey, 'org_admin')));
  for (const admin of admins) {
    await sys.insert(s.notifications).values({ id: `not_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, organizationId, userId: admin.userId, kind: 'governance', title, body, actionUrl, read: false, isDemo: false }).catch((e) => console.error('Admin notification insert failed:', e instanceof Error ? e.message : e));
  }
}

export async function sweepExpiredIntroductions(now: Date, sys: SystemDb): Promise<number> {
  let swept = 0;
  try {
    const stale = await sys
      .select({ id: s.introductionProposals.id, organizationId: s.introductionProposals.organizationId })
      .from(s.introductionProposals)
      .where(
        and(
          or(eq(s.introductionProposals.state, 'awaiting_participant_approvals'), eq(s.introductionProposals.state, 'awaiting_connector_approval')),
          lt(s.introductionProposals.expiresAt, now),
          eq(s.introductionProposals.isDemo, false),
        ),
      );
    for (const p of stale) {
      await sys
        .update(s.introductionProposals)
        .set({ state: 'expired', updatedAt: now, version: sql`${s.introductionProposals.version} + 1` })
        .where(eq(s.introductionProposals.id, p.id));
      await appendAuditEvent({
        organizationId: p.organizationId,
        actorUserId: null,
        actorLabel: 'lifecycle-sweeper',
        action: 'introductions.proposal_expired',
        resourceType: 'introduction_proposal',
        resourceId: p.id,
        outcome: 'allowed',
        summary: 'Proposal expired server-side after approval deadline passed.',
        correlationId: `sweep_${Date.now()}`,
        isDemo: false,
      }, sys).catch((e) => console.error('Expiry sweep audit insert failed:', e instanceof Error ? e.message : e));
      swept += 1;
    }
  } catch (err) {
    console.error('Expiry sweep failed:', err instanceof Error ? err.message : err);
  }
  return swept;
}


export async function sweepExpiredConsents(now: Date, sys: SystemDb): Promise<number> {
  let swept = 0;
  try {
    const stale = await sys
      .select({ id: s.consentRecords.id, organizationId: s.consentRecords.organizationId })
      .from(s.consentRecords)
      .where(
        and(
          eq(s.consentRecords.revocationState, 'active'),
          lt(s.consentRecords.expiresAt, now),
          eq(s.consentRecords.isDemo, false),
        ),
      );
    for (const c of stale) {
      await sys.update(s.consentRecords).set({ revocationState: 'expired' }).where(eq(s.consentRecords.id, c.id));
      swept += 1;
    }
  } catch (err) {
    console.error('Consent expiry sweep failed:', err instanceof Error ? err.message : err);
  }
  return swept;
}

export async function runLifecycleJobs(now: Date = new Date()): Promise<LifecycleResult> {
  return withSystemDb(async (sys) => {
    const result: LifecycleResult = { purgedAccounts: 0, skippedAccounts: 0, purgedOrganizations: 0, retentionRowsDeleted: 0, billingTransitions: 0, errors: [] };
    const cutoff = new Date(now.getTime() - deletionGraceDays() * 86_400_000);

    const candidates = await sys.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.status, 'pending_deletion'), lt(s.users.updatedAt, cutoff)));
    for (const candidate of candidates) {
      try {
        const memberships = await sys.select({ organizationId: s.organizationMembers.organizationId, roleKey: s.organizationMembers.roleKey }).from(s.organizationMembers).where(eq(s.organizationMembers.userId, candidate.id));
        const soleOrgs: string[] = []; let blocked = false;
        for (const m of memberships) {
          const others = await sys.select({ roleKey: s.organizationMembers.roleKey }).from(s.organizationMembers).where(and(eq(s.organizationMembers.organizationId, m.organizationId), eq(s.organizationMembers.status, 'active'), ne(s.organizationMembers.userId, candidate.id)));
          const [org] = await sys.select({ isDemo: s.organizations.isDemo }).from(s.organizations).where(eq(s.organizations.id, m.organizationId));
          if (!org) continue;
          if (others.length === 0) { if (!org.isDemo) soleOrgs.push(m.organizationId); }
          else if (m.roleKey === 'org_admin' && !others.some((o) => o.roleKey === 'org_admin')) { blocked = true; break; }
        }
        if (blocked) {
          result.skippedAccounts += 1;
          await sys.insert(s.securityEvents).values({ id: `sec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, severity: 'medium', eventType: 'privacy.deletion_blocked_last_admin', summary: 'Scheduled account deletion paused: user is last active organization administrator. Reassign admin first.', isDemo: false });
          continue;
        }
        for (const orgId of soleOrgs) await sys.delete(s.organizations).where(eq(s.organizations.id, orgId));
        await sys.delete(s.users).where(eq(s.users.id, candidate.id));
        result.purgedAccounts += 1;
      } catch (err) { result.errors.push(`account ${candidate.id}: ${err instanceof Error ? err.message : String(err)}`); }
    }

    const expOrgs = await sys.select({ id: s.organizations.id }).from(s.organizations).where(and(eq(s.organizations.status, 'pending_deletion'), eq(s.organizations.isDemo, false), lt(s.organizations.updatedAt, cutoff)));
    for (const org of expOrgs) {
      try { await sys.delete(s.organizations).where(eq(s.organizations.id, org.id)); result.purgedOrganizations += 1; }
      catch (err) { result.errors.push(`organization ${org.id}: ${err instanceof Error ? err.message : String(err)}`); }
    }

    const orgs = await sys.select({ id: s.organizations.id, retentionDays: s.organizations.retentionDays }).from(s.organizations).where(eq(s.organizations.isDemo, false));
    for (const org of orgs) {
      const orgCutoff = new Date(now.getTime() - Math.max(30, org.retentionDays || 365) * 86_400_000);
      try {
        const a = await sys.delete(s.notifications).where(and(eq(s.notifications.organizationId, org.id), lt(s.notifications.createdAt, orgCutoff))).returning({ id: s.notifications.id });
        const b = await sys.delete(s.webhookEvents).where(and(eq(s.webhookEvents.organizationId, org.id), lt(s.webhookEvents.createdAt, orgCutoff))).returning({ id: s.webhookEvents.id });
        const c = await sys.delete(s.agentTasks).where(and(eq(s.agentTasks.organizationId, org.id), inArray(s.agentTasks.status, ['completed','failed','cancelled','denied']), lt(s.agentTasks.createdAt, orgCutoff))).returning({ id: s.agentTasks.id });
        result.retentionRowsDeleted += a.length + b.length + c.length;
      } catch (err) { result.errors.push(`retention ${org.id}: ${err instanceof Error ? err.message : String(err)}`); }
    }
    try {
      await sys.delete(s.sessions).where(or(lt(s.sessions.expiresAt, now), eq(s.sessions.revoked, true)));
      await sys.delete(s.a2aNonces).where(lt(s.a2aNonces.seenAt, new Date(now.getTime() - 15 * 60_000))).catch(() => undefined);
      await sys.delete(s.serviceHealthSamples).where(lt(s.serviceHealthSamples.sampledAt, new Date(now.getTime() - 90 * 86_400_000))).catch(() => undefined);
    } catch (err) { result.errors.push(`system retention: ${err instanceof Error ? err.message : String(err)}`); }

    const subs = await sys.select().from(s.subscriptions).where(and(eq(s.subscriptions.isDemo, false), ne(s.subscriptions.status, 'cancelled')));
    for (const sub of subs) {
      try {
        const renewsAt = sub.renewsAt instanceof Date ? sub.renewsAt : new Date(sub.renewsAt);
        if (sub.cancelAtPeriodEnd && renewsAt.getTime() <= now.getTime()) {
          const parsed = splitCode(sub.paystackSubscriptionCode);
          if (parsed) {
            const disabled: { disabled: boolean; message?: string } = await disablePaystackSubscription({ code: parsed.code, emailToken: parsed.token }).catch(() => ({ disabled: false, message: 'Paystack disable request failed' }));
            if (!disabled.disabled) result.errors.push(`billing disable ${sub.organizationId}: ${disabled.message || 'failed'}`);
          }
          await sys.update(s.subscriptions).set({ status: 'cancelled', cancelledReason: 'Cancellation reached period end', updatedAt: now }).where(eq(s.subscriptions.id, sub.id));
          await appendAuditEvent({ organizationId: sub.organizationId, actorLabel: 'Lifecycle worker', action: 'billing.cancellation_completed', resourceType: 'subscription', resourceId: sub.id, summary: 'Cancellation-at-period-end completed; data preserved.' }, sys);
          result.billingTransitions += 1;
          continue;
        }
        if (sub.status === 'trial' && renewsAt.getTime() <= now.getTime()) {
          await sys.update(s.subscriptions).set({ status: 'past_due', updatedAt: now }).where(eq(s.subscriptions.id, sub.id));
          await notifyAdmins(sys, sub.organizationId, 'Your trial has ended', 'Choose a paid plan to keep paid workspace capabilities active. Your data remains available for export.', '/org/checkout');
          result.billingTransitions += 1;
          continue;
        }
        if (sub.status === 'past_due' && renewsAt.getTime() < now.getTime() - dunningGraceDays() * 86_400_000) {
          await sys.update(s.subscriptions).set({ status: 'cancelled', cancelAtPeriodEnd: true, cancelledReason: 'Payment failed beyond dunning grace period', updatedAt: now }).where(eq(s.subscriptions.id, sub.id));
          await notifyAdmins(sys, sub.organizationId, 'Subscription suspended after failed payment', 'Dunning grace ended. Data preserved for export; complete checkout to restore access.', '/org/billing');
          result.billingTransitions += 1;
        }
      } catch (err) { result.errors.push(`billing ${sub.organizationId}: ${err instanceof Error ? err.message : String(err)}`); }
    }
    try {
      result.expiredProposals = await sweepExpiredIntroductions(now, sys);
      result.expiredConsents = await sweepExpiredConsents(now, sys);
    } catch (err) {
      result.errors.push(`expiry sweep: ${err instanceof Error ? err.message : String(err)}`);
    }
    return result;
  });
}

export function startLifecycleScheduler(): void {
  // In-process worker stays off until production DB least-privilege/RLS role is
  // verified and the operator explicitly enables both flags. Operators can run
  // `npm run lifecycle:run` from an external scheduler after that check.
  if (process.env['ENABLE_LIFECYCLE_JOBS'] !== 'true' || process.env['LIFECYCLE_SCHEDULER_CONFIRMED'] !== 'true') return;
  const minutes = positiveDays(process.env['LIFECYCLE_INTERVAL_MINUTES'], 60);
  const tick = () => { void runLifecycleJobs().then((r) => { if (r.purgedAccounts || r.purgedOrganizations || r.billingTransitions || r.errors.length) console.log('Lifecycle job:', JSON.stringify(r)); }).catch((err) => console.error('Lifecycle job failed:', err instanceof Error ? err.message : err)); };
  setInterval(tick, Math.max(5, minutes) * 60_000).unref();
  setTimeout(tick, 60_000).unref();
}
