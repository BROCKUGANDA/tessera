import type { Router } from 'express';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { createSafeRouter } from '../middleware/safeRouter.ts';

const idParam = z.string().min(1, 'Invalid identifier.').max(256, 'Invalid identifier.').refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Invalid identifier.');

export function createCollaborationRouter(): Router {
  const r = createSafeRouter();

  r.get('/collab/notes', async (req: AuthedRequest, res) => {
    const userId = req.actor!.userId;
    const rows = await db.select().from(s.relationshipNotes).where(eq(s.relationshipNotes.ownerUserId, userId)).orderBy(desc(s.relationshipNotes.createdAt)).limit(50);
    res.json({ notes: rows });
  });

  r.post('/collab/notes', async (req: AuthedRequest, res) => {
    const schema = z.object({
      relationshipId: z.string().min(1),
      content: z.string().min(1).max(4000),
      interactionType: z.enum(['meeting', 'call', 'email', 'dinner', 'intro', 'note']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    const [rel] = await db
      .select({ id: s.relationships.id })
      .from(s.relationships)
      .where(
        and(
          eq(s.relationships.id, parsed.data.relationshipId),
          eq(s.relationships.organizationId, req.actor!.organizationId),
        ),
      )
      .limit(1);
    if (!rel) return res.status(404).json({ error: 'Relationship not found.' });
    const id = `note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await db.insert(s.relationshipNotes).values({
      id, organizationId: req.actor!.organizationId, ownerUserId: req.actor!.userId,
      relationshipId: rel.id, content: parsed.data.content,
      interactionType: parsed.data.interactionType || 'note',
    });
    res.status(201).json({ ok: true, id });
  });

  r.delete('/collab/notes/:id', async (req: AuthedRequest, res) => {
    const paramsSchema = z.object({ id: idParam });
    const parsedParams = paramsSchema.safeParse(req.params);
    if (!parsedParams.success) {
      res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid note.') });
      return;
    }
    await db.delete(s.relationshipNotes).where(and(
      eq(s.relationshipNotes.id, parsedParams.data.id),
      eq(s.relationshipNotes.ownerUserId, req.actor!.userId),
      eq(s.relationshipNotes.organizationId, req.actor!.organizationId),
    ));
    res.json({ ok: true });
  });

  r.get('/collab/notifications', async (req: AuthedRequest, res) => {
    const userId = req.actor!.userId;
    const rows = await db.select().from(s.notifications).where(eq(s.notifications.userId, userId)).orderBy(desc(s.notifications.createdAt)).limit(50);
    res.json({ notifications: rows });
  });

  r.post('/collab/notifications/read', async (req: AuthedRequest, res) => {
    const schema = z.object({ ids: z.array(z.string()).min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    for (const id of parsed.data.ids) {
      await db
        .update(s.notifications)
        .set({ read: true })
        .where(
          and(
            eq(s.notifications.id, id),
            eq(s.notifications.userId, req.actor!.userId),
            eq(s.notifications.organizationId, req.actor!.organizationId),
          ),
        );
    }
    res.json({ ok: true });
  });

  return r;
}