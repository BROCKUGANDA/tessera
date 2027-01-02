import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { platformQuery } from '../../db/index.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { requireRole } from '../middleware/auth.ts';
import { appendAuditEvent } from '../services/audit.ts';
import {
  addPortfolioItem,
  computePortfolioCoverage,
  createPortfolio,
  deletePortfolio,
  listPortfolioItems,
  listPortfolioOptions,
  listPortfolios,
  removePortfolioItem,
  updatePortfolio,
} from '../services/portfolios.ts';
import {
  createAbuseReport,
  listOrgAbuseReports,
  listPlatformAbuseReports,
  updateAbuseReport,
} from '../services/abuse.ts';

const idParam = z.string().min(1).max(256).regex(/^[^\x00-\x1F\x7F]+$/);
const portfolioRoles = ['org_admin', 'platform_admin', 'relationship_manager'] as const;

export function createBusinessRouter(): Router {
  const router = createSafeRouter();

  // --- RELATIONSHIP MANAGER PORTFOLIOS & COVERAGE ---
  router.get('/portfolios', async (req: AuthedRequest, res) => {
    try {
      const rows = await listPortfolios(req.actor!.organizationId);
      res.json({ portfolios: rows });
    } catch (err) {
      console.error('[business] GET /portfolios failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load portfolios.' });
    }
  });

  // Reference data for the "add item" picker across all four supported types.
  router.get('/portfolios/options', async (req: AuthedRequest, res) => {
    try {
      const options = await listPortfolioOptions(req.actor!.organizationId, req.actor);
      res.json({ options });
    } catch (err) {
      console.error('[business] GET /portfolios/options failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load portfolio options.' });
    }
  });

  router.get('/portfolios/:id/items', async (req: AuthedRequest, res) => {
    try {
      const params = z.object({ id: idParam }).safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: firstFieldMessage(params.error, 'Invalid portfolio.') });
        return;
      }
      const items = await listPortfolioItems(req.actor!, params.data.id);
      if (items === null) {
        res.status(404).json({ error: 'Portfolio not found.' });
        return;
      }
      res.json({ items });
    } catch (err) {
      console.error('[business] GET /portfolios/:id/items failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load portfolio items.' });
    }
  });

  router.post('/portfolios', requireRole(...portfolioRoles), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        name: z.string().min(2).max(120),
        description: z.string().max(500).optional().default(''),
        segmentFilters: z.record(z.string(), z.unknown()).optional().default({}),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid portfolio name.') });
        return;
      }
      const portfolio = await createPortfolio(actor, {
        name: parsed.data.name,
        description: parsed.data.description,
        segmentFilters: parsed.data.segmentFilters,
      });
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'portfolio.created',
        resourceType: 'portfolio',
        resourceId: portfolio.id,
        summary: `Created portfolio "${portfolio.name}".`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(201).json({ portfolio });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to create portfolio.' });
    }
  });

  router.patch('/portfolios/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const params = z.object({ id: idParam }).safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: firstFieldMessage(params.error, 'Invalid portfolio.') });
        return;
      }
      const schema = z.object({
        name: z.string().min(2).max(120).optional(),
        description: z.string().max(500).optional(),
        status: z.enum(['active', 'archived']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid portfolio update.') });
        return;
      }
      const updated = await updatePortfolio(actor, params.data.id, parsed.data);
      if (updated === null) {
        res.status(404).json({ error: 'Portfolio not found.' });
        return;
      }
      if (updated === 'FORBIDDEN') {
        res.status(403).json({ error: 'Only the portfolio owner or a workspace administrator may change this portfolio.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'portfolio.updated',
        resourceType: 'portfolio',
        resourceId: updated.id,
        summary: `Updated portfolio "${updated.name}".`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ portfolio: updated });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to update portfolio.' });
    }
  });

  router.delete('/portfolios/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const params = z.object({ id: idParam }).safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: firstFieldMessage(params.error, 'Invalid portfolio.') });
        return;
      }
      const result = await deletePortfolio(actor, params.data.id);
      if (result === null) {
        res.status(404).json({ error: 'Portfolio not found.' });
        return;
      }
      if (result === 'FORBIDDEN') {
        res.status(403).json({ error: 'Only the portfolio owner or a workspace administrator may delete this portfolio.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'portfolio.deleted',
        resourceType: 'portfolio',
        resourceId: params.data.id,
        summary: 'Deleted portfolio and its items.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ ok: true });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to delete portfolio.' });
    }
  });

  router.post('/portfolios/:id/items', requireRole(...portfolioRoles), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const params = z.object({ id: idParam }).safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: firstFieldMessage(params.error, 'Invalid portfolio.') });
        return;
      }
      const schema = z.object({
        itemType: z.enum(['person', 'company', 'opportunity', 'relationship']),
        itemId: z.string().min(1).max(256),
        notes: z.string().max(500).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Select a valid portfolio item.') });
        return;
      }
      const result = await addPortfolioItem(actor, params.data.id, parsed.data);
      if (!result.ok) {
        if (result.code === 'FORBIDDEN') {
          res.status(403).json({ error: 'Only the portfolio owner or a workspace administrator may add items.' });
          return;
        }
        res.status(404).json({ error: result.code === 'PORTFOLIO_NOT_FOUND' ? 'Portfolio not found.' : 'Item not found in your authorized scope.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'portfolio.item_added',
        resourceType: 'portfolio',
        resourceId: params.data.id,
        summary: `Added ${parsed.data.itemType} ${parsed.data.itemId} to portfolio.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(result.duplicate ? 200 : 201).json({ item: result.item, duplicate: result.duplicate });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to add portfolio item.' });
    }
  });

  router.delete('/portfolios/:id/items/:itemId', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const params = z.object({ id: idParam, itemId: idParam }).safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: firstFieldMessage(params.error, 'Invalid portfolio item.') });
        return;
      }
      const removed = await removePortfolioItem(actor, params.data.id, params.data.itemId);
      if (!removed) {
        res.status(404).json({ error: 'Portfolio item not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'portfolio.item_removed',
        resourceType: 'portfolio',
        resourceId: params.data.id,
        summary: `Removed item ${params.data.itemId} from portfolio.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ ok: true });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to remove portfolio item.' });
    }
  });

  router.get('/portfolios/:id/coverage', async (req: AuthedRequest, res) => {
    try {
      const params = z.object({ id: idParam }).safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: firstFieldMessage(params.error, 'Invalid portfolio.') });
        return;
      }
      const coverage = await computePortfolioCoverage(req.actor!, params.data.id);
      if (!coverage) {
        res.status(404).json({ error: 'Portfolio not found.' });
        return;
      }
      res.json({ coverage });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to compute portfolio coverage.' });
    }
  });

  // --- ABUSE REPORTS (org reporting + platform triage) ---
  router.get('/org/abuse-reports', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const reports = await listOrgAbuseReports(req.actor!.organizationId);
      res.json({ reports });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load abuse reports.' });
    }
  });

  router.post('/org/abuse-reports', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        targetType: z.enum(['person', 'organization', 'message', 'agent', 'other']),
        targetRef: z.string().min(1).max(200),
        category: z.string().min(2).max(60),
        severity: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
        summary: z.string().min(5).max(2000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide abuse report details.') });
        return;
      }
      const report = await createAbuseReport(actor, parsed.data);
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'abuse.report_created',
        resourceType: 'abuse_report',
        resourceId: report.id,
        summary: `Reported ${parsed.data.targetType} (${parsed.data.category}, ${parsed.data.severity}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(201).json({ report });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to create abuse report.' });
    }
  });

  router.get('/platform/abuse-reports', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const querySchema = z.object({
        status: z.enum(['open', 'investigating', 'resolved', 'dismissed']).optional(),
        severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
      });
      const parsed = querySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid report filter.') });
        return;
      }
      const reports = await platformQuery(() => listPlatformAbuseReports(parsed.data));
      res.json({ reports });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load abuse reports.' });
    }
  });

  router.patch('/platform/abuse-reports/:id', requireRole('platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const params = z.object({ id: idParam }).safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: firstFieldMessage(params.error, 'Invalid report.') });
        return;
      }
      const schema = z.object({
        status: z.enum(['open', 'investigating', 'resolved', 'dismissed']),
        resolution: z.string().max(2000).optional(),
        assignedToUserId: z.string().max(128).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid abuse report update.') });
        return;
      }
      const result = await platformQuery(() => updateAbuseReport(params.data.id, parsed.data, actor));
      if (!result) {
        res.status(404).json({ error: 'Abuse report not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: result.report.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'platform.abuse_report_updated',
        resourceType: 'abuse_report',
        resourceId: result.report.id,
        summary: `Abuse report marked ${result.report.status}${result.suppressionCreated ? '; suppression rule created' : ''}.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ report: result.report, suppressionCreated: result.suppressionCreated });
    } catch (err) {
      console.error('[business] request failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to update abuse report.' });
    }
  });

  return router;
}
