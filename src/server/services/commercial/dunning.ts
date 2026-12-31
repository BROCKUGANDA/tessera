import crypto from 'node:crypto';
import { and, eq, lte } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { getPaymentProvider } from './paystackProvider.ts';

type DbLike = typeof db;

export function dunningScheduleDays(): number[] {
  const raw = (process.env['BILLING_DUNNING_SCHEDULE_DAYS'] || '1,3,5,7')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value >= 0);
  return raw.length > 0 ? raw : [1, 3, 5, 7];
}

export async function scheduleDunning(input: {
  organizationId: string;
  subscriptionId: string;
  invoiceId?: string | null;
  now?: Date;
}): Promise<number> {
  const now = input.now ?? new Date();
  const days = dunningScheduleDays();
  let created = 0;
  for (let index = 0; index < days.length; index += 1) {
    const scheduledAt = new Date(now.getTime() + days[index] * 86_400_000);
    const inserted = await db
      .insert(s.dunningAttempts)
      .values({
        id: `dun_${crypto.randomBytes(8).toString('hex')}`,
        organizationId: input.organizationId,
        subscriptionId: input.subscriptionId,
        invoiceId: input.invoiceId ?? null,
        attemptNo: index + 1,
        scheduledAt,
        status: 'scheduled',
      })
      .onConflictDoNothing()
      .returning({ id: s.dunningAttempts.id });
    if (inserted.length > 0) created += 1;
  }
  return created;
}

export async function processDunningAttempts(now: Date = new Date(), d: DbLike = db): Promise<number> {
  const due = await d
    .select()
    .from(s.dunningAttempts)
    .where(and(eq(s.dunningAttempts.status, 'scheduled'), lte(s.dunningAttempts.scheduledAt, now)));
  let processed = 0;
  for (const attempt of due) {
    // Recovery/expiry guard: attempts are scheduled while past_due, but the
    // subscription may since have recovered (active), been cancelled, or
    // expired (unpaid). Firing "payment recovery" reminders for those would
    // be wrong customer comms, so resolve stale attempts silently instead.
    // (transitionSubscription also resolves eagerly on past_due→active; this
    // guard covers direct-update recovery paths such as provider webhooks.)
    const [subscription] = await d
      .select({ status: s.subscriptions.status })
      .from(s.subscriptions)
      .where(eq(s.subscriptions.id, attempt.subscriptionId))
      .limit(1);
    if (!subscription || subscription.status !== 'past_due') {
      await d
        .update(s.dunningAttempts)
        .set({ status: 'resolved', executedAt: now, error: null })
        .where(eq(s.dunningAttempts.id, attempt.id));
      processed += 1;
      continue;
    }
    const provider = getPaymentProvider('paystack');
    let status = 'awaiting_customer';
    let error: string | null = null;
    try {
      if (provider.retryPayment) {
        const result = await provider.retryPayment({ invoiceId: attempt.invoiceId ?? '', reference: attempt.providerReference ?? '' });
        status = result.status;
        error = result.supported ? null : (result.message ?? null);
      }
    } catch (err) {
      status = 'failed';
      error = err instanceof Error ? err.message : 'Provider retry failed';
    }
    await d
      .update(s.dunningAttempts)
      .set({ status, executedAt: now, error })
      .where(eq(s.dunningAttempts.id, attempt.id));
    const admins = await d
      .select({ userId: s.organizationMembers.userId })
      .from(s.organizationMembers)
      .where(and(eq(s.organizationMembers.organizationId, attempt.organizationId), eq(s.organizationMembers.roleKey, 'org_admin'), eq(s.organizationMembers.status, 'active')));
    for (const admin of admins) {
      await d
        .insert(s.notifications)
        .values({
          id: `not_${crypto.randomBytes(8).toString('hex')}`,
          organizationId: attempt.organizationId,
          userId: admin.userId,
          kind: 'billing',
          title: 'Payment recovery reminder',
          body: 'Your latest payment could not be completed. Update your payment method to keep your Tessera workflows running. Your workspace remains available during the recovery period.',
          actionUrl: '/org/billing',
          read: false,
          isDemo: false,
        })
        .catch(() => undefined);
    }
    processed += 1;
  }
  return processed;
}
