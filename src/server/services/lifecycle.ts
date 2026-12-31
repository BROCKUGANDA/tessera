import crypto from 'node:crypto';
import { and, asc, eq, gt, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { appendAuditEvent } from './audit.ts';
import { emitWebhookEvent } from './webhookDispatcher.ts';
import { fireAndForget, sendOpsNotificationEmail, sendTrialWillEndEmail, supportOpsEmail } from './email.ts';
import { disablePaystackSubscription, isPaystackConfigured } from './paystack.ts';
import { syncSeatsUsed, syncUsageLimits } from './entitlements.ts';
import { planRetentionCapDays } from '../../domain/entitlements.ts';
import type { PlanKey } from '../../domain/billingAndTools.ts';
import { computeAuditEventHash } from '../../domain/securityGuards.ts';
import { trialWindowEndsAt } from '../../domain/subscriptionAccess.ts';
import { cleanupSharedSecurityState } from './securityStateMaintenance.ts';
import { transitionSubscription, applyScheduledChanges } from './commercial/subscriptionEngine.ts';
import { getActivePlanVersion } from './commercial/catalog.ts';
import { processDunningAttempts, scheduleDunning } from './commercial/dunning.ts';
import { expireCredits } from './commercial/credits.ts';
import { computeCustomerHealthScores } from './commercial/health.ts';
import { sweepAutoTopups } from './commercial/autoTopup.ts';
import { processDueRevenueRecognition } from './commercial/revenueRecognition.ts';
import { purgeOldReconciliationRuns, runScheduledReconciliation } from './commercial/reconciliationOps.ts';
import { deliverPendingConnectorPurchases } from './commercial/marketplaceConnector.ts';
import { captureCohortSnapshot } from './commercial/cohortSnapshots.ts';

function positiveDays(raw: string | undefined, fallback: number): number {
  const value = Number(raw || fallback);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}
export function deletionGraceDays(): number { return positiveDays(process.env['PRIVACY_DELETION_GRACE_DAYS'], 30); }
export function dunningGraceDays(): number { return positiveDays(process.env['BILLING_DUNNING_GRACE_DAYS'], 7); }
export function scheduledDeletionAt(from: Date = new Date(), graceDays: number = deletionGraceDays()): Date { return new Date(from.getTime() + graceDays * 86_400_000); }
function splitCode(raw: string | null | undefined) { if (!raw) return null; const [code, token] = raw.split('|'); return code?.startsWith('SUB_') ? { code, token: token || null } : null; }

export interface LifecycleResult { purgedAccounts: number; skippedAccounts: number; purgedOrganizations: number; retentionRowsDeleted: number; billingTransitions: number; dunningProcessed?: number; scheduledChangesApplied?: number; creditsExpired?: number; autoTopupsAttempted?: number; revenueRecognizedMinor?: number; cohortSnapshotsCaptured?: number; reconciliationRunsPurged?: number; reconciliationScheduledRun?: boolean; connectorDeliveries?: number; expiredProposals?: number; expiredConsents?: number; expiredInvitations?: number; seatsSynced?: number; retentionAuditPurgeRefused?: number; lifecycleNotifications?: number; errors: string[]; }
type SystemDb = Parameters<Parameters<typeof withSystemDb>[0]>[0];

const USER_OWNERSHIP_FK_EXCLUDE_COLUMNS = new Set(['actor_user_id']);
const USER_OWNERSHIP_FK_EXCLUDE_TABLES = new Set(['paystack_transactions']);

async function purgeUserScopedRows(userId: string, sys: SystemDb): Promise<void> {
  try {
    const refResult = await sys.execute(sql`
      SELECT conrelid::regclass::text AS table, a.attname AS column
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.confrelid = 'users'::regclass AND c.confdeltype = 'n'
    `);
    const refs = (refResult.rows ?? []) as Array<{ table: string; column: string }>;
    for (const ref of refs) {
      if (USER_OWNERSHIP_FK_EXCLUDE_COLUMNS.has(ref.column) || USER_OWNERSHIP_FK_EXCLUDE_TABLES.has(ref.table)) continue;
      try {
        await sys.execute(sql`DELETE FROM ${sql.identifier(ref.table)} WHERE ${sql.identifier(ref.column)} = ${userId}`);
      } catch (err) {
        console.error(`User purge failed on ${ref.table}.${ref.column}:`, err instanceof Error ? err.message : err);
      }
    }
  } catch (err) {
    console.error('User purge FK enumeration failed:', err instanceof Error ? err.message : err);
  }
}

async function purgeOrgScopedRows(organizationId: string, sys: SystemDb): Promise<void> {
  try {
    const refResult = await sys.execute(sql`
      SELECT conrelid::regclass::text AS table, a.attname AS column
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.confrelid = 'organizations'::regclass AND c.confdeltype = 'n' AND conrelid NOT IN ('users','sessions')
    `);
    const refs = (refResult.rows ?? []) as Array<{ table: string; column: string }>;
    for (const ref of refs) {
      try {
        await sys.execute(sql`DELETE FROM ${sql.identifier(ref.table)} WHERE ${sql.identifier(ref.column)} = ${organizationId}`);
      } catch (err) {
        console.error(`Organization purge failed on ${ref.table}.${ref.column}:`, err instanceof Error ? err.message : err);
      }
    }
  } catch (err) {
    console.error('Organization purge FK enumeration failed:', err instanceof Error ? err.message : err);
  }
}

/** W-10: pre-expiry trial-will-end email to the workspace admins (tenant owner
 *  notice), sent once per trial window while the trial is inside its final hours. */
async function sendTrialWillEndNotice(sys: SystemDb, sub: { id: string; organizationId: string; planName?: string | null; isDemo?: boolean | null; trialStartAt?: Date | string | null; updatedAt?: Date | string | null }, trialEnd: Date): Promise<void> {
  try {
    const since = sub.trialStartAt instanceof Date ? sub.trialStartAt : sub.trialStartAt ? new Date(sub.trialStartAt) : sub.updatedAt instanceof Date ? sub.updatedAt : new Date(0);
    const already = await sys
      .select({ id: s.securityEvents.id })
      .from(s.securityEvents)
      .where(and(eq(s.securityEvents.organizationId, sub.organizationId), eq(s.securityEvents.eventType, 'billing.trial_will_end_email_sent'), gt(s.securityEvents.createdAt, since)))
      .limit(1);
    if (already.length > 0) return;
    const adminRows = await sys
      .select({ email: s.users.email })
      .from(s.organizationMembers)
      .innerJoin(s.users, eq(s.organizationMembers.userId, s.users.id))
      .where(and(eq(s.organizationMembers.organizationId, sub.organizationId), eq(s.organizationMembers.roleKey, 'org_admin'), eq(s.organizationMembers.status, 'active')))
      .limit(10);
    const [orgRow] = await sys.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, sub.organizationId)).limit(1);
    const emails = [...new Set(adminRows.map((r) => String(r.email ?? '').trim()).filter(Boolean))];
    for (const email of emails) {
      fireAndForget('trial-will-end', () => sendTrialWillEndEmail(email, String(sub.planName ?? 'Tessera').slice(0, 80) || 'Tessera', trialEnd, { orgName: orgRow?.name ?? undefined }));
    }
    if (emails.length > 0) {
      await sys.insert(s.securityEvents).values({ id: `sec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, organizationId: sub.organizationId, severity: 'low', eventType: 'billing.trial_will_end_email_sent', summary: `Trial-will-end notice queued to ${emails.length} workspace admin(s) before ${trialEnd.toISOString()}.`, isDemo: sub.isDemo ?? false }).catch(() => undefined);
    }
  } catch (err) {
    console.error('Trial will end notice failed:', err instanceof Error ? err.message : err);
  }
}

async function notifyAdmins(sys: SystemDb, organizationId: string, title: string, body: string, actionUrl: string) {
  const admins = await sys.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.organizationId, organizationId), eq(s.organizationMembers.status, 'active'), eq(s.organizationMembers.roleKey, 'org_admin')));
  for (const admin of admins) {
    await sys.insert(s.notifications).values({ id: `not_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, organizationId, userId: admin.userId, kind: 'governance', title, body, actionUrl, read: false, isDemo: false }).catch((e) => console.error('Admin notification insert failed:', e instanceof Error ? e.message : e));
  }
  void emitWebhookEvent(organizationId, 'notification.created', { kind: 'governance', title, body }).catch(() => undefined);
}

