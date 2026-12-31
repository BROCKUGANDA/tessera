import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { eq } from 'drizzle-orm';
import { emitWebhookEvent } from './webhookDispatcher.ts';

const NOTIFICATION_KINDS = new Set(['info', 'success', 'warning', 'error', 'billing', 'security', 'agent']);

export async function pushNotification(userId: string, organizationId: string, title: string, body: string, kind = 'info', dbInstance?: typeof db): Promise<void> {
  const id = `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const d = dbInstance ?? db;
  // R3-F-16: clamp user-facing notification payloads to bounded text and a known kind.
  const safeTitle = String(title ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 160) || 'Notification';
  const safeBody = String(body ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').trim().slice(0, 2000);
  const safeKind = NOTIFICATION_KINDS.has(String(kind)) ? String(kind) : 'info';
  await d.insert(s.notifications).values({ id, userId, organizationId, title: safeTitle, body: safeBody, kind: safeKind } as any);
  if (organizationId) {
    void emitWebhookEvent(organizationId, 'notification.created', { kind: safeKind, title: safeTitle, body: safeBody }).catch(() => undefined);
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