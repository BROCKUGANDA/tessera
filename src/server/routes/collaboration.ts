import { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { requireAuth, type AuthedRequest } from '../middleware/auth.ts';

export function createCollaborationRouter(): Router {
  const r = Router();

  r.get('/collab/notes', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.actor!.userId;
    const rows = await db.select().from(s.relationshipNotes).where(eq(s.relationshipNotes.ownerUserId, userId)).orderBy(desc(s.relationshipNotes.createdAt)).limit(50);
    res.json({ notes: rows });
  });

  r.post('/collab/notes', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({ relationshipId: z.string(), content: z.string().min(1), interactionType: z.string().optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid payload' });
    const id = `note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await db.insert(s.relationshipNotes).values({
      id, organizationId: req.actor!.organizationId, ownerUserId: req.actor!.userId,
      relationshipId: parsed.data.relationshipId, content: parsed.data.content,
      interactionType: parsed.data.interactionType || 'note',
    });
    res.status(201).json({ ok: true, id });
  });

  r.delete('/collab/notes/:id', requireAuth, async (req: AuthedRequest, res) => {
    await db.delete(s.relationshipNotes).where(and(eq(s.relationshipNotes.id, req.params.id), eq(s.relationshipNotes.ownerUserId, req.actor!.userId)));
    res.json({ ok: true });
  });

  r.get('/collab/notifications', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.actor!.userId;
    const rows = await db.select().from(s.notifications).where(eq(s.notifications.userId, userId)).orderBy(desc(s.notifications.createdAt)).limit(50);
    res.json({ notifications: rows });
  });

  r.post('/collab/notifications/read', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({ ids: z.array(z.string()).min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid payload' });
    for (const id of parsed.data.ids) {
      await db.update(s.notifications).set({ read: true }).where(eq(s.notifications.id, id));
    }
    res.json({ ok: true });
  });

  return r;
}