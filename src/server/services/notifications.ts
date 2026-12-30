import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { eq } from 'drizzle-orm';
import { emitWebhookEvent } from './webhookDispatcher.ts';

export async function pushNotification(userId: string, organizationId: string, title: string, body: string, kind = 'info', dbInstance?: typeof db): Promise<void> {
  const id = `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const d = dbInstance ?? db;
  await d.insert(s.notifications).values({ id, userId, organizationId, title, body, kind } as any);
  if (organizationId) {
    void emitWebhookEvent(organizationId, 'notification.created', { kind, title, body }).catch(() => undefined);
  }
}

export async function unreadCount(userId: string): Promise<number> {
  const rows = await db
    .select({ read: s.notifications.read })
    .from(s.notifications)
    .where(eq(s.notifications.userId, userId));
  return rows.filter((n) => !n.read).length;
}

export async function markAllRead(userId: string): Promise<void> {
  await db.update(s.notifications).set({ read: true }).where(eq(s.notifications.userId, userId));
}