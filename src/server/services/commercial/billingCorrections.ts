import crypto from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { appendAuditEvent } from '../audit.ts';
import { syncSeatsUsed } from '../entitlements.ts';
import { disablePaystackSubscription } from '../paystack.ts';
import { resolveSubscriptionCodeAndToken } from './paystackCredentials.ts';
import { issueCreditNoteInTransaction } from './invoicing.ts';
import { recordSubscriptionMovement } from './subscriptionMovements.ts';
import { cancelRevenueSchedulesForOrganization } from './revenueRecognition.ts';

export class FinanceResolutionError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'FinanceResolutionError';
    this.status = status;
    this.code = code;
  }
}

export function disputeResolutionLost(resolution: string): boolean {
  const normalized = (resolution || '').trim().toLowerCase();
  if (!normalized) return false;
  const lostOutcomes = new Set(['refunded', 'lost', 'chargeback', 'accepted', 'accept', 'refund', 'merchant_lost', 'dispute_lost']);
  // Exact outcome match only: substring matches such as "chargeback_won" or
  // "refund_declined" (merchant won) must keep revenue.
  return lostOutcomes.has(normalized);
}

/**
 * Amount already taken back from a captured payment. A provider may repeat a
 * dispute resolution event, so a dispute object counts once using its latest
 * terminal resolution. Legacy rows without an object id count at most one lost
 * amount. Processed refunds count once per provider refund object.
 */
export async function recoveredAmountForReference(organizationId: string, reference: string, d: typeof db = db): Promise<number> {
  const rows = await d
    .select({
      id: s.billingAdjustments.id,
      kind: s.billingAdjustments.kind,
      status: s.billingAdjustments.status,
      amountMinor: s.billingAdjustments.amountMinor,
      createdAt: s.billingAdjustments.createdAt,
      providerObjectId: s.billingAdjustments.providerObjectId,
    })
    .from(s.billingAdjustments)
    .where(and(eq(s.billingAdjustments.organizationId, organizationId), eq(s.billingAdjustments.reference, reference)));
  const refunds = new Map<string, number>();
  const disputes = new Map<string, { status: string; amountMinor: number; createdAt: Date; id: string }>();
  let legacyLostDispute = 0;
  for (const row of rows) {
    const amount = Math.max(0, Number(row.amountMinor || 0));
    if (row.kind === 'refund' && row.status === 'processed') {
      const key = row.providerObjectId || `legacy-refund:${row.id}`;
      refunds.set(key, Math.max(refunds.get(key) ?? 0, amount));
    } else if (row.kind === 'dispute') {
      if (row.providerObjectId) {
        const current = disputes.get(row.providerObjectId);
        const next = { status: row.status, amountMinor: amount, createdAt: row.createdAt, id: row.id };
        // A resolution is terminal even when its row is written in the same
        // millisecond as the creation event. Between two resolutions, use the
        // later recorded event (tie-broken by its id).
        const nextRank = next.status.startsWith('resolved:') ? 2 : 1;
        const currentRank = current && current.status.startsWith('resolved:') ? 2 : 1;
        if (!current || nextRank > currentRank || (nextRank === currentRank && (next.createdAt > current.createdAt || (next.createdAt.getTime() === current.createdAt.getTime() && next.id > current.id)))) {
          disputes.set(row.providerObjectId, next);
        }
      } else if (row.status.startsWith('resolved:') && disputeResolutionLost(row.status.slice('resolved:'.length))) {
        legacyLostDispute = Math.max(legacyLostDispute, amount);
      }
    }
  }
  const refunded = [...refunds.values()].reduce((sum, amount) => sum + amount, 0);
  const lostDisputes = [...disputes.values()]
    .filter((row) => row.status.startsWith('resolved:') && disputeResolutionLost(row.status.slice('resolved:'.length)))
    .reduce((sum, row) => sum + row.amountMinor, 0);
  return refunded + lostDisputes + legacyLostDispute;
}

