import crypto from 'node:crypto';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';

export async function resolvePartnerByCode(code: string): Promise<typeof s.partnerAccounts.$inferSelect | null> {
  const cleaned = code.trim().toUpperCase().slice(0, 80);
  if (!cleaned) return null;
  const [partner] = await db
    .select()
    .from(s.partnerAccounts)
    .where(and(eq(s.partnerAccounts.referralCode, cleaned), eq(s.partnerAccounts.status, 'active')))
    .limit(1);
  return partner ?? null;
}

export async function recordPartnerReferral(input: {
  partner: typeof s.partnerAccounts.$inferSelect;
  referredOrganizationId: string;
  code: string;
}): Promise<typeof s.referralEvents.$inferSelect | null> {
  return db.transaction(async (tx) => {
    // Serialize attribution per referred organization. The forward migration
    // also adds a unique signup-attribution index; this lock keeps concurrent
    // partners from racing each other before that index reports a conflict.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`partner-referral:${input.referredOrganizationId}`}))`);
    // Partners must not earn commission on their own workspace.
    if (input.partner.organizationId && input.partner.organizationId === input.referredOrganizationId) return null;
    // First-touch attribution: if the workspace already has ANY signup referral
    // (partner code or personal link), a later partner code must not overwrite
    // or stack on it. Only the same partner is idempotent.
    const [existing] = await tx
      .select()
      .from(s.referralEvents)
      .where(and(eq(s.referralEvents.referredOrganizationId, input.referredOrganizationId), eq(s.referralEvents.eventType, 'signup')))
      .orderBy(asc(s.referralEvents.occurredAt))
      .limit(1);
    if (existing) return existing.partnerId === input.partner.id ? existing : null;
    const [event] = await tx
      .insert(s.referralEvents)
      .values({
        id: `refev_partner_${input.partner.id}_${crypto.randomBytes(4).toString('hex')}`,
        organizationId: input.partner.organizationId ?? null,
        partnerId: input.partner.id,
        referredOrganizationId: input.referredOrganizationId,
        eventType: 'signup',
        metadata: { referralCode: input.code.toUpperCase() },
      })
      .onConflictDoNothing()
      .returning();
    if (event) return event;
    const [after] = await tx
      .select()
      .from(s.referralEvents)
      .where(
        and(
          eq(s.referralEvents.partnerId, input.partner.id),
          eq(s.referralEvents.referredOrganizationId, input.referredOrganizationId),
          eq(s.referralEvents.eventType, 'signup'),
        ),
      )
      .limit(1);
    return after ?? null;
  });
}

export async function accruePartnerCommissionForInvoice(input: {
  invoiceId: string;
  organizationId: string;
}): Promise<typeof s.partnerCommissions.$inferSelect | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`partner-commission:${input.invoiceId}`}))`);
    const [invoice] = await tx
      .select()
      .from(s.invoices)
      .where(and(eq(s.invoices.id, input.invoiceId), eq(s.invoices.organizationId, input.organizationId)))
      .limit(1);
    if (!invoice || invoice.isDemo || invoice.status !== 'paid') return null;
    // First-touch attribution: earliest partner signup event wins.
    const [referral] = await tx
      .select({ partnerId: s.referralEvents.partnerId })
      .from(s.referralEvents)
      .where(and(eq(s.referralEvents.referredOrganizationId, input.organizationId), eq(s.referralEvents.eventType, 'signup'), isNotNull(s.referralEvents.partnerId)))
      .orderBy(asc(s.referralEvents.occurredAt))
      .limit(1);
    if (!referral?.partnerId) return null;
    const [partner] = await tx
      .select()
      .from(s.partnerAccounts)
      .where(and(eq(s.partnerAccounts.id, referral.partnerId), eq(s.partnerAccounts.status, 'active')))
      .limit(1);
    if (!partner || partner.commissionPercent <= 0) return null;
    // Never accrue commission on a partner's own workspace (legacy rows may
    // still carry a self-referral signup event from before the guard).
    if (partner.organizationId && partner.organizationId === input.organizationId) return null;
    const paidMinor = Number(invoice.amountPaidMinor || invoice.amountMinor);
    if (paidMinor <= 0) return null;
    const [existing] = await tx
      .select()
      .from(s.partnerCommissions)
      .where(and(eq(s.partnerCommissions.invoiceId, invoice.id), eq(s.partnerCommissions.partnerId, partner.id)))
      .limit(1);
    if (existing) return existing;
    const [commission] = await tx
      .insert(s.partnerCommissions)
      .values({
        id: `pcm_${crypto.randomBytes(6).toString('hex')}`,
        partnerId: partner.id,
        organizationId: input.organizationId,
        invoiceId: invoice.id,
        amountMinor: Math.round((paidMinor * partner.commissionPercent) / 100),
        currency: invoice.currency,
        status: 'accrued',
      })
      .onConflictDoNothing()
      .returning();
    if (commission) return commission;
    const [after] = await tx
      .select()
      .from(s.partnerCommissions)
      .where(and(eq(s.partnerCommissions.invoiceId, invoice.id), eq(s.partnerCommissions.partnerId, partner.id)))
      .limit(1);
    return after ?? null;
  });
}
