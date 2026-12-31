import crypto from 'node:crypto';
import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { computeRelationshipHealth, generateIcsCalendar } from '../../domain/billingAndTools.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { consumeUsage, featureGate, usageGate } from '../services/entitlements.ts';
import {
  AiUnavailableError,
  draftMessageWithAi,
  generateMeetingPrepWithAi,
} from '../services/ai.ts';

const idParam = z.string().min(1, 'Invalid identifier.').max(256, 'Invalid identifier.').refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Invalid identifier.');

export function createWorkspaceRouter(): Router {
  const router = createSafeRouter();

  // --- GLOBAL SCOPED SEARCH ---
  router.get('/search', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const querySchema = z.object({ q: z.string().optional().default('') });
      const parsedQuery = querySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: firstFieldMessage(parsedQuery.error, 'Invalid search.') });
        return;
      }
      const q = parsedQuery.data.q.trim().toLowerCase();
      if (q.length < 2) {
        res.json({ intents: [], people: [], introductions: [], opportunities: [], templates: [] });
        return;
      }
      const [intentRows, peopleRows, introRows, oppRows, tplRows] = await Promise.all([
        db.select({ id: s.intents.id, title: s.intents.title, category: s.intents.category, status: s.intents.status }).from(s.intents).where(eq(s.intents.organizationId, actor.organizationId)),
        db.select({ id: s.people.id, fullName: s.people.fullName, title: s.people.title, industry: s.people.industry, visibilityScope: s.people.visibilityScope, ownerUserId: s.people.ownerUserId }).from(s.people).where(eq(s.people.organizationId, actor.organizationId)),
        db.select({ id: s.introductionProposals.id, title: s.introductionProposals.title, anonymizedHeadline: s.introductionProposals.anonymizedHeadline, state: s.introductionProposals.state }).from(s.introductionProposals).where(eq(s.introductionProposals.organizationId, actor.organizationId)),
        db.select({ id: s.opportunities.id, title: s.opportunities.title, stage: s.opportunities.stage, counterpartyLabel: s.opportunities.counterpartyLabel }).from(s.opportunities).where(eq(s.opportunities.organizationId, actor.organizationId)),
        db.select({ id: s.introTemplates.id, title: s.introTemplates.title, category: s.introTemplates.category }).from(s.introTemplates).where(eq(s.introTemplates.organizationId, actor.organizationId)),
      ]);

      res.json({
        intents: intentRows.filter((i) => i.title.toLowerCase().includes(q) || i.category.toLowerCase().includes(q)).slice(0, 5),
        people: peopleRows
          .filter((p) => (p.visibilityScope !== 'private_agent' && p.visibilityScope !== 'never_match') || p.ownerUserId === actor.userId)
          .filter((p) => p.fullName.toLowerCase().includes(q) || p.title.toLowerCase().includes(q) || p.industry.toLowerCase().includes(q))
          .map(({ id, fullName, title, industry }) => ({ id, fullName, title, industry }))
          .slice(0, 5),
        introductions: introRows.filter((i) => i.title.toLowerCase().includes(q) || i.anonymizedHeadline.toLowerCase().includes(q)).slice(0, 5),
        opportunities: oppRows.filter((o) => o.title.toLowerCase().includes(q) || o.counterpartyLabel.toLowerCase().includes(q)).slice(0, 5),
        templates: tplRows.filter((t) => t.title.toLowerCase().includes(q) || t.category.toLowerCase().includes(q)).slice(0, 5),
      });
    } catch {
      res.status(500).json({ error: 'Search unavailable.' });
    }
  });

  // --- TEMPLATES & PLAYBOOKS ---
  router.get('/templates', async (req: AuthedRequest, res) => {
    try {
      const rows = await db
        .select()
        .from(s.introTemplates)
        .where(eq(s.introTemplates.organizationId, req.actor!.organizationId))
        .orderBy(desc(s.introTemplates.isFavorite), desc(s.introTemplates.updatedAt));
      res.json({ templates: rows });
    } catch {
      res.status(500).json({ error: 'Unable to load templates.' });
    }
  });

  router.post('/templates', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        title: z.string().min(2).max(160),
        category: z.enum(['double_opt_in', 'connector_ask', 'follow_up', 'meeting_agenda', 'decline_note']).default('double_opt_in'),
        subject: z.string().max(200).optional().default(''),
        body: z.string().min(10).max(4000),
        isShared: z.boolean().optional().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid template.') });
        return;
      }
      const [created] = await db
        .insert(s.introTemplates)
        .values({
          id: `tpl_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          ...parsed.data,
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ template: created });
    } catch {
      res.status(500).json({ error: 'Unable to create template.' });
    }
  });

  router.patch('/templates/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid template.') });
        return;
      }
      const schema = z.object({
        title: z.string().min(2).max(160).optional(),
        category: z.enum(['double_opt_in', 'connector_ask', 'follow_up', 'meeting_agenda', 'decline_note']).optional(),
        subject: z.string().max(200).optional(),
        body: z.string().min(10).max(4000).optional(),
        isFavorite: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid update.') });
        return;
      }
      const [updated] = await db
        .update(s.introTemplates)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(and(eq(s.introTemplates.id, parsedParams.data.id), eq(s.introTemplates.organizationId, actor.organizationId)))
        .returning();
      if (!updated) { res.status(404).json({ error: 'Template not found.' }); return; }
      res.json({ template: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update template.' });
    }
  });

  router.post('/templates/:id/duplicate', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid template.') });
        return;
      }
      const [orig] = await db
        .select()
        .from(s.introTemplates)
        .where(and(eq(s.introTemplates.id, parsedParams.data.id), eq(s.introTemplates.organizationId, actor.organizationId)));
      if (!orig) {
        res.status(404).json({ error: 'Template not found.' });
        return;
      }
      const [copy] = await db
        .insert(s.introTemplates)
        .values({
          id: `tpl_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          title: `${orig.title} (Copy)`,
          category: orig.category,
          subject: orig.subject,
          body: orig.body,
          isShared: orig.isShared,
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ template: copy });
    } catch {
      res.status(500).json({ error: 'Unable to duplicate template.' });
    }
  });

  router.delete('/templates/:id', async (req: AuthedRequest, res) => {
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid template.') });
        return;
      }
      const deleted = await db
        .delete(s.introTemplates)
        .where(and(eq(s.introTemplates.id, parsedParams.data.id), eq(s.introTemplates.organizationId, req.actor!.organizationId)))
        .returning({ id: s.introTemplates.id });
      if (deleted.length === 0) { res.status(404).json({ error: 'Template not found.' }); return; }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete template.' });
    }
  });

  // --- MEETINGS & .ICS EXPORT ---
  router.get('/meetings', async (req: AuthedRequest, res) => {
    try {
      const rows = await db
        .select()
        .from(s.meetings)
        .where(eq(s.meetings.organizationId, req.actor!.organizationId))
        .orderBy(desc(s.meetings.scheduledAt));
      res.json({ meetings: rows });
    } catch {
      res.status(500).json({ error: 'Unable to load meetings.' });
    }
  });

  router.post('/meetings', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        title: z.string().min(3).max(160),
        attendeeLabel: z.string().min(2).max(160),
        scheduledAt: z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Invalid date/time.'),
        durationMinutes: z.number().int().min(15).max(180).default(30),
        timezone: z.string().max(60).default('UTC'),
        locationOrLink: z.string().max(240).optional().default('Private video room'),
        agenda: z.string().max(2000).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid date/time.') });
        return;
      }
      const when = new Date(parsed.data.scheduledAt);
      const [created] = await db
        .insert(s.meetings)
        .values({
          id: `mtg_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          ownerUserId: actor.userId,
          title: parsed.data.title,
          attendeeLabel: parsed.data.attendeeLabel,
          scheduledAt: when,
          durationMinutes: parsed.data.durationMinutes,
          timezone: parsed.data.timezone,
          locationOrLink: parsed.data.locationOrLink,
          agenda: parsed.data.agenda,
          status: 'proposed',
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ meeting: created });
    } catch {
      res.status(500).json({ error: 'Unable to schedule meeting.' });
    }
  });

  router.patch('/meetings/:id', async (req: AuthedRequest, res) => {
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid meeting.') });
        return;
      }
      const schema = z.object({
        status: z.enum(['proposed', 'confirmed', 'completed', 'cancelled']).optional(),
        agenda: z.string().max(2000).optional(),
        locationOrLink: z.string().max(240).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid update.') });
        return;
      }
      const [updated] = await db
        .update(s.meetings)
        .set(parsed.data)
        .where(and(eq(s.meetings.id, parsedParams.data.id), eq(s.meetings.organizationId, req.actor!.organizationId)))
        .returning();
      if (!updated) { res.status(404).json({ error: 'Meeting not found.' }); return; }
      res.json({ meeting: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update meeting.' });
    }
  });

  router.delete('/meetings/:id', async (req: AuthedRequest, res) => {
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid meeting.') });
        return;
      }
      const deleted = await db
        .delete(s.meetings)
        .where(and(eq(s.meetings.id, parsedParams.data.id), eq(s.meetings.organizationId, req.actor!.organizationId)))
        .returning({ id: s.meetings.id });
      if (deleted.length === 0) { res.status(404).json({ error: 'Meeting not found.' }); return; }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete meeting.' });
    }
  });

  router.get('/meetings/:id/ics', async (req: AuthedRequest, res) => {
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid meeting.') });
        return;
      }
      const [mtg] = await db
        .select()
        .from(s.meetings)
        .where(and(eq(s.meetings.id, parsedParams.data.id), eq(s.meetings.organizationId, req.actor!.organizationId)));
      if (!mtg) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      const ics = generateIcsCalendar({
        id: mtg.id,
        title: mtg.title,
        startsAt: mtg.scheduledAt,
        durationMinutes: mtg.durationMinutes,
        location: mtg.locationOrLink,
        description: `With: ${mtg.attendeeLabel}\n${mtg.agenda}`,
      });
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="tessera-meeting-${mtg.id}.ics"`);
      res.send(ics);
    } catch {
      res.status(500).json({ error: 'Unable to export calendar invite.' });
    }
  });

  // --- FOLLOW-UP TASKS ---
  router.get('/tasks', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const rows = await db
        .select()
        .from(s.followUpTasks)
        .where(and(eq(s.followUpTasks.organizationId, actor.organizationId), eq(s.followUpTasks.ownerUserId, actor.userId)))
        .orderBy(desc(s.followUpTasks.createdAt));
      res.json({ tasks: rows });
    } catch {
      res.status(500).json({ error: 'Unable to load tasks.' });
    }
  });

  router.post('/tasks', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        title: z.string().min(2).max(200),
        notes: z.string().max(1500).optional().default(''),
        priority: z.enum(['high', 'medium', 'low']).default('medium'),
        dueAt: z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Invalid due date.').nullable().optional(),
        linkedLabel: z.string().max(160).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid task.') });
        return;
      }
      const [created] = await db
        .insert(s.followUpTasks)
        .values({
          id: `ftsk_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          ownerUserId: actor.userId,
          title: parsed.data.title,
          notes: parsed.data.notes,
          priority: parsed.data.priority,
          dueAt: parsed.data.dueAt ? new Date(parsed.data.dueAt) : null,
          linkedLabel: parsed.data.linkedLabel || null,
          status: 'open',
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ task: created });
    } catch {
      res.status(500).json({ error: 'Unable to create task.' });
    }
  });

  router.patch('/tasks/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid task.') });
        return;
      }
      const schema = z.object({
        status: z.enum(['open', 'done']).optional(),
        priority: z.enum(['high', 'medium', 'low']).optional(),
        title: z.string().min(2).max(200).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid update.') });
        return;
      }
      const [updated] = await db
        .update(s.followUpTasks)
        .set(parsed.data)
        .where(
          and(
            eq(s.followUpTasks.id, parsedParams.data.id),
            eq(s.followUpTasks.organizationId, actor.organizationId),
            eq(s.followUpTasks.ownerUserId, actor.userId),
          ),
        )
        .returning();
      if (!updated) { res.status(404).json({ error: 'Task not found.' }); return; }
      res.json({ task: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update task.' });
    }
  });

  router.delete('/tasks/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid task.') });
        return;
      }
      const deleted = await db
        .delete(s.followUpTasks)
        .where(
          and(
            eq(s.followUpTasks.id, parsedParams.data.id),
            eq(s.followUpTasks.organizationId, actor.organizationId),
            eq(s.followUpTasks.ownerUserId, actor.userId),
          ),
        )
        .returning({ id: s.followUpTasks.id });
      if (deleted.length === 0) { res.status(404).json({ error: 'Task not found.' }); return; }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete task.' });
    }
  });

  // --- PRIVATE RELATIONSHIP NOTES & HEALTH ---
  router.get('/relationships/health', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [rels, notes] = await Promise.all([
        db.select().from(s.relationships).where(eq(s.relationships.organizationId, actor.organizationId)),
        db.select().from(s.relationshipNotes).where(eq(s.relationshipNotes.ownerUserId, actor.userId)),
      ]);
      const noteCounts = new Map<string, number>();
      const cutoff = Date.now() - 30 * 86_400_000;
      for (const n of notes) {
        if (n.occurredAt.getTime() >= cutoff) {
          noteCounts.set(n.relationshipId, (noteCounts.get(n.relationshipId) ?? 0) + 1);
        }
      }
      const health: Record<string, { score: number; band: string; notesCount: number }> = {};
      for (const r of rels) {
        const days = Math.max(0, (Date.now() - r.lastConfirmedAt.getTime()) / 86_400_000);
        const h = computeRelationshipHealth({
          strength: r.strength > 1 ? r.strength / 100 : r.strength,
          daysSinceLastConfirmed: days,
          recentNotesCount: noteCounts.get(r.id) ?? 0,
          status: r.status,
        });
        health[r.id] = { ...h, notesCount: noteCounts.get(r.id) ?? 0 };
      }
      res.json({ health });
    } catch {
      res.status(500).json({ error: 'Unable to compute relationship health.' });
    }
  });

  router.get('/relationships/:id/notes', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid note.') });
        return;
      }
      const rows = await db
        .select()
        .from(s.relationshipNotes)
        .where(
          and(
            eq(s.relationshipNotes.relationshipId, parsedParams.data.id),
            eq(s.relationshipNotes.ownerUserId, actor.userId),
            eq(s.relationshipNotes.organizationId, actor.organizationId),
          ),
        )
        .orderBy(desc(s.relationshipNotes.occurredAt));
      res.json({ notes: rows });
    } catch {
      res.status(500).json({ error: 'Unable to load private notes.' });
    }
  });

  router.post('/relationships/:id/notes', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid note.') });
        return;
      }
      const schema = z.object({
        interactionType: z.enum(['meeting', 'call', 'email', 'dinner', 'intro', 'note']).default('note'),
        content: z.string().min(2).max(2000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide note text.') });
        return;
      }
      const [created] = await db
        .insert(s.relationshipNotes)
        .values({
          id: `rnot_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          ownerUserId: actor.userId,
          relationshipId: parsedParams.data.id,
          ...parsed.data,
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ note: created });
    } catch {
      res.status(500).json({ error: 'Unable to save note.' });
    }
  });

  router.delete('/relationships/notes/:noteId', async (req: AuthedRequest, res) => {
    try {
      const paramsSchema = z.object({ noteId: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid note.') });
        return;
      }
      await db
        .delete(s.relationshipNotes)
        .where(and(eq(s.relationshipNotes.id, parsedParams.data.noteId), eq(s.relationshipNotes.ownerUserId, req.actor!.userId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete note.' });
    }
  });

  // --- CURATED SALONS / EVENTS ---
  router.get('/events', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'curatedSalonsReferrals'))) return;
      const events = await db
        .select()
        .from(s.salonEvents)
        .where(eq(s.salonEvents.organizationId, actor.organizationId))
        .orderBy(desc(s.salonEvents.startsAt));
      const eventIds = events.map((e) => e.id);
      const rsvps =
        eventIds.length > 0
          ? await db.select().from(s.salonEventRsvps).where(inArray(s.salonEventRsvps.eventId, eventIds))
          : [];
      const myRsvpMap = new Map(rsvps.filter((r) => r.userId === actor.userId).map((r) => [r.eventId, r]));
      const attendingCounts = new Map<string, number>();
      for (const r of rsvps) {
        if (r.status === 'attending') attendingCounts.set(r.eventId, (attendingCounts.get(r.eventId) ?? 0) + 1);
      }
      res.json({
        events: events.map((e) => ({
          ...e,
          myRsvp: myRsvpMap.get(e.id) ?? null,
          attendingCount: attendingCounts.get(e.id) ?? 0,
        })),
      });
    } catch {
      res.status(500).json({ error: 'Unable to load salon events.' });
    }
  });

  router.post('/events', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'curatedSalonsReferrals'))) return;
      const schema = z.object({
        title: z.string().min(3).max(160),
        description: z.string().min(10).max(2000),
        format: z.enum(['dinner', 'roundtable', 'summit', 'virtual']).default('roundtable'),
        location: z.string().min(2).max(160),
        startsAt: z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Invalid date/time.'),
        capacity: z.number().int().min(4).max(500).default(16),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid event.') });
        return;
      }
      const [created] = await db
        .insert(s.salonEvents)
        .values({
          id: `evt_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          hostUserId: actor.userId,
          ...parsed.data,
          startsAt: new Date(parsed.data.startsAt),
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ event: created });
    } catch {
      res.status(500).json({ error: 'Unable to create event.' });
    }
  });

  router.post('/events/:id/rsvp', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'curatedSalonsReferrals'))) return;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid RSVP.') });
        return;
      }
      const eventId = parsedParams.data.id;
      const schema = z.object({
        status: z.enum(['attending', 'interested', 'declined']),
        openToBlindMatch: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid RSVP.') });
        return;
      }
      const [existing] = await db
        .select()
        .from(s.salonEventRsvps)
        .where(and(eq(s.salonEventRsvps.eventId, eventId), eq(s.salonEventRsvps.userId, actor.userId)));
      let saved;
      if (existing) {
        [saved] = await db
          .update(s.salonEventRsvps)
          .set({ ...parsed.data, updatedAt: new Date() })
          .where(eq(s.salonEventRsvps.id, existing.id))
          .returning();
      } else {
        [saved] = await db
          .insert(s.salonEventRsvps)
          .values({
            id: `rsvp_${crypto.randomBytes(6).toString('hex')}`,
            eventId,
            userId: actor.userId,
            ...parsed.data,
          })
          .returning();
      }
      res.json({ rsvp: saved });
    } catch {
      res.status(500).json({ error: 'Unable to update RSVP.' });
    }
  });

  router.post('/events/:id/create-intent', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'curatedSalonsReferrals'))) return;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid event.') });
        return;
      }
      const [evt] = await db
        .select()
        .from(s.salonEvents)
        .where(and(eq(s.salonEvents.id, parsedParams.data.id), eq(s.salonEvents.organizationId, actor.organizationId)));
      if (!evt) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      const [created] = await db
        .insert(s.intents)
        .values({
          id: `int_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          title: `Blind matches ahead of ${evt.title}`,
          rawPrompt: `Event-specific matching for ${evt.title} in ${evt.location}`,
          description: `Seeking high-signal principals attending ${evt.title} (${evt.location}) who opted into blind pre-event introductions.`,
          category: 'ecosystem',
          desiredRelationship: 'Salon peer or collaborator',
          industries: ['Cross-sector'],
          geographies: [evt.location],
          desiredOutcome: '1-2 mutually approved conversations at or ahead of the salon',
          cadence: 'event_specific',
          expiresAt: new Date(evt.startsAt.getTime() + 7 * 86_400_000),
          autonomyLevel: 1,
          isDemo: actor.isSandbox,
        })
        .returning();
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'intent.created_from_event',
        resourceType: 'intent',
        resourceId: created.id,
        summary: `Created event-specific matching intent for "${evt.title}".`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(201).json({ intent: created });
    } catch {
      res.status(500).json({ error: 'Unable to create event intent.' });
    }
  });

  // --- ENDORSEMENTS & REFERRALS ---
  router.get('/referrals', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'curatedSalonsReferrals'))) return;
      const [endorsementRows, links, intros] = await Promise.all([
        db.select().from(s.endorsements).where(eq(s.endorsements.organizationId, actor.organizationId)).orderBy(desc(s.endorsements.createdAt)),
        db.select().from(s.referralLinks).where(and(eq(s.referralLinks.organizationId, actor.organizationId), eq(s.referralLinks.ownerUserId, actor.userId))).orderBy(desc(s.referralLinks.createdAt)),
        db.select({ state: s.introductionProposals.state, requiresConnector: s.introductionProposals.requiresConnector }).from(s.introductionProposals).where(eq(s.introductionProposals.organizationId, actor.organizationId)),
      ]);
      const connectorStats = {
        endorsementsGiven: endorsementRows.filter((e) => e.authorUserId === actor.userId).length,
        connectorIntrosFacilitated: intros.filter((i) => i.requiresConnector && ['introduction_active', 'completed', 'meeting_scheduled'].includes(i.state)).length,
        totalReferralClicks: links.reduce((sum, l) => sum + l.clicks, 0),
        totalReferralSignups: links.reduce((sum, l) => sum + l.signups, 0),
      };
      res.json({ endorsements: endorsementRows, referralLinks: links, connectorStats });
    } catch {
      res.status(500).json({ error: 'Unable to load referrals & endorsements.' });
    }
  });

  router.post('/endorsements', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'curatedSalonsReferrals'))) return;
      const schema = z.object({
        targetName: z.string().min(2).max(120),
        domain: z.string().min(2).max(100),
        note: z.string().min(10).max(1200),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid endorsement.') });
        return;
      }
      const [created] = await db
        .insert(s.endorsements)
        .values({
          id: `end_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          authorUserId: actor.userId,
          authorName: actor.displayName,
          ...parsed.data,
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ endorsement: created });
    } catch {
      res.status(500).json({ error: 'Unable to save endorsement.' });
    }
  });

  router.delete('/endorsements/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'curatedSalonsReferrals'))) return;
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid endorsement.') });
        return;
      }
      await db
        .delete(s.endorsements)
        .where(and(eq(s.endorsements.id, parsedParams.data.id), eq(s.endorsements.authorUserId, req.actor!.userId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete endorsement.' });
    }
  });

  router.post('/referrals', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({ label: z.union([z.string(), z.null()]).optional() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid referral link.') });
        return;
      }
      if (!(await featureGate(res, actor.organizationId, 'curatedSalonsReferrals'))) return;
      const label = String(parsed.data.label || 'Personal invite link').trim().slice(0, 120);
      const code = `TSR-${crypto.randomBytes(3).toString('hex').toUpperCase()}-${new Date().getUTCFullYear().toString().slice(-2)}`;
      const [created] = await db
        .insert(s.referralLinks)
        .values({
          id: `ref_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          ownerUserId: actor.userId,
          code,
          label,
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ referralLink: created });
    } catch {
      res.status(500).json({ error: 'Unable to generate referral link.' });
    }
  });

  // --- SAVED VIEWS ---
  router.get('/saved-views', async (req: AuthedRequest, res) => {
    try {
      const querySchema = z.object({ module: z.enum(['intents', 'matches', 'introductions', 'templates', 'tasks', 'favorites']).optional() });
      const parsedQuery = querySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: firstFieldMessage(parsedQuery.error, 'Invalid saved view.') });
        return;
      }
      const module = parsedQuery.data.module;
      const rows = await db
        .select()
        .from(s.savedViews)
        .where(eq(s.savedViews.userId, req.actor!.userId))
        .orderBy(desc(s.savedViews.createdAt));
      res.json({ views: module ? rows.filter((r) => r.module === module) : rows });
    } catch {
      res.status(500).json({ error: 'Unable to load saved views.' });
    }
  });

  router.post('/saved-views', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        module: z.enum(['intents', 'matches', 'introductions', 'templates', 'tasks']),
        name: z.string().min(2).max(80),
        filters: z.record(z.string(), z.string()).default({}),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid saved view.') });
        return;
      }
      const [created] = await db
        .insert(s.savedViews)
        .values({
          id: `sv_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          ...parsed.data,
        })
        .returning();
      res.status(201).json({ view: created });
    } catch {
      res.status(500).json({ error: 'Unable to save view.' });
    }
  });

  router.delete('/saved-views/:id', async (req: AuthedRequest, res) => {
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid saved view.') });
        return;
      }
      await db.delete(s.savedViews).where(and(eq(s.savedViews.id, parsedParams.data.id), eq(s.savedViews.userId, req.actor!.userId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete saved view.' });
    }
  });

  // --- NOTIFICATION EXTRAS & SESSIONS ---
  router.post('/notifications/read-all', async (req: AuthedRequest, res) => {
    try {
      await db.update(s.notifications).set({ read: true }).where(eq(s.notifications.userId, req.actor!.userId));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to mark notifications read.' });
    }
  });

  router.delete('/notifications/:id', async (req: AuthedRequest, res) => {
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid notification.') });
        return;
      }
      await db.delete(s.notifications).where(and(eq(s.notifications.id, parsedParams.data.id), eq(s.notifications.userId, req.actor!.userId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete notification.' });
    }
  });

  router.get('/me/sessions', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [legacyRows, betterAuthRows] = await Promise.all([
        db
          .select()
          .from(s.sessions)
          .where(eq(s.sessions.userId, actor.userId))
          .orderBy(desc(s.sessions.lastSeenAt)),
        db
          .select()
          .from(s.betterAuthSessions)
          .where(eq(s.betterAuthSessions.userId, actor.userId))
          .orderBy(desc(s.betterAuthSessions.updatedAt)),
      ]);
      const mappedBetterAuth = betterAuthRows.map((row) => ({
        id: row.id,
        userId: row.userId,
        organizationId: actor.organizationId,
        deviceLabel: (row.userAgent || 'Web browser').slice(0, 120),
        authMethod: 'password',
        revoked: false,
        lastSeenAt: row.updatedAt,
        expiresAt: row.expiresAt,
        createdAt: row.createdAt,
        isDemo: false,
      }));
      const sessions = [...legacyRows, ...mappedBetterAuth].sort(
        (a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime(),
      );
      res.json({ sessions });
    } catch {
      res.status(500).json({ error: 'Unable to load sessions.' });
    }
  });

  router.delete('/me/sessions/:id', async (req: AuthedRequest, res) => {
    try {
      const paramsSchema = z.object({ id: idParam });
      const parsedParams = paramsSchema.safeParse(req.params);
      if (!parsedParams.success) {
        res.status(400).json({ error: firstFieldMessage(parsedParams.error, 'Invalid session.') });
        return;
      }
      await db
        .update(s.sessions)
        .set({ revoked: true })
        .where(and(eq(s.sessions.id, parsedParams.data.id), eq(s.sessions.userId, req.actor!.userId)));
      await db
        .delete(s.betterAuthSessions)
        .where(and(eq(s.betterAuthSessions.id, parsedParams.data.id), eq(s.betterAuthSessions.userId, req.actor!.userId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to revoke session.' });
    }
  });

  // --- AI CONCIERGE (GEMINI) ---
  router.post('/ai/draft-message', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        kind: z.enum(['double_opt_in', 'connector_ask', 'follow_up', 'decline_note', 'meeting_agenda']).default('double_opt_in'),
        topic: z.string().min(3).max(300),
        recipientContext: z.string().max(400).optional().default('Anonymized professional counterparty'),
        tone: z.enum(['warm', 'concise', 'executive']).default('executive'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a topic (at least 3 characters).') });
        return;
      }
      if (!(await usageGate(res, actor.organizationId, 'ai_tasks', actor.userId))) return;
      const result = await draftMessageWithAi(parsed.data, { organizationId: actor.organizationId, isDemo: actor.isSandbox });
      if (!(await consumeUsage(res, actor.organizationId, 'ai_tasks', 1, actor.userId))) return;
      res.json({ ...result.data, model: result.model, latencyMs: result.latencyMs });
    } catch (err) {
      if (err instanceof AiUnavailableError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to draft message.' });
    }
  });

  router.post('/ai/meeting-prep', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        title: z.string().min(3).max(200),
        attendeeLabel: z.string().min(2).max(200),
        agenda: z.string().max(1500).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide meeting title and attendee label.') });
        return;
      }
      if (!(await usageGate(res, actor.organizationId, 'ai_tasks', actor.userId))) return;
      const result = await generateMeetingPrepWithAi(parsed.data, { organizationId: actor.organizationId, isDemo: actor.isSandbox });
      if (!(await consumeUsage(res, actor.organizationId, 'ai_tasks', 1, actor.userId))) return;
      res.json({ ...result.data, model: result.model, latencyMs: result.latencyMs });
    } catch (err) {
      if (err instanceof AiUnavailableError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to generate meeting prep.' });
    }
  });

  return router;
}