export async function processLifecycleCampaigns(now: Date, sys: SystemDb): Promise<number> {
  const campaigns = await sys.select().from(s.lifecycleCampaigns).where(eq(s.lifecycleCampaigns.active, true));
  if (campaigns.length === 0) return 0;
  const subs = await sys.select().from(s.subscriptions).where(eq(s.subscriptions.isDemo, false));
  let sent = 0;
  for (const campaign of campaigns) {
    const config = (campaign.config && typeof campaign.config === 'object' ? campaign.config : {}) as Record<string, unknown>;
    const title = typeof config['title'] === 'string' && config['title'] ? config['title'].slice(0, 160) : campaign.name;
    const body = typeof config['body'] === 'string' && config['body'] ? config['body'].slice(0, 2000) : '';
    const actionUrl = typeof config['actionUrl'] === 'string' && config['actionUrl'] ? config['actionUrl'].slice(0, 240) : '/org/billing';
    // orgId -> stable episode key. Notifications are deduped per campaign,
    // recipient and episode, so re-running the worker (or two workers racing)
    // cannot spam the same customer every day for the life of a trigger.
    const orgEpisodes = new Map<string, string>();
    for (const sub of subs) {
      let matches = false;
      let episode: string | null = null;
      if (campaign.trigger === 'trial_will_end') {
        const end = trialWindowEndsAt(sub);
        matches = sub.status === 'trialing' && Boolean(end) && end!.getTime() > now.getTime() && end!.getTime() <= now.getTime() + 86_400_000;
        if (matches && end) episode = `trial:${end.getTime()}`;
      } else if (campaign.trigger === 'past_due') {
        matches = sub.status === 'past_due';
        // One reminder per failed renewal cycle, not one per worker run.
        if (matches) episode = `past_due:${sub.renewsAt ? new Date(sub.renewsAt).getTime() : sub.updatedAt ? new Date(sub.updatedAt).getTime() : 'unknown'}`;
      } else if (campaign.trigger === 'cancellation_scheduled') {
        // Only subscriptions that are still live: a row already flipped to
        // status=cancelled can still carry cancelAtPeriodEnd=true + a future
        // renewsAt from the Paystack disable webhook and must not receive the
        // "cancellation scheduled" reminder.
        matches = sub.status !== 'cancelled' && Boolean(sub.cancelAtPeriodEnd && sub.renewsAt && new Date(sub.renewsAt).getTime() > now.getTime());
        if (matches) episode = `cancel:${sub.cancelAt ? new Date(sub.cancelAt).getTime() : sub.renewsAt ? new Date(sub.renewsAt).getTime() : 'unknown'}`;
      } else if (campaign.trigger === 'win_back_30d') {
        const changed = sub.cancelledAt ?? sub.updatedAt;
        const ageDays = changed ? (now.getTime() - new Date(changed).getTime()) / 86_400_000 : NaN;
        matches = sub.status === 'cancelled' && Number.isFinite(ageDays) && ageDays >= 30 && ageDays <= 45;
        if (matches && changed) episode = `winback:${new Date(changed).getTime()}`;
      }
      if (matches && episode) orgEpisodes.set(sub.organizationId, episode);
    }
    for (const [orgId, episode] of orgEpisodes) {
      const admins = await sys.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.organizationId, orgId), eq(s.organizationMembers.status, 'active'), eq(s.organizationMembers.roleKey, 'org_admin')));
      for (const admin of admins) {
        const since = new Date(now.getTime() - 86_400_000);
        const [existing] = await sys.select({ id: s.notifications.id }).from(s.notifications).where(and(eq(s.notifications.organizationId, orgId), eq(s.notifications.userId, admin.userId), eq(s.notifications.title, title), eq(s.notifications.body, body), gte(s.notifications.createdAt, since))).limit(1);
        if (existing) continue;
        // Deterministic id per campaign/recipient/episode makes the insert an
        // idempotency guard even when two lifecycle workers run concurrently.
        const notificationId = `not_lc_${crypto.createHash('sha256').update(`${campaign.id}:${orgId}:${admin.userId}:${episode}`).digest('hex').slice(0, 24)}`;
        const inserted = await sys
          .insert(s.notifications)
          .values({ id: notificationId, organizationId: orgId, userId: admin.userId, kind: 'system', title, body, actionUrl, read: false, isDemo: false })
          .onConflictDoNothing()
          .returning({ id: s.notifications.id })
          .catch(() => []);
        if (inserted.length === 0) continue;
        await appendAuditEvent({ organizationId: orgId, actorUserId: null, actorLabel: 'Lifecycle worker', action: 'lifecycle.campaign_sent', resourceType: 'lifecycle_campaign', resourceId: campaign.id, summary: `Sent lifecycle campaign ${campaign.name} (${campaign.trigger}).`, isDemo: false }, sys);
        sent += 1;
      }
    }
  }
  return sent;
}

