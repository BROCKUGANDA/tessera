import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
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
  const [existing] = await db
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
  if (existing) return existing;
  const [event] = await db
    .insert(s.referralEvents)
    .values({
      id: `refev_partner_${input.partner.id}_${crypto.randomBytes(4).toString('hex')}`,
      organizationId: input.partner.organizationId ?? null,
      partnerId: input.partner.id,
      referredOrganizationId: input.referredOrganizationId,
      eventType: 'signup',
      metadata: { referralCode: input.code.toUpperCase() },
    })
    .returning();
  return event ?? null;
}

export async function accruePartnerCommissionForInvoice(input: {
  invoiceId: string;
  organizationId: string;
}): Promise<typeof s.partnerCommissions.$inferSelect | null> {
  const [invoice] = await db
    .select()
    .from(s.invoices)
    .where(and(eq(s.invoices.id, input.invoiceId), eq(s.invoices.organizationId, input.organizationId)))
    .limit(1);
  if (!invoice || invoice.isDemo) return null;
  const [referral] = await db
    .select({ partnerId: s.referralEvents.partnerId })
    .from(s.referralEvents)
    .where(and(eq(s.referralEvents.referredOrganizationId, input.organizationId), eq(s.referralEvents.eventType, 'signup')))
    .orderBy(desc(s.referralEvents.occurredAt))
    .limit(1);
  if (!referral?.partnerId) return null;
  const [partner] = await db
    .select()
    .from(s.partnerAccounts)
    .where(and(eq(s.partnerAccounts.id, referral.partnerId), eq(s.partnerAccounts.status, 'active')))
    .limit(1);
  if (!partner || partner.commissionPercent <= 0) return null;
  const [existing] = await db
    .select()
    .from(s.partnerCommissions)
    .where(and(eq(s.partnerCommissions.invoiceId, invoice.id), eq(s.partnerCommissions.partnerId, partner.id)))
    .limit(1);
  if (existing) return existing;
  const [commission] = await db
    .insert(s.partnerCommissions)
    .values({
      id: `pcm_${crypto.randomBytes(6).toString('hex')}`,
      partnerId: partner.id,
      organizationId: input.organizationId,
      invoiceId: invoice.id,
      amountMinor: Math.round((Number(invoice.amountPaidMinor || invoice.amountMinor) * partner.commissionPercent) / 100),
      currency: invoice.currency,
      status: 'accrued',
    })
    .returning();
  return commission ?? null;
}