export async function revokeSubscriptionAfterFullRecovery(
  organizationId: string,
  reason: string,
  reference?: string,
  actorLabel = 'Paystack Webhook',
): Promise<void> {
  try {
    const [sub] = await db.select({
      paystackSubscriptionCode: s.subscriptions.paystackSubscriptionCode,
      paystackEmailTokenEnc: s.subscriptions.paystackEmailTokenEnc,
    }).from(s.subscriptions).where(eq(s.subscriptions.organizationId, organizationId)).limit(1);
    const parsed = sub ? resolveSubscriptionCodeAndToken(sub) : null;
    if (parsed) {
      await disablePaystackSubscription({ code: parsed.code, emailToken: parsed.token }).catch(() => undefined);
    }
    // A full recovery revokes prepaid time now: push renewsAt into the past so
    // the subscription gate blocks access immediately instead of keeping the
    // tenant inside until the old period end.
    await db.transaction(async (tx) => {
      const [previous] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, organizationId)).limit(1).for('update');
      if (!previous) return;
      const now = new Date();
      const [updated] = await tx
        .update(s.subscriptions)
        .set({ status: 'cancelled', cancelAtPeriodEnd: false, cancelledReason: reason.slice(0, 400), seatLimit: 0, extraSeats: 0, addons: [], seatsUsed: 0, renewsAt: new Date(0), updatedAt: now })
        .where(eq(s.subscriptions.organizationId, organizationId))
        .returning();
      if (updated) {
        await recordSubscriptionMovement(tx, {
          previous,
          next: updated,
          sourceReference: `full-recovery:${reference || organizationId}`,
          occurredAt: now,
        });
        await cancelRevenueSchedulesForOrganization(tx, organizationId, now);
      }
    });
    await syncSeatsUsed(organizationId).catch((e) => console.error('Seat re-sync after refund revocation failed:', e instanceof Error ? e.message : e));
    await appendAuditEvent({ organizationId, actorUserId: null, actorLabel, action: 'billing.subscription_revoked_refund', resourceType: 'subscription', resourceId: organizationId, summary: `Access revoked after full recovery${reference ? ` (${reference})` : ''}: ${reason}; seats and entitlements re-synced to cancelled state.`, isDemo: false });
  } catch (err) {
    console.error('Refund revocation failed:', err instanceof Error ? err.message : err);
  }
}

export interface RequestFinanceResolutionInput {
  billingAdjustmentId: string;
  action: 'confirm_refund' | 'release_reservation';
  providerObjectId?: string | null;
  evidenceRef: string;
  reason: string;
  idempotencyKey: string;
  actorUserId: string;
  actorLabel: string;
}

/**
 * Propose a resolution for a refund whose provider outcome is unknown. Creating
 * the request never changes money or entitlement state. The proposal is bound
 * to a specific adjustment, action, provider object (for confirmations), and
 * evidence reference; a second platform administrator must decide it.
 */
