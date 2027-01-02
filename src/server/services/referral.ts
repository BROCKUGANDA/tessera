import { and, eq, sql } from 'drizzle-orm';
import { db, withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { emitWebhookEvent } from './webhookDispatcher.ts';
import { recordPartnerReferral, resolvePartnerByCode } from './commercial/partners.ts';

function normalizeRefCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase().slice(0, 40);
  return code.length >= 2 ? code : null;
}

async function creditReferralSignupScoped(rawRef: unknown, referredOrganizationId?: string): Promise<void> {
  const code = normalizeRefCode(rawRef);
  if (!code) return;
  try {
    const [link] = await db
      .select({ id: s.referralLinks.id, organizationId: s.referralLinks.organizationId, ownerUserId: s.referralLinks.ownerUserId, isDemo: s.referralLinks.isDemo })
      .from(s.referralLinks)
      .where(eq(s.referralLinks.code, code))
      .limit(1);
    if (!link) {
      const partner = await resolvePartnerByCode(code);
      if (partner && referredOrganizationId) {
        await recordPartnerReferral({ partner, referredOrganizationId, code });
      }
      return;
    }
    if (link.isDemo) return;
    if (referredOrganizationId) {
      const [existing] = await db
        .select({ id: s.referralEvents.id })
        .from(s.referralEvents)
        .where(and(eq(s.referralEvents.referredOrganizationId, referredOrganizationId), eq(s.referralEvents.eventType, 'signup')))
        .limit(1);
      if (existing) return;
    }
    const eventId = referredOrganizationId ? `refev_signup_${referredOrganizationId}` : `refev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const credited = await db.transaction(async (tx) => {
      const [event] = await tx
        .insert(s.referralEvents)
        .values({
          id: eventId,
          organizationId: link.organizationId,
          referredOrganizationId: referredOrganizationId ?? null,
          eventType: 'signup',
          metadata: { referralCode: code },
        })
        .onConflictDoNothing()
        .returning({ id: s.referralEvents.id });
      if (!event) return false;
      await tx
        .update(s.referralLinks)
        .set({ signups: sql`${s.referralLinks.signups} + 1` })
        .where(eq(s.referralLinks.id, link.id));
      return true;
    });
    if (!credited) return;
    await db
      .insert(s.notifications)
      .values({
        id: `not_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        organizationId: link.organizationId,
        userId: link.ownerUserId,
        kind: 'system',
        title: 'Referral signup',
        body: 'Someone joined Tessera through your referral link.',
        actionUrl: '/app/referrals',
        read: false,
        isDemo: false,
      })
      .catch((e) => console.error('Referral owner notification insert failed:', e instanceof Error ? e.message : e));
    void emitWebhookEvent(link.organizationId, 'notification.created', { kind: 'system', title: 'Referral signup', body: 'Someone joined Tessera through your referral link.' }).catch(() => undefined);
  } catch (err) {
    console.error('Referral signup credit failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * Cross-org referral attribution runs on the admin connection: the referrer's
 * referral_links/referral_events/notifications rows belong to another tenant and
 * stay RLS-hidden under the signup request's own-org tenant GUC, so scoping them
 * tenant-scoped silently loses the credit (fail-closed availability bug).
 */
export async function creditReferralSignup(rawRef: unknown, referredOrganizationId?: string): Promise<void> {
  try {
    await withSystemDb(() => creditReferralSignupScoped(rawRef, referredOrganizationId));
  } catch (err) {
    console.error('Referral signup credit failed:', err instanceof Error ? err.message : err);
  }
}