async function auditCutoffFor(orgId: string, orgCutoff: Date, now: Date, sys: SystemDb): Promise<Date> {
  try {
    const [sub] = await sys.select({ planKey: s.subscriptions.planKey, addons: s.subscriptions.addons }).from(s.subscriptions).where(eq(s.subscriptions.organizationId, orgId)).limit(1);
    let days = Math.max(30, Math.round((now.getTime() - orgCutoff.getTime()) / 86_400_000));
    if (sub?.planKey) {
      const capDays = planRetentionCapDays(sub.planKey as PlanKey, now);
      days = Math.min(days, capDays);
    }
    const addons: string[] = Array.isArray(sub?.addons) ? (sub.addons as string[]) : [];
    if (addons.includes('audit_archive_7y')) {
      const sevenYears = new Date(now.getTime());
      sevenYears.setFullYear(sevenYears.getFullYear() - 7);
      const addonDays = Math.max(30, Math.round((now.getTime() - sevenYears.getTime()) / 86_400_000));
      days = Math.max(days, addonDays);
    }
    return new Date(now.getTime() - days * 86_400_000);
  } catch {
    return orgCutoff;
  }
}

/** Flag a broken audit chain at most once per org per day so a persistent
 *  tamper cannot spam security events on every hourly lifecycle tick. */