export async function requestFinanceResolution(input: RequestFinanceResolutionInput): Promise<typeof s.financeResolutionRequests.$inferSelect> {
  const providerObjectId = input.action === 'confirm_refund' ? (input.providerObjectId || '').trim() : null;
  if (input.action === 'confirm_refund' && !providerObjectId) {
    throw new FinanceResolutionError(400, 'PROVIDER_OBJECT_REQUIRED', 'A provider refund object id is required to confirm that a refund was processed.');
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`finance-resolution:${input.billingAdjustmentId}`}))`);
    const [adjustment] = await tx.select().from(s.billingAdjustments).where(eq(s.billingAdjustments.id, input.billingAdjustmentId)).limit(1);
    if (!adjustment) throw new FinanceResolutionError(404, 'ADJUSTMENT_NOT_FOUND', 'Refund adjustment not found.');
    if (adjustment.kind !== 'refund' || adjustment.status !== 'pending' || !adjustment.gatewayResponse.startsWith('Provider refund outcome unknown')) {
      throw new FinanceResolutionError(409, 'NOT_RECONCILABLE', 'This adjustment is not waiting on an unknown provider refund outcome.');
    }
    const [byKey] = await tx
      .select()
      .from(s.financeResolutionRequests)
      .where(and(eq(s.financeResolutionRequests.organizationId, adjustment.organizationId), eq(s.financeResolutionRequests.idempotencyKey, input.idempotencyKey)))
      .limit(1);
    if (byKey) {
      const same = byKey.billingAdjustmentId === adjustment.id
        && byKey.action === input.action
        && byKey.evidenceRef === input.evidenceRef.trim()
        && byKey.requestReason === input.reason.trim()
        && (byKey.providerObjectId || null) === providerObjectId;
      if (!same) throw new FinanceResolutionError(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used for a different finance resolution request.');
      return byKey;
    }
    const [alreadyPending] = await tx
      .select({ id: s.financeResolutionRequests.id })
      .from(s.financeResolutionRequests)
      .where(and(eq(s.financeResolutionRequests.billingAdjustmentId, adjustment.id), eq(s.financeResolutionRequests.status, 'pending')))
      .limit(1);
    if (alreadyPending) throw new FinanceResolutionError(409, 'RESOLUTION_ALREADY_PENDING', 'This adjustment already has a pending finance resolution request.');

    const [created] = await tx
      .insert(s.financeResolutionRequests)
      .values({
        id: `frr_${crypto.randomBytes(8).toString('hex')}`,
        organizationId: adjustment.organizationId,
        billingAdjustmentId: adjustment.id,
        action: input.action,
        status: 'pending',
        amountMinor: Number(adjustment.amountMinor),
        currency: adjustment.currency,
        providerObjectId,
        evidenceRef: input.evidenceRef.trim(),
        requestReason: input.reason.trim(),
        requestedByUserId: input.actorUserId,
        requestedByLabel: input.actorLabel,
        idempotencyKey: input.idempotencyKey,
      })
      .returning();
    return created;
  });
}

export interface DecideFinanceResolutionInput {
  requestId: string;
  decision: 'approve' | 'reject';
  note: string;
  actorUserId: string;
  actorLabel: string;
}

export async function decideFinanceResolution(input: DecideFinanceResolutionInput): Promise<{
  request: typeof s.financeResolutionRequests.$inferSelect;
  revokedAfterFullRecovery: boolean;
}> {
  let revoke: { organizationId: string; reason: string; reference: string } | null = null;
  const request = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(s.financeResolutionRequests).where(eq(s.financeResolutionRequests.id, input.requestId)).limit(1).for('update');
    if (!locked) throw new FinanceResolutionError(404, 'RESOLUTION_NOT_FOUND', 'Finance resolution request not found.');
    if (locked.status !== 'pending') throw new FinanceResolutionError(409, 'RESOLUTION_ALREADY_DECIDED', 'This finance resolution request has already been decided.');
    if (locked.requestedByUserId === input.actorUserId) {
      throw new FinanceResolutionError(403, 'SELF_APPROVAL_FORBIDDEN', 'A different platform administrator must decide this request.');
    }
    const decisionNote = input.note.trim();
    const decidedAt = new Date();
    if (input.decision === 'reject') {
      const [rejected] = await tx
        .update(s.financeResolutionRequests)
        .set({ status: 'rejected', decisionNote, decidedByUserId: input.actorUserId, decidedByLabel: input.actorLabel, decidedAt })
        .where(eq(s.financeResolutionRequests.id, locked.id))
        .returning();
      return rejected;
    }

    const [adjustment] = await tx.select().from(s.billingAdjustments).where(eq(s.billingAdjustments.id, locked.billingAdjustmentId)).limit(1).for('update');
    if (!adjustment || adjustment.kind !== 'refund' || adjustment.status !== 'pending' || !adjustment.gatewayResponse.startsWith('Provider refund outcome unknown')) {
      throw new FinanceResolutionError(409, 'ADJUSTMENT_CHANGED', 'The refund adjustment changed while this request was pending. Reject this request and reassess it.');
    }
    const evidence = `finance:${locked.id}:${locked.evidenceRef}`;
    if (locked.action === 'release_reservation') {
      await tx
        .update(s.billingAdjustments)
        .set({
          status: 'failed',
          gatewayResponse: `${adjustment.gatewayResponse} · Finance confirmed no provider refund (${evidence}); reservation released by ${input.actorLabel}.`,
          updatedAt: decidedAt,
        })
        .where(eq(s.billingAdjustments.id, adjustment.id));
    } else {
      const [invoice] = await tx
        .select()
        .from(s.invoices)
        .where(and(eq(s.invoices.organizationId, adjustment.organizationId), eq(s.invoices.paystackReference, adjustment.reference)))
        .limit(1);
      if (!invoice) throw new FinanceResolutionError(409, 'INVOICE_NOT_FOUND', 'No issued invoice is linked to this payment reference; finance cannot confirm the refund against it.');
      const providerObjectId = locked.providerObjectId || '';
      await tx
        .update(s.billingAdjustments)
        .set({
          status: 'processed',
          providerObjectId,
          gatewayResponse: `${adjustment.gatewayResponse} · Finance confirmed provider refund (${evidence}, object ${providerObjectId}) by ${input.actorLabel}.`,
          updatedAt: decidedAt,
        })
        .where(eq(s.billingAdjustments.id, adjustment.id));
      await issueCreditNoteInTransaction(tx, {
        invoiceId: invoice.id,
        amountMinor: Number(adjustment.amountMinor),
        reason: `Finance-verified refund: ${locked.requestReason}`,
        actor: input.actorUserId,
        sourceRef: `refund:${providerObjectId}`,
      });
      const recovered = await recoveredAmountForReference(adjustment.organizationId, adjustment.reference, tx);
      if (recovered >= Number(invoice.amountPaidMinor || invoice.amountMinor)) {
        revoke = {
          organizationId: adjustment.organizationId,
          reference: adjustment.reference,
          reason: `Finance confirmed full recovery for ${adjustment.reference}`,
        };
      }
    }
    const [approved] = await tx
      .update(s.financeResolutionRequests)
      .set({ status: 'approved', decisionNote, decidedByUserId: input.actorUserId, decidedByLabel: input.actorLabel, decidedAt })
      .where(eq(s.financeResolutionRequests.id, locked.id))
      .returning();
    return approved;
  });
  if (revoke) {
    const target = revoke as { organizationId: string; reason: string; reference: string };
    await revokeSubscriptionAfterFullRecovery(target.organizationId, target.reason, target.reference, input.actorLabel);
  }
  return { request, revokedAfterFullRecovery: Boolean(revoke) };
}
