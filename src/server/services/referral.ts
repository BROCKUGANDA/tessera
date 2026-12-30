import { eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { emitWebhookEvent } from './webhookDispatcher.ts';

function normalizeRefCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase().slice(0, 40);
  return code.length >= 2 ? code : null;
}

export async function creditReferralSignup(rawRef: unknown, referredOrganizationId?: string): Promise<void> {
  const code = normalizeRefCode(rawRef);
  if (!code) return;
  try {
    const [link] = await db
      .select({ id: s.referralLinks.id, organizationId: s.referralLinks.organizationId, ownerUserId: s.referralLinks.ownerUserId, isDemo: s.referralLinks.isDemo })
      .from(s.referralLinks)
      .where(eq(s.referralLinks.code, code))
      .limit(1);
    if (!link || link.isDemo) return;
    await db
      .update(s.referralLinks)
      .set({ signups: sql`${s.referralLinks.signups} + 1` })
      .where(eq(s.referralLinks.id, link.id));
    await db.insert(s.referralEvents).values({
      id: `refev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      organizationId: link.organizationId,
      referredOrganizationId: referredOrganizationId ?? null,
      eventType: 'signup',
      metadata: { referralCode: code },
    }).catch(() => undefined);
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
