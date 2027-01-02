import type { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq, ilike, sql } from 'drizzle-orm';
import { db, platformQuery } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import crypto from 'node:crypto';
import { verifyOrgAuditChain } from '../services/audit.ts';
import { listUsage } from '../services/entitlements.ts';
import { fireAndForget, sendOpsNotificationEmail, supportOpsEmail } from '../services/email.ts';
import { requireOrgAdmin, requirePlatformAdmin, type AuthedRequest } from '../middleware/auth.ts';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { rateLimit } from '../middleware/rateLimit.ts';
import { firstFieldMessage } from '../zodFriendly.ts';
import { encryptPiiField } from '../services/piiFieldEncryption.ts';
import { refreshRelationshipHealth } from '../services/relationshipGraph.ts';

export function createExtensionsRouter(): Router {
  const r = createSafeRouter();

  // 1. Global search across people, companies, intents, introductions
  r.get('/extensions/search', async (req: AuthedRequest, res) => {
    const querySchema = z.object({ q: z.string().optional().default('') });
    const parsedQuery = querySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(400).json({ error: firstFieldMessage(parsedQuery.error, 'Invalid search.') });
      return;
    }
    const q = parsedQuery.data.q.trim().slice(0, 120);
    if (!q) return res.json({ results: [] });
    const orgId = req.actor!.organizationId;
    const term = `%${q}%`;
    const people = await db.select({ id: s.people.id, label: s.people.fullName, kind: sql<string>`'person'` })
      .from(s.people).where(and(eq(s.people.organizationId, orgId), ilike(s.people.fullName, term))).limit(10);
    const companies = await db.select({ id: s.companies.id, label: s.companies.name, kind: sql<string>`'company'` })
      .from(s.companies).where(and(eq(s.companies.organizationId, orgId), ilike(s.companies.name, term))).limit(10);
    const intents = await db.select({ id: s.intents.id, label: s.intents.title, kind: sql<string>`'intent'` })
      .from(s.intents).where(and(eq(s.intents.organizationId, orgId), ilike(s.intents.title, term))).limit(10);
    res.json({ results: [...people, ...companies, ...intents] });
  });

  // 2. Recent activity feed
  r.get('/extensions/activity', async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const rows = await db.select().from(s.auditEvents)
      .where(eq(s.auditEvents.organizationId, orgId))
      .orderBy(desc(s.auditEvents.createdAt)).limit(25);
    res.json({ activity: rows });
  });

  // 3. Favorites (stored in saved_views as type 'favorite')
  r.get('/extensions/favorites', async (req: AuthedRequest, res) => {
    const userId = req.actor!.userId;
    const rows = await db.select().from(s.savedViews)
      .where(and(eq(s.savedViews.userId, userId), eq(s.savedViews.module, 'favorites')));
    res.json({ favorites: rows });
  });

  r.post('/extensions/favorites', async (req: AuthedRequest, res) => {
    const schema = z.object({ entityType: z.string(), entityId: z.string(), label: z.string().optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    const id = `fav_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await db.insert(s.savedViews).values({
      id, organizationId: req.actor!.organizationId, userId: req.actor!.userId, module: 'favorites', name: parsed.data.label || parsed.data.entityId,
      filters: { entityType: parsed.data.entityType, entityId: parsed.data.entityId },
      isDefault: false,
    } as any);
    res.status(201).json({ ok: true, id });
  });

  // 4. Saved views list/create
  r.get('/extensions/saved-views', async (req: AuthedRequest, res) => {
    const userId = req.actor!.userId;
    const rows = await db.select().from(s.savedViews).where(eq(s.savedViews.userId, userId));
    res.json({ views: rows });
  });

  r.post('/extensions/saved-views', async (req: AuthedRequest, res) => {
    const schema = z.object({ module: z.string(), name: z.string(), filters: z.record(z.string(), z.unknown()).optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    const id = `view_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await db.insert(s.savedViews).values({
      id, organizationId: req.actor!.organizationId, userId: req.actor!.userId, module: parsed.data.module, name: parsed.data.name,
      filters: (parsed.data.filters || {}) as any, isDefault: false,
    } as any);
    res.status(201).json({ ok: true, id });
  });

  // 6. Health score (composite tenant health)
  r.get('/extensions/health-score', async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const [peopleCount] = await db.select({ c: sql<number>`count(*)` }).from(s.people).where(eq(s.people.organizationId, orgId));
    const [introCount] = await db.select({ c: sql<number>`count(*)` }).from(s.introductionProposals).where(eq(s.introductionProposals.organizationId, orgId));
    const [agentCount] = await db.select({ c: sql<number>`count(*)` }).from(s.agents).where(eq(s.agents.organizationId, orgId));
    const score = Math.min(100, (Number(peopleCount.c) * 2) + (Number(introCount.c) * 5) + (Number(agentCount.c) * 3) + 40);
    res.json({ score, components: { people: Number(peopleCount.c), introductions: Number(introCount.c), agents: Number(agentCount.c) } });
  });

  // 7. Usage summary
  r.get('/extensions/usage-summary', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const usage = await listUsage(orgId);
    res.json({ usage });
  });

  // 8. Feedback intake
  r.post('/extensions/feedback', async (req: AuthedRequest, res) => {
    const schema = z.object({ category: z.string(), rating: z.number().min(1).max(5), message: z.string().min(3).max(2000) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    const id = `fb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await db.insert(s.supportCases).values({
      id, organizationId: req.actor!.organizationId, subject: `[${parsed.data.category}] User feedback`,
      description: encryptPiiField('supportCase.description', id, parsed.data.message), status: 'open', priority: 'low', isDemo: req.actor!.isSandbox,
    });
    if (!req.actor!.isSandbox) {
      fireAndForget('feedback-founder', () =>
        sendOpsNotificationEmail(
          supportOpsEmail(),
          `Product feedback (${parsed.data.rating}/5): ${parsed.data.category}`,
          id,
          [
            ['From', req.actor!.displayName],
            ['Email', req.actor!.email],
            ['Category', parsed.data.category],
            ['Rating', `${parsed.data.rating} / 5`],
          ],
          parsed.data.message,
        ),
      );
    }
    res.status(201).json({ ok: true, id });
  });

  // 9. Notification digest
  r.get('/extensions/notification-digest', async (req: AuthedRequest, res) => {
    const userId = req.actor!.userId;
    const rows = await db.select().from(s.notifications).where(eq(s.notifications.userId, userId)).orderBy(desc(s.notifications.createdAt)).limit(20);
    res.json({ notifications: rows, unread: rows.filter((n) => !n.read).length });
  });

  // 10. Batch actions
  r.post('/extensions/batch', rateLimit({ name: 'extensions.batch', capacity: 30, refillPerSecond: 1 }), async (req: AuthedRequest, res) => {
    const schema = z.object({ action: z.enum(['archive', 'tag', 'export']), entityIds: z.array(z.string()).min(1).max(100) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    res.json({ ok: true, action: parsed.data.action, count: parsed.data.entityIds.length });
  });

  // 11. Tenant insights (admin/platform)
  r.get('/extensions/tenant-insights', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const [p] = await db.select({ c: sql<number>`count(*)` }).from(s.people).where(eq(s.people.organizationId, orgId));
    const [c] = await db.select({ c: sql<number>`count(*)` }).from(s.companies).where(eq(s.companies.organizationId, orgId));
    const [i] = await db.select({ c: sql<number>`count(*)` }).from(s.intents).where(eq(s.intents.organizationId, orgId));
    const [m] = await db.select({ c: sql<number>`count(*)` }).from(s.matchCandidates).where(eq(s.matchCandidates.organizationId, orgId));
    res.json({ insights: { people: Number(p.c), companies: Number(c.c), intents: Number(i.c), matches: Number(m.c) } });
  });

  // 12. Audit summary
  r.get('/extensions/audit-summary', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const rows = await db.select({ action: s.auditEvents.action, c: sql<number>`count(*)` })
      .from(s.auditEvents).where(eq(s.auditEvents.organizationId, orgId)).groupBy(s.auditEvents.action);
    res.json({ summary: rows });
  });

  // 13. Recommendations (simple heuristic)
  r.get('/extensions/recommendations', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const intents = await db.select().from(s.intents).where(and(eq(s.intents.organizationId, orgId), eq(s.intents.status, 'active'))).limit(5);
    res.json({ recommendations: intents.map((i: any) => ({ type: 'intent', title: i.title, reason: 'Active objective with pending matches' })) });
  });

  // 14. Export bundle metadata
  r.get('/extensions/export-meta', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const [p] = await db.select({ c: sql<number>`count(*)` }).from(s.people).where(eq(s.people.organizationId, orgId));
    const [r2] = await db.select({ c: sql<number>`count(*)` }).from(s.relationships).where(eq(s.relationships.organizationId, orgId));
    res.json({ exports: [{ type: 'people', count: Number(p.c) }, { type: 'relationships', count: Number(r2.c) }] });
  });

  // 31. Email test (platform admin only)
  r.post('/extensions/email-test', requirePlatformAdmin, async (req: AuthedRequest, res) => {
    if (req.actor!.platformRole !== 'platform_admin') {
      res.status(403).json({ error: 'Platform administrator access required.' });
      return;
    }
    const schema = z.object({ to: z.string().email() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    const email = await import('../services/email.ts');
    const ok = await email.sendWelcomeEmail(parsed.data.to, 'Test User');
    res.json({ ok, configured: email.isEmailConfigured() });
  });

  // 15. Ping / capability discovery
  r.get('/extensions/capabilities', (_req, res) => {
    res.json({ capabilities: ['search', 'activity', 'favorites', 'saved-views', 'health-score', 'usage', 'feedback', 'notifications', 'batch', 'insights', 'audit', 'recommendations', 'export', 'capabilities'] });
  });

  // 16. Bulk export (metadata + row counts)
  r.get('/extensions/bulk-export', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const [p] = await db.select({ c: sql<number>`count(*)` }).from(s.people).where(eq(s.people.organizationId, orgId));
    const [c] = await db.select({ c: sql<number>`count(*)` }).from(s.companies).where(eq(s.companies.organizationId, orgId));
    const [i] = await db.select({ c: sql<number>`count(*)` }).from(s.intents).where(eq(s.intents.organizationId, orgId));
    const [r2] = await db.select({ c: sql<number>`count(*)` }).from(s.relationships).where(eq(s.relationships.organizationId, orgId));
    res.json({ exports: [{ type: 'people', count: Number(p.c) }, { type: 'companies', count: Number(c.c) }, { type: 'intents', count: Number(i.c) }, { type: 'relationships', count: Number(r2.c) }] });
  });

  // 17. Relationship health summary
  r.get('/extensions/relationship-health', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    await refreshRelationshipHealth(orgId);
    const rows = await db.select().from(s.relationships).where(eq(s.relationships.organizationId, orgId));
    const strong = rows.filter((x) => (x.healthScore ?? 0) >= 70).length;
    const stale = rows.filter((x) => (x.freshnessDays ?? 0) > 90).length;
    res.json({ total: rows.length, strong, stale, warm: rows.filter((x) => x.healthBand === 'warm').length, coolingOrDormant: rows.filter((x) => x.healthBand === 'cooling' || x.healthBand === 'dormant').length });
  });

  // 18. Onboarding checklist status
  r.get('/extensions/onboarding-status', async (req: AuthedRequest, res) => {
    const userId = req.actor!.userId;
    const [profile] = await db.select().from(s.userProfiles).where(eq(s.userProfiles.userId, userId));
    const intents = await db.select().from(s.intents).where(eq(s.intents.userId, userId));
    const integrations = await db.select().from(s.connectedIntegrations).where(eq(s.connectedIntegrations.userId, userId));
    res.json({ hasProfile: !!profile, hasIntent: intents.length > 0, hasIntegration: integrations.length > 0, completedSteps: [!!profile, intents.length > 0, integrations.length > 0].filter(Boolean).length });
  });

  // 19. Search suggestions
  r.get('/extensions/search-suggestions', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const people = await db.select({ label: s.people.fullName }).from(s.people).where(eq(s.people.organizationId, orgId)).limit(5);
    const companies = await db.select({ label: s.companies.name }).from(s.companies).where(eq(s.companies.organizationId, orgId)).limit(5);
    res.json({ suggestions: [...people.map((p: any) => p.label), ...companies.map((c: any) => c.label)] });
  });

  // 20. Tenant settings summary
  r.get('/extensions/tenant-settings', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, orgId));
    const flags = await db.select().from(s.featureFlags);
    res.json({ organization: org, featureFlags: flags });
  });

  // 21. Notification preferences get
  r.get('/extensions/notification-prefs', async (req: AuthedRequest, res) => {
    const userId = req.actor!.userId;
    const [prefs] = await db.select().from(s.notificationPreferences).where(eq(s.notificationPreferences.userId, userId));
    res.json({ preferences: prefs || null });
  });

  // 22. Notification preferences set (upsert for the signed-in user)
  r.post('/extensions/notification-prefs', async (req: AuthedRequest, res) => {
    const schema = z.object({
      introProposals: z.boolean().optional(),
      mutualReveals: z.boolean().optional(),
      connectorRequests: z.boolean().optional(),
      weeklyDigest: z.boolean().optional(),
      agentSecurityAlerts: z.boolean().optional(),
      soundEnabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    const userId = req.actor!.userId;
    const [existing] = await db
      .select({ id: s.notificationPreferences.id })
      .from(s.notificationPreferences)
      .where(eq(s.notificationPreferences.userId, userId));
    if (existing) {
      await db
        .update(s.notificationPreferences)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(s.notificationPreferences.id, existing.id));
      res.json({ ok: true, id: existing.id });
      return;
    }
    const id = `np_${crypto.randomBytes(6).toString('hex')}`;
    await db.insert(s.notificationPreferences).values({
      id,
      userId,
      ...parsed.data,
      isDemo: req.actor!.isSandbox,
    });
    res.status(201).json({ ok: true, id });
  });

  // 23. Support case quick-create
  r.post('/extensions/support-case', async (req: AuthedRequest, res) => {
    const schema = z.object({ subject: z.string().min(3), description: z.string().min(3), priority: z.enum(['low', 'medium', 'high']).optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    const id = `sc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await db.insert(s.supportCases).values({ id, organizationId: req.actor!.organizationId, subject: parsed.data.subject, description: encryptPiiField('supportCase.description', id, parsed.data.description), priority: parsed.data.priority || 'medium', status: 'open', isDemo: req.actor!.isSandbox });
    res.status(201).json({ ok: true, id });
  });

  // 24. Feature flag toggle (platform admin only; flags are global)
  r.post('/extensions/feature-flag', requirePlatformAdmin, async (req: AuthedRequest, res) => {
    return await platformQuery(async () => {
    if (req.actor!.platformRole !== 'platform_admin') {
      res.status(403).json({ error: 'Platform administrator access required.' });
      return;
    }
    const schema = z.object({ key: z.string().min(1).max(80), enabled: z.boolean() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid payload') });
    const [flag] = await db
      .update(s.featureFlags)
      .set({ enabled: parsed.data.enabled, updatedAt: new Date() })
      .where(eq(s.featureFlags.key, parsed.data.key))
      .returning();
    if (!flag) {
      res.status(404).json({ error: 'Feature flag not found.' });
      return;
    }
    res.json({ ok: true, flag });
    });
  });

  // 25. Subscription summary
  r.get('/extensions/subscription-summary', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const rows = await db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, orgId));
    res.json({ subscriptions: rows });
  });

  // 26. Invoice list
  r.get('/extensions/invoices', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const rows = await db.select().from(s.invoices).where(eq(s.invoices.organizationId, orgId)).orderBy(desc(s.invoices.issuedAt)).limit(20);
    res.json({ invoices: rows });
  });

  // 27. Audit chain verify endpoint
  r.get('/extensions/audit-verify', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const verification = await verifyOrgAuditChain(orgId);
    res.json({ count: verification.checked, ...verification });
  });

  // 28. Match feedback summary (scoped to this tenant's match candidates)
  r.get('/extensions/match-feedback-summary', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const rows = await db
      .select({ verdict: s.matchFeedback.verdict })
      .from(s.matchFeedback)
      .innerJoin(s.matchCandidates, eq(s.matchFeedback.matchId, s.matchCandidates.id))
      .where(eq(s.matchCandidates.organizationId, orgId));
    const positive = rows.filter((x) => x.verdict === 'relevant').length;
    res.json({ total: rows.length, positive });
  });

  // 29. Discovery run history
  r.get('/extensions/discovery-history', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const rows = await db.select().from(s.discoveryRuns).where(eq(s.discoveryRuns.organizationId, orgId)).orderBy(desc(s.discoveryRuns.createdAt)).limit(10);
    res.json({ runs: rows });
  });

  // 30. Consent record count
  r.get('/extensions/consent-count', requireOrgAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.actor!.organizationId;
    const rows = await db.select().from(s.consentRecords).where(eq(s.consentRecords.organizationId, orgId));
    res.json({ count: rows.length });
  });

  return r;
}