async function flagAuditChainOnce(organizationId: string, sys: SystemDb, eventType: string, severity: 'low' | 'medium' | 'high', summary: string): Promise<void> {
  try {
    const recent = await sys.select({ id: s.securityEvents.id }).from(s.securityEvents).where(and(eq(s.securityEvents.organizationId, organizationId), eq(s.securityEvents.eventType, eventType), gt(s.securityEvents.createdAt, new Date(Date.now() - 86_400_000)))).limit(1);
    if (recent.length > 0) return;
    await sys.insert(s.securityEvents).values({ id: `sec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, organizationId, severity, eventType, summary, isDemo: false }).catch(() => undefined);
  } catch {
    /* best-effort */
  }
}

interface AuditPurgeOutcome { deleted: number; refused: boolean }

/**
 * Retention purge for one org: deletes audit rows aged past the plan-capped
 * cutoff and re-anchors the retained chain from GENESIS inside the same
 * transaction (delete + rechain atomic, W-04/S3). Refuses - keeping every row -
 * only when the chain cannot re-anchor (tamper or linkage break detected by
 * rechainAuditLedger); a refusal inside the transaction rolls the delete back.
 */
async function purgeOrgAuditRows(organizationId: string, cutoff: Date, sys: SystemDb): Promise<AuditPurgeOutcome> {
  const chainOk = await rechainAuditLedger(organizationId, sys);
  if (!chainOk) return { deleted: 0, refused: true };
  try {
    return await sys.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${organizationId}))`);
      const deleted = await tx.delete(s.auditEvents).where(and(eq(s.auditEvents.organizationId, organizationId), lt(s.auditEvents.createdAt, cutoff))).returning({ id: s.auditEvents.id });
      if (deleted.length > 0) {
        const rows = await tx.select().from(s.auditEvents).where(eq(s.auditEvents.organizationId, organizationId)).orderBy(asc(s.auditEvents.createdAt), asc(s.auditEvents.id));
        let expectedPrev = 'GENESIS';
        for (const ev of rows) {
          const payload = { id: ev.id, organizationId: ev.organizationId, action: ev.action, resourceType: ev.resourceType, resourceId: ev.resourceId, outcome: ev.outcome, summary: ev.summary, correlationId: ev.correlationId, actorUserId: ev.actorUserId ?? null, actorLabel: ev.actorLabel ?? '', createdAt: ev.createdAt, isDemo: ev.isDemo ?? false };
          const recomputed = computeAuditEventHash(expectedPrev, payload);
          const selfConsistent = computeAuditEventHash(ev.prevHash, payload);
          if (selfConsistent !== ev.eventHash) throw new Error(`Audit tamper at ${ev.id}; purge rolled back.`);
          if (ev.prevHash !== expectedPrev || ev.eventHash !== recomputed) {
            await tx.update(s.auditEvents).set({ prevHash: expectedPrev, eventHash: recomputed }).where(eq(s.auditEvents.id, ev.id));
          }
          expectedPrev = recomputed;
        }
        await tx.update(s.organizations).set({ auditExpectedCount: sql`greatest(0, ${s.organizations.auditExpectedCount} - ${deleted.length})` }).where(eq(s.organizations.id, organizationId));
        await tx.insert(s.securityEvents).values({ id: `sec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, organizationId, severity: 'low', eventType: 'retention.audit_purge', summary: `Audit retention purge removed ${deleted.length} aged row(s) past the plan-capped cutoff; retained chain re-anchored from GENESIS.`, isDemo: false }).catch(() => undefined);
      }
      return { deleted: deleted.length, refused: false };
    });
  } catch (err) {
    console.error(`Audit retention purge failed for ${organizationId}:`, err instanceof Error ? err.message : err);
    return { deleted: 0, refused: true };
  }
}

/**
 * Walks an org's audit chain and returns true when every event is self-consistent
 * and linkage holds from GENESIS (the chain can re-anchor). Tamper or linkage
 * breaks stop the walk loudly (security events, hashes untouched) and return
 * false: retention purge must refuse while the chain cannot re-anchor.
 */
async function rechainAuditLedger(organizationId: string, sys: SystemDb): Promise<boolean> {
  try {
    const rows = await sys.select().from(s.auditEvents).where(eq(s.auditEvents.organizationId, organizationId)).orderBy(asc(s.auditEvents.createdAt), asc(s.auditEvents.id));
    let expectedPrev = 'GENESIS';
    for (const ev of rows) {
      const payload = { id: ev.id, organizationId: ev.organizationId, action: ev.action, resourceType: ev.resourceType, resourceId: ev.resourceId, outcome: ev.outcome, summary: ev.summary, correlationId: ev.correlationId, actorUserId: ev.actorUserId ?? null, actorLabel: ev.actorLabel ?? '', createdAt: ev.createdAt, isDemo: ev.isDemo ?? false };
      const selfConsistent = computeAuditEventHash(ev.prevHash, payload);
      if (selfConsistent !== ev.eventHash) {
        // Tampered (or un-migrated) event: never silently rewrite hashes.
        console.error(`Audit ledger tamper detected at ${ev.id} for org ${organizationId}; rechain stopped.`);
        await flagAuditChainOnce(organizationId, sys, 'audit.chain_tamper_detected', 'high', `Audit chain verification failed at event ${ev.id} during retention rechain; hashes left untouched.`);
        return false;
      }
      if (ev.prevHash !== expectedPrev) {
        // Self-consistent row that does not chain: linkage tamper (or an unmarked
        // gap). Never silently relink or rewrite retained hashes; flag and stop.
        console.error(`Audit ledger linkage gap/tamper at ${ev.id} for org ${organizationId}; rechain stopped, hashes untouched.`);
        await flagAuditChainOnce(organizationId, sys, 'audit.chain_linkage_tamper_detected', 'high', `Audit chain linkage broken at event ${ev.id} during rechain; hashes left untouched.`);
        return false;
      }
      expectedPrev = ev.eventHash;
    }
    return true;
  } catch (err) {
    console.error('Audit ledger rechain failed:', err instanceof Error ? err.message : err);
    return false;
  }
}

export async function sweepExpiredIntroductions(now: Date, sys: SystemDb): Promise<number> {
  let swept = 0;
  try {
    const expirableStates = ['eligible', 'proposal_created', 'awaiting_participant_approvals', 'awaiting_connector_approval'] as const;
    const stale = await sys
      .select({ id: s.introductionProposals.id, organizationId: s.introductionProposals.organizationId })
      .from(s.introductionProposals)
      .where(
        and(
          inArray(s.introductionProposals.state, expirableStates),
          lt(s.introductionProposals.expiresAt, now),
          eq(s.introductionProposals.isDemo, false),
        ),
      );
    for (const p of stale) {
      const [updated] = await sys
        .update(s.introductionProposals)
        .set({ state: 'expired', updatedAt: now, version: sql`${s.introductionProposals.version} + 1` })
        .where(
          and(
            eq(s.introductionProposals.id, p.id),
            inArray(s.introductionProposals.state, expirableStates),
            lt(s.introductionProposals.expiresAt, now),
          ),
        )
        .returning({ id: s.introductionProposals.id });
      if (!updated) continue;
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

export async function runLifecycleJobs(now: Date = new Date(), purgesEnabled: boolean = true): Promise<LifecycleResult> {
  return withSystemDb(async (sys) => {
    const result: LifecycleResult = { purgedAccounts: 0, skippedAccounts: 0, purgedOrganizations: 0, retentionRowsDeleted: 0, billingTransitions: 0, expiredInvitations: 0, seatsSynced: 0, errors: [] };
    const cutoff = new Date(now.getTime() - deletionGraceDays() * 86_400_000);

    const candidates = purgesEnabled ? await sys.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.status, 'pending_deletion'), lt(s.users.updatedAt, cutoff))) : [];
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
        await purgeUserScopedRows(candidate.id, sys);
        await sys.delete(s.users).where(eq(s.users.id, candidate.id));
        result.purgedAccounts += 1;
      } catch (err) { result.errors.push(`account ${candidate.id}: ${err instanceof Error ? err.message : String(err)}`); }
    }

    const expOrgs = purgesEnabled ? await sys.select({ id: s.organizations.id }).from(s.organizations).where(and(eq(s.organizations.status, 'pending_deletion'), eq(s.organizations.isDemo, false), lt(s.organizations.updatedAt, cutoff))) : [];
    for (const org of expOrgs) {
      try {
        await purgeOrgScopedRows(org.id, sys);
        await sys.delete(s.organizations).where(eq(s.organizations.id, org.id));
        result.purgedOrganizations += 1;
      }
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
        const auditCutoff = await auditCutoffFor(org.id, orgCutoff, now, sys);
        const auditStale = await sys.select({ id: s.auditEvents.id }).from(s.auditEvents).where(and(eq(s.auditEvents.organizationId, org.id), lt(s.auditEvents.createdAt, auditCutoff))).limit(1);
        if (auditStale.length > 0) {
          // Purge aged rows per plan cap and re-anchor the retained chain; refuse
          // only when the chain cannot re-anchor (W-04) so a healthy org purges
          // instead of spamming retention.audit_purge_refused every tick.
          const purged = await purgeOrgAuditRows(org.id, auditCutoff, sys);
          if (purged.refused) {
            result.retentionAuditPurgeRefused = (result.retentionAuditPurgeRefused ?? 0) + 1;
            const alreadyAlerted = await sys.select({ id: s.securityEvents.id }).from(s.securityEvents).where(and(eq(s.securityEvents.organizationId, org.id), eq(s.securityEvents.eventType, 'retention.audit_purge_refused'), gt(s.securityEvents.createdAt, new Date(now.getTime() - 86_400_000)))).limit(1);
            if (!alreadyAlerted.length) {
              await sys.insert(s.securityEvents).values({ id: `sec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, organizationId: org.id, severity: 'medium', eventType: 'retention.audit_purge_refused', summary: 'Audit retention purge refused: the audit chain cannot re-anchor (tamper or linkage break); audit rows kept.', isDemo: false }).catch(() => undefined);
            }
          } else {
            result.retentionRowsDeleted += purged.deleted;
          }
        }
        const expiredInvites = await sys.update(s.workspaceInvitations).set({ status: 'expired' }).where(and(eq(s.workspaceInvitations.organizationId, org.id), eq(s.workspaceInvitations.status, 'pending'), lt(s.workspaceInvitations.expiresAt, now))).returning({ id: s.workspaceInvitations.id });
        result.expiredInvitations = (result.expiredInvitations ?? 0) + expiredInvites.length;
        await syncSeatsUsed(org.id).then((n) => { result.seatsSynced = (result.seatsSynced ?? 0) + 1; }).catch((e) => console.error(`Seats sync failed for ${org.id}:`, e instanceof Error ? e.message : e));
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
        if (!sub.renewsAt) continue;
        const renewsAt = sub.renewsAt instanceof Date ? sub.renewsAt : new Date(sub.renewsAt);
        if (sub.cancelAtPeriodEnd && renewsAt.getTime() <= now.getTime()) {
          const parsed = splitCode(sub.paystackSubscriptionCode);
          let remoteDisabled = true;
          if (parsed) {
            const disabled: { disabled: boolean; message?: string } = await disablePaystackSubscription({ code: parsed.code, emailToken: parsed.token }).catch(() => ({ disabled: false, message: 'Paystack disable request failed' }));
            remoteDisabled = disabled.disabled;
            if (!remoteDisabled) {
              const msg = disabled.message || 'failed';
              result.errors.push(`billing disable ${sub.organizationId}: ${msg}`);
              if (isPaystackConfigured()) {
                await sys.insert(s.securityEvents).values({ id: `sec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, organizationId: sub.organizationId, severity: 'high', eventType: 'billing.cancellation_disable_failed', summary: `Paystack subscription disable failed (${msg}); local cancellation refused until the remote subscription is disabled.`, isDemo: sub.isDemo ?? false }).catch(() => undefined);
                fireAndForget('cancellation-disable-failed', () => sendOpsNotificationEmail(supportOpsEmail(), `Paystack subscription disable failed for ${sub.organizationId}`, sub.id, [['Organization', sub.organizationId], ['Error', msg]], `Local cancellation refused until Paystack disable succeeds.`));
                continue;
              }
            }
          }
          if (sub.status === 'active') {
            await transitionSubscription({ subscriptionId: sub.id, to: 'cancelled', reason: 'Cancellation reached period end', actorLabel: 'Lifecycle worker', dbInstance: sys });
            result.billingTransitions += 1;
          }
          continue;
        }
        if (sub.status === 'active' && !sub.cancelAtPeriodEnd && renewsAt.getTime() <= now.getTime()) {
          await transitionSubscription({ subscriptionId: sub.id, to: 'past_due', reason: 'Paid period ended without a recorded renewal', actorLabel: 'Lifecycle worker', dbInstance: sys });
          // Period-end expiry without a recorded renewal takes the same
          // dunning path as a provider payment-failure webhook.
          await scheduleDunning({ organizationId: sub.organizationId, subscriptionId: sub.id, invoiceId: null, now });
          result.billingTransitions += 1;
          continue;
        }
        const trialEnd = trialWindowEndsAt(sub) ?? renewsAt;
        if (sub.status === 'trialing' && trialEnd.getTime() > now.getTime() && trialEnd.getTime() - now.getTime() <= 6 * 3_600_000) {
          await sendTrialWillEndNotice(sys, sub, trialEnd);
        }
        if (sub.status === 'trialing' && trialEnd.getTime() <= now.getTime()) {
          const freeVersion = await getActivePlanVersion('free');
          const [org] = await sys
            .select({ retentionDays: s.organizations.retentionDays })
            .from(s.organizations)
            .where(eq(s.organizations.id, sub.organizationId))
            .limit(1);
          await transitionSubscription({ subscriptionId: sub.id, to: 'active', reason: 'Trial ended; workspace moved to Free plan', actorLabel: 'Lifecycle worker', dbInstance: sys });
          await sys
            .update(s.subscriptions)
            .set({
              planKey: 'free',
              planName: freeVersion?.planName ?? 'Free',
              planVersionId: freeVersion?.id ?? null,
              billingCycle: 'monthly',
              seatLimit: freeVersion?.includedSeats ?? 1,
              monthlyPriceUsd: 0,
              extraSeats: 0,
              addons: [],
              renewsAt: null,
              cancelAtPeriodEnd: false,
              cancelledReason: null,
              trialStartAt: null,
              trialEndsAt: null,
              paystackSubscriptionCode: null,
              paystackCustomerCode: null,
              providerSubscriptionId: null,
              providerCustomerId: null,
              updatedAt: now,
            })
            .where(eq(s.subscriptions.id, sub.id));
          await sys
            .update(s.organizations)
            .set({ planTier: 'free', retentionDays: Math.min(org?.retentionDays ?? 30, 30), updatedAt: now })
            .where(eq(s.organizations.id, sub.organizationId));
          // Free includes 0 active agents and lower metered allowances. Pause
          // active agents and re-align usage rows immediately so the workspace
          // cannot keep trial-level capacity after the trial ends.
          await sys
            .update(s.agents)
            .set({ status: 'paused', updatedAt: now })
            .where(and(eq(s.agents.organizationId, sub.organizationId), eq(s.agents.status, 'active')));
          await syncUsageLimits(sub.organizationId).catch((e) => {
            result.errors.push(`usage sync after free downgrade ${sub.organizationId}: ${e instanceof Error ? e.message : String(e)}`);
          });
          await notifyAdmins(sys, sub.organizationId, 'Your trial has ended', 'Your workspace is now on the Free plan. Upgrade any time to restore Pro intelligence and higher allowances.', '/org/billing');
          result.billingTransitions += 1;
          continue;
        }
        if (sub.status === 'past_due' && renewsAt.getTime() < now.getTime() - dunningGraceDays() * 86_400_000) {
          await transitionSubscription({ subscriptionId: sub.id, to: 'unpaid', reason: 'Payment failed beyond dunning grace period', actorLabel: 'Lifecycle worker', dbInstance: sys });
          await notifyAdmins(sys, sub.organizationId, 'Subscription suspended after failed payment', 'Dunning grace ended. Reads and export remain available; update your payment method to restore writes.', '/org/billing');
          result.billingTransitions += 1;
        }
      } catch (err) { result.errors.push(`billing ${sub.organizationId}: ${err instanceof Error ? err.message : String(err)}`); }
    }
    try {
      result.scheduledChangesApplied = await applyScheduledChanges(now, sys);
      result.dunningProcessed = await processDunningAttempts(now, sys);
      result.creditsExpired = await expireCredits(now);
      result.autoTopupsAttempted = (await sweepAutoTopups({ now })).attempted;
      result.revenueRecognizedMinor = await processDueRevenueRecognition(now);
      result.cohortSnapshotsCaptured = (await captureCohortSnapshot(now)).captured;
      result.connectorDeliveries = (await deliverPendingConnectorPurchases()).delivered;
      result.reconciliationRunsPurged = await purgeOldReconciliationRuns(now);
      result.reconciliationScheduledRun = (await runScheduledReconciliation(now)).ran;
      result.lifecycleNotifications = await processLifecycleCampaigns(now, sys);
      await computeCustomerHealthScores(now);
    } catch (err) {
      result.errors.push(`commercial lifecycle: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      result.expiredProposals = await sweepExpiredIntroductions(now, sys);
      result.expiredConsents = await sweepExpiredConsents(now, sys);
    } catch (err) {
      result.errors.push(`expiry sweep: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await cleanupSharedSecurityState();
    } catch (err) {
      result.errors.push(`security-state cleanup: ${err instanceof Error ? err.message : String(err)}`);
    }
    return result;
  });
}

let lifecycleTickBusy = false;
let lifecycleStarted = false;
let lifecycleIntervalTimer: NodeJS.Timeout | null = null;
let lifecycleInitialTimer: NodeJS.Timeout | null = null;

export function startLifecycleScheduler(): void {
  if (lifecycleStarted) return;
  lifecycleStarted = true;
  // Billing lifecycle transitions (cancel-at-period-end, dunning, trial expiry)
  // run by default so cancelled/past_due/expired-trial workspaces lose paid
  // capabilities on schedule. Destructive account/organization purges stay
  // behind ENABLE_LIFECYCLE_JOBS=true; operators can also run
  // `npm run lifecycle:run` from an external scheduler.
  const purgesEnabled = process.env['ENABLE_LIFECYCLE_JOBS'] === 'true';
  const minutes = positiveDays(process.env['LIFECYCLE_INTERVAL_MINUTES'], 60);
  const tick = () => {
    if (lifecycleTickBusy) return; // never overlap ticks
    lifecycleTickBusy = true;
    void runLifecycleJobs(new Date(), purgesEnabled).then((r) => { if (r.purgedAccounts || r.purgedOrganizations || r.billingTransitions || r.errors.length) console.log('Lifecycle job:', JSON.stringify(r)); }).catch((err) => console.error('Lifecycle job failed:', err instanceof Error ? err.message : err)).finally(() => { lifecycleTickBusy = false; });
  };
  lifecycleIntervalTimer = setInterval(tick, Math.max(5, minutes) * 60_000);
  lifecycleIntervalTimer.unref?.();
  lifecycleInitialTimer = setTimeout(tick, 60_000);
  lifecycleInitialTimer.unref?.();
}

/** Stop the lifecycle scheduler; used when this instance loses or releases leadership. */
export function stopLifecycleScheduler(): void {
  if (!lifecycleStarted) return;
  lifecycleStarted = false;
  if (lifecycleIntervalTimer) { clearInterval(lifecycleIntervalTimer); lifecycleIntervalTimer = null; }
  if (lifecycleInitialTimer) { clearTimeout(lifecycleInitialTimer); lifecycleInitialTimer = null; }
}
