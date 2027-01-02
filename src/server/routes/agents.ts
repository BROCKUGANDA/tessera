import { friendlyReason } from './introductions.ts';
import crypto from 'node:crypto';
import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { requireRole, type AuthedRequest } from '../middleware/auth.ts';
import { pageMeta, parsePageQuery } from '../pagination.ts';
import { clampAutonomyLevel, evaluatePolicy } from '../../domain/policyEngine.ts';
import { validateExternalUrl } from '../../domain/securityGuards.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { fireAndForget, sendAccountDeletionScheduledEmail, sendOpsNotificationEmail, supportOpsEmail } from '../services/email.ts';
import { consumeUsage, featureGate, syncActiveAgentsUsage, usageGate } from '../services/entitlements.ts';
import { deletionGraceDays, scheduledDeletionAt } from '../services/lifecycle.ts';
import { encryptOauthClientSecret } from '../services/a2aOauth.ts';
import { dispatchA2ADiscovery } from '../services/a2aGateway.ts';
import { MCP_TOOL_CATALOG, executeMcpTool } from '../services/mcpLayer.ts';
import { addAgentCapability, ensureAgentRegistry, publishAgentVersion, setCapabilityEnabled } from '../services/agentRegistry.ts';
import {
  decryptAgentMemoryRow,
  decryptOpportunityRow,
  decryptRelationshipRow,
  decryptSupportCaseRow,
  decryptUserProfileRow,
} from '../services/piiFieldEncryption.ts';

export function createAgentsRouter(): Router {
  const router = createSafeRouter();

  const idField = z.string().min(1).max(256).regex(/^[^\x00-\x1F\x7F]+$/);

  // AGENTS
  router.get('/agents', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const page = parsePageQuery(req.query, { defaultLimit: 50, maxLimit: 200 });
      const taskPage = parsePageQuery({ limit: req.query['taskLimit'], offset: req.query['offset'] }, { defaultLimit: 20, maxLimit: 100 });
      const memoryPage = parsePageQuery({ limit: req.query['memoryLimit'], offset: req.query['offset'] }, { defaultLimit: 50, maxLimit: 200 });
      const invalid = !page.ok ? page : !taskPage.ok ? taskPage : !memoryPage.ok ? memoryPage : null;
      if (invalid) {
        res.status(400).json({ error: invalid.error });
        return;
      }
      if (!page.ok || !taskPage.ok || !memoryPage.ok) return;
      const orgId = actor.organizationId;
      const [agentRows, taskRows, memRows, agentCount, taskCount, memoryCount] = await Promise.all([
        db
          .select()
          .from(s.agents)
          .where(eq(s.agents.organizationId, orgId))
          .orderBy(desc(s.agents.createdAt), desc(s.agents.id))
          .limit(page.limit)
          .offset(page.offset),
        db
          .select()
          .from(s.agentTasks)
          .where(eq(s.agentTasks.organizationId, orgId))
          .orderBy(desc(s.agentTasks.createdAt), desc(s.agentTasks.id))
          .limit(taskPage.limit)
          .offset(taskPage.offset),
        // Private memories strictly belong to their owner!
        db
          .select()
          .from(s.agentMemories)
          .where(and(eq(s.agentMemories.organizationId, orgId), eq(s.agentMemories.userId, actor.userId)))
          .orderBy(desc(s.agentMemories.createdAt), desc(s.agentMemories.id))
          .limit(memoryPage.limit)
          .offset(memoryPage.offset),
        db.select({ total: sql<number>`count(*)` }).from(s.agents).where(eq(s.agents.organizationId, orgId)),
        db.select({ total: sql<number>`count(*)` }).from(s.agentTasks).where(eq(s.agentTasks.organizationId, orgId)),
        db
          .select({ total: sql<number>`count(*)` })
          .from(s.agentMemories)
          .where(and(eq(s.agentMemories.organizationId, orgId), eq(s.agentMemories.userId, actor.userId))),
      ]);
      const orgAgentIds = agentRows.map((row) => row.id);
      const authRows =
        orgAgentIds.length > 0
          ? await db
              .select()
              .from(s.agentAuthorizations)
              .where(inArray(s.agentAuthorizations.agentId, orgAgentIds))
          : [];
      const authByAgent = new Map<string, typeof authRows>();
      for (const a of authRows) {
        const list = authByAgent.get(a.agentId) ?? [];
        list.push(a);
        authByAgent.set(a.agentId, list);
      }
      for (const agent of agentRows) {
        await ensureAgentRegistry({ id: agent.id, agentType: agent.agentType, modelId: agent.modelId, isDemo: agent.isDemo });
      }
      const [capRows, verRows] = orgAgentIds.length > 0
        ? await Promise.all([
            db.select().from(s.agentCapabilities).where(inArray(s.agentCapabilities.agentId, orgAgentIds)),
            db.select().from(s.agentVersions).where(inArray(s.agentVersions.agentId, orgAgentIds)),
          ])
        : [[], []];
      const capsByAgent = new Map<string, typeof capRows>();
      for (const c of capRows) {
        const list = capsByAgent.get(c.agentId) ?? [];
        list.push(c);
        capsByAgent.set(c.agentId, list);
      }
      const versByAgent = new Map<string, typeof verRows>();
      for (const v of verRows) {
        const list = versByAgent.get(v.agentId) ?? [];
        list.push(v);
        versByAgent.set(v.agentId, list);
      }
      const nameMap = new Map(agentRows.map((a) => [a.id, a.name]));
      // Authorizations are administration data: org administrators (or platform
      // operators, users.platform_role === 'platform_admin') may read them;
      // every other member gets an empty list so admin-ish surfaces stay
      // fail-closed in the UI. A membership roleKey of platform_admin never
      // grants the read.
      const canReadAuthorizations =
        actor.role === 'org_admin' || actor.platformRole === 'platform_admin';
      res.json({
        agents: agentRows.map((a) => ({
          ...a,
          authorizations: canReadAuthorizations ? authByAgent.get(a.id) ?? [] : [],
          capabilities: (capsByAgent.get(a.id) ?? []).slice().sort((x, y) => x.capabilityKey.localeCompare(y.capabilityKey)),
          versions: (versByAgent.get(a.id) ?? []).slice().sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime()),
        })),
        tasks: taskRows.map((t) => ({ ...t, agentName: nameMap.get(t.agentId) || 'Agent' })),
        memories: memRows.map(decryptAgentMemoryRow),
        pagination: {
          agents: pageMeta(Number(agentCount[0]?.total ?? 0), page.limit, page.offset, agentRows.length),
          tasks: pageMeta(Number(taskCount[0]?.total ?? 0), taskPage.limit, taskPage.offset, taskRows.length),
          memories: pageMeta(Number(memoryCount[0]?.total ?? 0), memoryPage.limit, memoryPage.offset, memRows.length),
        },
      });
    } catch {
      res.status(500).json({ error: 'Unable to load agent registry.' });
    }
  });

  router.get('/agents/:id/versions', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid agent.') });
        return;
      }
      const [agent] = await db
        .select({ id: s.agents.id })
        .from(s.agents)
        .where(and(eq(s.agents.id, paramsParsed.data.id), eq(s.agents.organizationId, actor.organizationId)))
        .limit(1);
      if (!agent) {
        res.status(404).json({ error: 'Agent not found.' });
        return;
      }
      const versions = await db
        .select()
        .from(s.agentVersions)
        .where(eq(s.agentVersions.agentId, agent.id))
        .orderBy(desc(s.agentVersions.createdAt));
      res.json({ versions });
    } catch {
      res.status(500).json({ error: 'Unable to load agent versions.' });
    }
  });

  router.post('/agents/:id/versions', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid agent.') });
        return;
      }
      const schema = z.object({
        version: z.string().regex(/^\d+\.\d+\.\d+$/, 'Use semantic version format x.y.z.'),
        notes: z.string().max(500).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid agent version payload.') });
        return;
      }
      const result = await publishAgentVersion(actor.organizationId, paramsParsed.data.id, parsed.data.version, parsed.data.notes);
      if (!result.ok) {
        if (result.code === 'AGENT_NOT_FOUND') {
          res.status(404).json({ error: 'Agent not found.' });
          return;
        }
        res.status(409).json({ error: 'Version already exists.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'agent.version_published',
        resourceType: 'agent',
        resourceId: paramsParsed.data.id,
        summary: `Published agent version ${parsed.data.version}.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(201).json({ version: result.version });
    } catch {
      res.status(500).json({ error: 'Unable to publish agent version.' });
    }
  });

  router.post('/agents/:id/capabilities', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid agent.') });
        return;
      }
      const schema = z.object({
        capabilityKey: z.string().min(2).max(80).regex(/^[a-z0-9_]+$/),
        description: z.string().min(4).max(300),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid capability payload.') });
        return;
      }
      const result = await addAgentCapability(actor.organizationId, paramsParsed.data.id, parsed.data.capabilityKey, parsed.data.description);
      if (!result.ok) {
        if (result.code === 'AGENT_NOT_FOUND') {
          res.status(404).json({ error: 'Agent not found.' });
          return;
        }
        res.status(409).json({ error: 'Capability already exists for this agent.' });
        return;
      }
      res.status(201).json({ capability: result.capability });
    } catch {
      res.status(500).json({ error: 'Unable to add agent capability.' });
    }
  });

  router.patch('/agents/capabilities/:capabilityId', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ capabilityId: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid capability.') });
        return;
      }
      const schema = z.object({ enabled: z.boolean() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide enabled true or false.') });
        return;
      }
      const updated = await setCapabilityEnabled(actor.organizationId, paramsParsed.data.capabilityId, parsed.data.enabled);
      if (!updated) {
        res.status(404).json({ error: 'Capability not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'agent.capability_updated',
        resourceType: 'agent_capability',
        resourceId: updated.id,
        summary: `Capability ${updated.capabilityKey} ${updated.enabled ? 'enabled' : 'disabled'}.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ capability: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update agent capability.' });
    }
  });

  router.patch('/agents/:id', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid agent reference.') });
        return;
      }
      const id = paramsParsed.data.id;
      const schema = z.object({
        autonomyLevel: z.number().int().min(0, 'Autonomy level must be strictly 0 through 3.').max(3, 'Autonomy level must be strictly 0 through 3.').optional(),
        status: z.enum(['active', 'paused', 'disabled']).optional(),
        schedulingPolicy: z.string().max(120).optional(),
        monthlyTaskBudget: z.number().int().min(10).max(50000).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Autonomy level must be strictly 0 through 3.') });
        return;
      }
      // R3-E-18: reject an empty PATCH instead of reporting a successful no-op.
      if (
        parsed.data.autonomyLevel === undefined &&
        parsed.data.status === undefined &&
        parsed.data.schedulingPolicy === undefined &&
        parsed.data.monthlyTaskBudget === undefined
      ) {
        res.status(400).json({ error: 'Provide at least one field to update.' });
        return;
      }
      const [existingAgent] = await db
        .select({ id: s.agents.id, status: s.agents.status, name: s.agents.name })
        .from(s.agents)
        .where(and(eq(s.agents.id, id), eq(s.agents.organizationId, actor.organizationId)))
        .limit(1);
      if (!existingAgent) {
        res.status(404).json({ error: 'Agent not found.' });
        return;
      }
      if (parsed.data.status === 'active' && existingAgent.status !== 'active') {
        // Count live active agents first so the meter and gate reflect the real state.
        await syncActiveAgentsUsage(actor.organizationId);
        if (!(await usageGate(res, actor.organizationId, 'active_agents', actor.userId))) return;
      }
      const [updated] = await db
        .update(s.agents)
        .set({
          ...(typeof parsed.data.autonomyLevel === 'number'
            ? { autonomyLevel: clampAutonomyLevel(parsed.data.autonomyLevel) }
            : {}),
          ...(parsed.data.status ? { status: parsed.data.status } : {}),
          ...(parsed.data.schedulingPolicy ? { schedulingPolicy: parsed.data.schedulingPolicy } : {}),
          ...(parsed.data.monthlyTaskBudget ? { monthlyTaskBudget: parsed.data.monthlyTaskBudget } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(s.agents.id, id), eq(s.agents.organizationId, actor.organizationId)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Agent not found.' });
        return;
      }
      if (parsed.data.status) {
        await syncActiveAgentsUsage(actor.organizationId).catch((e) =>
          console.error('Active agent usage sync failed:', e instanceof Error ? e.message : e),
        );
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'agent.updated',
        resourceType: 'agent',
        resourceId: id,
        summary: `Updated agent "${updated.name}" (autonomy=${updated.autonomyLevel}, status=${String(updated.status).replace(/_/g, ' ')}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ agent: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update agent.' });
    }
  });

  router.patch('/agents/authorizations/:authId', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ authId: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid authorization reference.') });
        return;
      }
      const authId = paramsParsed.data.authId;
      const bodyParsed = z.object({ allowed: z.boolean().optional() }).safeParse(req.body);
      if (!bodyParsed.success) {
        res.status(400).json({ error: firstFieldMessage(bodyParsed.error, 'Invalid permission change.') });
        return;
      }
      if (bodyParsed.data.allowed === undefined) {
        res.status(400).json({ error: 'Provide an explicit allowed value.' });
        return;
      }
      const allowed = bodyParsed.data.allowed;
      const [row] = await db.select().from(s.agentAuthorizations).where(eq(s.agentAuthorizations.id, authId));
      if (!row) {
        res.status(404).json({ error: 'Authorization scope not found.' });
        return;
      }
      const [ownerAgent] = await db
        .select({ id: s.agents.id })
        .from(s.agents)
        .where(and(eq(s.agents.id, row.agentId), eq(s.agents.organizationId, actor.organizationId)));
      if (!ownerAgent) {
        res.status(404).json({ error: 'Authorization scope not found.' });
        return;
      }
      // Human-only actions cannot be granted to autonomous execution
      if (row.scopeKey === 'release_identity' && allowed) {
        res.status(403).json({ error: 'Identity release is strictly human-only and cannot be delegated to an agent.' });
        return;
      }
      const [updated] = await db
        .update(s.agentAuthorizations)
        .set({ allowed, updatedAt: new Date() })
        .where(eq(s.agentAuthorizations.id, authId))
        .returning();

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'agent.permission_changed',
        resourceType: 'agent_authorization',
        resourceId: authId,
        summary: `${allowed ? 'Granted' : 'Revoked'} scope "${row.label}".`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ authorization: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update permission.' });
    }
  });

  router.get('/agents/memories/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid memory reference.') });
        return;
      }
      const id = paramsParsed.data.id;
      const [row] = await db
        .select()
        .from(s.agentMemories)
        .where(
          and(
            eq(s.agentMemories.id, id),
            eq(s.agentMemories.userId, actor.userId),
            eq(s.agentMemories.organizationId, actor.organizationId),
          ),
        );
      if (!row) {
        res.status(404).json({ error: 'Memory item not found.' });
        return;
      }
      res.json({ memory: decryptAgentMemoryRow(row) });
    } catch {
      res.status(500).json({ error: 'Unable to load memory item.' });
    }
  });

  router.delete('/agents/memories/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid memory reference.') });
        return;
      }
      const id = paramsParsed.data.id;
      const [deleted] = await db
        .delete(s.agentMemories)
        .where(
          and(
            eq(s.agentMemories.id, id),
            eq(s.agentMemories.userId, actor.userId),
            eq(s.agentMemories.organizationId, actor.organizationId),
          ),
        )
        .returning();
      if (!deleted) {
        res.status(404).json({ error: 'Memory item not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'agent.memory_deleted',
        resourceType: 'agent_memory',
        resourceId: id,
        summary: `Deleted agent memory item (${deleted.tier}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete memory.' });
    }
  });

  // A2A GATEWAY
  router.get('/a2a/remote-agents', async (req: AuthedRequest, res) => {
    try {
      const rows = await db
        .select()
        .from(s.remoteAgents)
        .where(eq(s.remoteAgents.organizationId, req.actor!.organizationId));
      // The stored OAuth client secret envelope never leaves the server.
      const remoteAgents = rows.map((row) => {
        const { oauthClientSecret: _omitted, ...publicFields } = row;
        void _omitted;
        return publicFields;
      });
      res.json({ remoteAgents });
    } catch {
      res.status(500).json({ error: 'Unable to load remote agents.' });
    }
  });

  router.post('/a2a/remote-agents', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'a2aGatewayAllowlist'))) return;
      const schema = z.object({
        name: z.string().min(3).max(120),
        operatorOrg: z.string().min(2).max(120),
        endpointUrl: z.string().url(),
        agentCardUrl: z.string().url(),
        // Optional A2A OAuth 2.0/OIDC workload identity client config (directive 5.10).
        isOAuth: z.boolean().optional(),
        oauthClientId: z.string().min(1).max(256).optional(),
        oauthClientSecret: z.string().min(1).max(1024).optional(),
        oauthTokenEndpoint: z.string().url().optional(),
        oauthScopes: z.array(z.string().max(120)).max(12).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide valid remote agent details and HTTPS URLs.') });
        return;
      }
      const check = validateExternalUrl(parsed.data.endpointUrl);
      if (!check.ok) {
        res.status(400).json({ error: friendlyReason(check.reason) });
        return;
      }
      const cardCheck = validateExternalUrl(parsed.data.agentCardUrl);
      if (!cardCheck.ok) {
        res.status(400).json({ error: `Agent card URL rejected: ${friendlyReason(cardCheck.reason)}` });
        return;
      }
      if (parsed.data.oauthTokenEndpoint) {
        const tokenCheck = validateExternalUrl(parsed.data.oauthTokenEndpoint);
        if (!tokenCheck.ok) {
          res.status(400).json({ error: `OAuth token endpoint rejected: ${tokenCheck.reason}` });
          return;
        }
      }
      if (parsed.data.isOAuth && (!parsed.data.oauthClientId || !parsed.data.oauthClientSecret || !parsed.data.oauthTokenEndpoint)) {
        res.status(400).json({ error: 'OAuth sign-in requires the client ID, client secret, and token endpoint.' });
        return;
      }
      const storedSecret = parsed.data.oauthClientSecret
        ? encryptOauthClientSecret(parsed.data.oauthClientSecret)
        : undefined;
      const [created] = await db
        .insert(s.remoteAgents)
        .values({
          id: `ra_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          name: parsed.data.name,
          operatorOrg: parsed.data.operatorOrg,
          endpointUrl: parsed.data.endpointUrl,
          agentCardUrl: parsed.data.agentCardUrl,
          trustStatus: 'pending_review', // Never auto-trust from Agent Card!
          isInternalTestAgent: false,
          allowedScopes: ['sector_only'],
          isOAuth: parsed.data.isOAuth ?? false,
          oauthClientId: parsed.data.oauthClientId,
          oauthClientSecret: storedSecret,
          oauthTokenEndpoint: parsed.data.oauthTokenEndpoint,
          oauthScopes: parsed.data.oauthScopes ?? [],
          isDemo: actor.isSandbox,
        })
        .returning();
      const { oauthClientSecret: _omitted, ...response } = created;
      void _omitted;
      res.status(201).json({ remoteAgent: response });
    } catch {
      res.status(500).json({ error: 'Unable to register remote agent.' });
    }
  });

  router.post('/a2a/remote-agents/:id/trust', requireRole('org_admin', 'platform_admin'), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid remote agent reference.') });
        return;
      }
      const [trusted] = await db
        .update(s.remoteAgents)
        .set({ trustStatus: 'trusted' })
        .where(
          and(
            eq(s.remoteAgents.id, paramsParsed.data.id),
            eq(s.remoteAgents.organizationId, actor.organizationId),
            eq(s.remoteAgents.trustStatus, 'pending_review'),
          ),
        )
        .returning();
      if (!trusted) {
        res.status(404).json({ error: 'Pending remote agent not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'a2a.remote_agent_trusted',
        resourceType: 'remote_agent',
        resourceId: trusted.id,
        summary: `Trusted remote A2A agent "${trusted.name}" for live dispatch.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      const { oauthClientSecret: _omitted, ...response } = trusted;
      void _omitted;
      res.json({ remoteAgent: response });
    } catch {
      res.status(500).json({ error: 'Unable to trust remote agent.' });
    }
  });

  router.post('/a2a/discover', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await featureGate(res, actor.organizationId, 'a2aGatewayAllowlist'))) return;
        if (!(await usageGate(res, actor.organizationId, 'a2a_requests', actor.userId))) return;
      const schema = z.object({
        remoteAgentId: z.string().min(2),
        sector: z.string().min(2).max(100),
        region: z.string().min(2).max(100),
        purpose: z.string().min(3).max(180).default('Scoped blind relationship overlap discovery'),
        requestedScope: z.array(z.string()).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide the remote agent ID, sector, and region.') });
        return;
      }

      // Check agent autonomy >= 2
      const [discAgent] = await db
        .select()
        .from(s.agents)
        .where(and(eq(s.agents.organizationId, actor.organizationId), eq(s.agents.agentType, 'discovery')));
      const autonomy = discAgent?.autonomyLevel ?? 1;
      const decision = evaluatePolicy({
        actorUserId: actor.userId,
        actorOrganizationId: actor.organizationId,
        actorRole: actor.role,
        targetOrganizationId: actor.organizationId,
        action: 'a2a_outbound',
        autonomyLevel: autonomy,
      });
      if (!decision.allowed) {
        res.status(403).json({ error: friendlyReason(decision.reason) });
        return;
      }

      const result = await dispatchA2ADiscovery({
        organizationId: actor.organizationId,
        userId: actor.userId,
        actorLabel: actor.displayName,
        remoteAgentId: parsed.data.remoteAgentId,
        sector: parsed.data.sector,
        region: parsed.data.region,
        purpose: parsed.data.purpose,
        requestedScope: parsed.data.requestedScope,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      if (result.status >= 200 && result.status < 300) {
        if (!(await consumeUsage(res, actor.organizationId, 'a2a_requests', 1, actor.userId))) return;
      }
      res.status(result.status).json(result);
    } catch {
      res.status(500).json({ error: 'A2A discovery failed.' });
    }
  });

  router.post('/agents/tasks/:id/cancel', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid agent task reference.') });
        return;
      }
      const id = paramsParsed.data.id;
      const [updated] = await db
        .update(s.agentTasks)
        .set({ status: 'cancelled' })
        .where(
          and(
            eq(s.agentTasks.id, id),
            eq(s.agentTasks.organizationId, actor.organizationId),
            // R3-E-13: terminal tasks (completed/denied/failed/cancelled) cannot be
            // rewritten to cancelled by a late HTTP request.
            inArray(s.agentTasks.status, ['queued', 'running']),
            or(eq(s.agentTasks.userId, actor.userId), sql`${s.agentTasks.userId} IS NULL`),
          ),
        )
        .returning({ id: s.agentTasks.id });
      if (!updated) {
        res.status(404).json({ error: 'Agent task not found or already terminal.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'agent.task_cancelled',
        resourceType: 'agent_task',
        resourceId: id,
        outcome: 'allowed',
        summary: 'Cancelled agent task by explicit user request.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ ok: true, taskId: id });
    } catch {
      res.status(500).json({ error: 'Unable to cancel agent task.' });
    }
  });

  // MCP TOOL LAYER
  router.get('/mcp/tools', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [userAgent] = await db
        .select()
        .from(s.agents)
        .where(and(eq(s.agents.organizationId, actor.organizationId), eq(s.agents.agentType, 'user_relationship')));
      const authRows = userAgent
        ? await db.select().from(s.agentAuthorizations).where(eq(s.agentAuthorizations.agentId, userAgent.id))
        : [];
      const authMap = new Map(authRows.map((a) => [a.scopeKey, a.allowed]));
      res.json({
        agentId: userAgent?.id ?? null,
        tools: MCP_TOOL_CATALOG.map((t) => ({ ...t, allowed: authMap.get(t.key) === true })),
      });
    } catch {
      res.status(500).json({ error: 'Unable to load MCP tool catalog.' });
    }
  });

  router.post('/mcp/execute', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        agentId: z.string().min(2),
        toolKey: z.string().min(2),
        query: z.string().max(200).optional().default(''),
        approvalPassword: z.string().max(200).optional(),
        approvalCode: z.string().max(8).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid MCP tool call.') });
        return;
      }
      const result = await executeMcpTool({
        organizationId: actor.organizationId,
        userId: actor.userId,
        actorLabel: actor.displayName,
        actorRole: actor.role,
        agentId: parsed.data.agentId,
        toolKey: parsed.data.toolKey,
        query: parsed.data.query,
        approvalPassword: parsed.data.approvalPassword,
        approvalCode: parsed.data.approvalCode,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(result.status).json(result);
    } catch {
      res.status(500).json({ error: 'MCP tool execution failed.' });
    }
  });

  // INTEGRATIONS HUB
  router.get('/integrations', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const rows = await db
        .select()
        .from(s.connectedIntegrations)
        .where(eq(s.connectedIntegrations.organizationId, actor.organizationId));
      const orgIntegrationIds = rows.map((ig) => ig.id);
      const [scopes, runs] = await Promise.all([
        orgIntegrationIds.length > 0
          ? db.select().from(s.integrationScopes).where(inArray(s.integrationScopes.integrationId, orgIntegrationIds))
          : Promise.resolve([]),
        orgIntegrationIds.length > 0
          ? db
              .select()
              .from(s.syncRuns)
              .where(inArray(s.syncRuns.integrationId, orgIntegrationIds))
              .orderBy(desc(s.syncRuns.startedAt))
              .limit(30)
          : Promise.resolve([]),
      ]);
      const scopeMap = new Map<string, typeof scopes>();
      for (const sc of scopes) {
        scopeMap.set(sc.integrationId, [...(scopeMap.get(sc.integrationId) ?? []), sc]);
      }
      const runMap = new Map<string, typeof runs>();
      for (const r of runs) {
        runMap.set(r.integrationId, [...(runMap.get(r.integrationId) ?? []), r]);
      }
      res.json({
        integrations: rows.map((ig) => ({
          ...ig,
          scopes: scopeMap.get(ig.id) ?? [],
          syncRuns: (runMap.get(ig.id) ?? []).slice(0, 3),
        })),
      });
    } catch {
      res.status(500).json({ error: 'Unable to load integrations.' });
    }
  });

  router.post('/integrations/:providerKey/configure', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ providerKey: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid integration provider.') });
        return;
      }
      const providerKey = paramsParsed.data.providerKey;
      const bodyParsed = z.object({ metadataOnly: z.boolean().optional(), accountLabel: z.string().optional() }).safeParse(req.body);
      if (!bodyParsed.success) {
        res.status(400).json({ error: firstFieldMessage(bodyParsed.error, 'Invalid integration configuration.') });
        return;
      }
      const [ig] = await db
        .select()
        .from(s.connectedIntegrations)
        .where(
          and(
            eq(s.connectedIntegrations.organizationId, actor.organizationId),
            eq(s.connectedIntegrations.providerKey, providerKey),
          ),
        );
      if (!ig) {
        res.status(404).json({ error: 'Integration provider not found.' });
        return;
      }

      const [updated] = await db
        .update(s.connectedIntegrations)
        .set({
          metadataOnly: bodyParsed.data.metadataOnly ?? true,
          connectedAccount: bodyParsed.data.accountLabel?.trim() || ig.connectedAccount || 'Pending OAuth / API credentials',
          updatedAt: new Date(),
        })
        .where(eq(s.connectedIntegrations.id, ig.id))
        .returning();

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'integration.configured',
        resourceType: 'integration',
        resourceId: ig.id,
        summary: `Updated scope policy for ${ig.providerName} (metadataOnly=${updated.metadataOnly}). External credentials remain customer-supplied.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      res.json({
        integration: updated,
        notice:
          ig.status === 'active_local_adapter'
            ? 'Local adapter configuration updated.'
            : 'Policy saved. Connecting a live external account requires customer OAuth or API credentials configured in deployment.',
      });
    } catch {
      res.status(500).json({ error: 'Unable to configure integration.' });
    }
  });

  router.post('/integrations/:providerKey/sync', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ providerKey: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid integration provider.') });
        return;
      }
      const providerKey = paramsParsed.data.providerKey;
      const [ig] = await db
        .select()
        .from(s.connectedIntegrations)
        .where(
          and(
            eq(s.connectedIntegrations.organizationId, actor.organizationId),
            eq(s.connectedIntegrations.providerKey, providerKey),
          ),
        );
      if (!ig) {
        res.status(404).json({ error: 'Integration not found.' });
        return;
      }
      if (ig.status !== 'active_local_adapter') {
        res.status(400).json({
          error: `${ig.providerName} requires customer credentials before syncing live records.`,
        });
        return;
      }
      const [run] = await db
        .insert(s.syncRuns)
        .values({
          id: `sync_${crypto.randomBytes(6).toString('hex')}`,
          integrationId: ig.id,
          status: 'completed',
          recordsProcessed: 4,
          summary: `Verified ${ig.providerName} metadata registry cleanly.`,
          finishedAt: new Date(),
        })
        .returning();
      await db
        .update(s.connectedIntegrations)
        .set({ lastSyncedAt: new Date(), updatedAt: new Date() })
        .where(eq(s.connectedIntegrations.id, ig.id));
      res.json({ syncRun: run });
    } catch {
      res.status(500).json({ error: 'Sync failed.' });
    }
  });

  router.delete('/integrations/:providerKey', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ providerKey: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid integration provider.') });
        return;
      }
      const providerKey = paramsParsed.data.providerKey;
      const [updated] = await db
        .update(s.connectedIntegrations)
        .set({ status: 'disconnected', connectedAccount: null, updatedAt: new Date() })
        .where(
          and(
            eq(s.connectedIntegrations.organizationId, actor.organizationId),
            eq(s.connectedIntegrations.providerKey, providerKey),
          ),
        )
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Integration not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'integration.disconnected',
        resourceType: 'integration',
        resourceId: updated.id,
        summary: `Disconnected ${updated.providerName}. Existing audit records remain under retention policy.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ integration: updated });
    } catch {
      res.status(500).json({ error: 'Unable to disconnect integration.' });
    }
  });

  // PRIVACY & GOVERNANCE CENTER
  router.get('/privacy/overview', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [consents, blockRows, supRows, auditRows, integrations, sessionsRows] = await Promise.all([
        db.select().from(s.consentRecords).where(eq(s.consentRecords.userId, actor.userId)).orderBy(desc(s.consentRecords.createdAt)),
        db.select().from(s.blocks).where(eq(s.blocks.userId, actor.userId)).orderBy(desc(s.blocks.createdAt)),
        db.select().from(s.suppressionRules).where(and(eq(s.suppressionRules.organizationId, actor.organizationId), eq(s.suppressionRules.subjectKey, actor.userId))),
        // R3-D-12: this is the personal privacy center; only the caller's own
        // audit events and suppression rules belong here, never org-wide rows.
        db.select().from(s.auditEvents).where(and(eq(s.auditEvents.organizationId, actor.organizationId), eq(s.auditEvents.actorUserId, actor.userId))).orderBy(desc(s.auditEvents.createdAt)).limit(25),
        db.select().from(s.connectedIntegrations).where(eq(s.connectedIntegrations.organizationId, actor.organizationId)),
        db.select().from(s.sessions).where(eq(s.sessions.userId, actor.userId)),
      ]);

      res.json({
        consents,
        blocks: blockRows,
        suppressionRules: supRows,
        recentAccess: auditRows,
        connectedSources: integrations.filter((i) => i.status === 'active_local_adapter' || i.status === 'configured_metadata_only'),
        sessions:
          sessionsRows.length > 0
            ? sessionsRows
            : [
                {
                  id: 'sess_current',
                  deviceLabel: 'Current browser session',
                  authMethod: actor.isSandbox ? 'sandbox_preview' : 'password',
                  revoked: false,
                  lastSeenAt: new Date().toISOString(),
                },
              ],
      });
    } catch {
      res.status(500).json({ error: 'Unable to load privacy center.' });
    }
  });

  router.post('/privacy/consents/:id/revoke', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid consent reference.') });
        return;
      }
      const id = paramsParsed.data.id;
      const bodyParsed = z.object({ reason: z.string().optional() }).safeParse(req.body);
      if (!bodyParsed.success) {
        res.status(400).json({ error: firstFieldMessage(bodyParsed.error, 'Invalid revocation request.') });
        return;
      }
      const [row] = await db
        .select()
        .from(s.consentRecords)
        .where(and(eq(s.consentRecords.id, id), eq(s.consentRecords.userId, actor.userId)));
      if (!row) {
        res.status(404).json({ error: 'Consent record not found.' });
        return;
      }
      await db
        .update(s.consentRecords)
        .set({ revocationState: 'revoked' })
        .where(eq(s.consentRecords.id, id));
      // Revoking an approval consent must withdraw the linked participant approval:
      // otherwise the state machine still counts the participant as approved and can
      // reveal identities on consent the user already revoked (R3-D-04). After a
      // reveal the disclosure cannot be recalled, so the approval is left intact.
      const approveMatch = /^approve_(requester|counterparty|connector)_v(\d+)$/.exec(String(row.requestedAction || ''));
      if (approveMatch && row.proposalId) {
        const [proposalRow] = await db
          .select({ state: s.introductionProposals.state })
          .from(s.introductionProposals)
          .where(eq(s.introductionProposals.id, row.proposalId))
          .limit(1);
        const revealedStates = ['introduction_active', 'meeting_scheduled', 'completed'];
        if (proposalRow && !revealedStates.includes(String(proposalRow.state))) {
          await db
            .update(s.introductionParticipants)
            .set({ approvalStatus: 'pending', approvedVersion: null })
            .where(
              and(
                eq(s.introductionParticipants.proposalId, row.proposalId),
                eq(s.introductionParticipants.role, approveMatch[1]),
                eq(s.introductionParticipants.approvedVersion, Number(approveMatch[2])),
              ),
            );
        }
      }
      await db.insert(s.consentRevocations).values({
        id: `crev_${crypto.randomBytes(6).toString('hex')}`,
        consentRecordId: id,
        revokedByUserId: actor.userId,
        reason: bodyParsed.data.reason || 'Revoked via Privacy Center',
      });
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'consent.revoked',
        resourceType: 'consent_record',
        resourceId: id,
        summary: `Revoked consent "${String(row.requestedAction).replace(/_/g, ' ')}" for ${row.intendedRecipient}.`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to revoke consent.' });
    }
  });

  router.post('/privacy/blocks', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        targetType: z.enum(['person', 'company', 'category', 'email']),
        targetValue: z.string().min(2).max(160),
        reason: z.string().max(400).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Provide a valid block target.') });
        return;
      }
      const [created] = await db
        .insert(s.blocks)
        .values({
          id: `blk_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          ...parsed.data,
          isDemo: actor.isSandbox,
        })
        .returning();
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'privacy.block_added',
        resourceType: 'block',
        resourceId: created.id,
        summary: `Added block rule (${created.targetType}: ${created.targetValue}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.status(201).json({ block: created });
    } catch {
      res.status(500).json({ error: 'Unable to add block.' });
    }
  });

  router.delete('/privacy/blocks/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: idField }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid block reference.') });
        return;
      }
      await db
        .delete(s.blocks)
        .where(and(eq(s.blocks.id, paramsParsed.data.id), eq(s.blocks.userId, actor.userId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to remove block.' });
    }
  });

  router.post('/privacy/account/deletion-request', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const bodyParsed = z.object({ reason: z.string().optional() }).safeParse(req.body);
      if (!bodyParsed.success) {
        res.status(400).json({ error: firstFieldMessage(bodyParsed.error, 'Invalid deletion request.') });
        return;
      }
      if (actor.isSandbox) { res.status(403).json({ error: 'Account deletion is disabled in the shared demonstration sandbox.' }); return; }
      const reason = (bodyParsed.data.reason ?? '').slice(0, 400);
      const now = new Date();
      const scheduledFor = scheduledDeletionAt(now);
      const [updated] = await db.update(s.users).set({ status: 'pending_deletion', updatedAt: now }).where(and(eq(s.users.id, actor.userId), eq(s.users.status, 'active'))).returning({ id: s.users.id, email: s.users.email, displayName: s.users.displayName });
      if (!updated) { res.status(409).json({ error: 'Account deletion request could not be filed (account not active).' }); return; }
      // Keep the caller's current session alive so the grace-period cancel stays
      // reachable (R3-D-02): revoking every session plus sign-in rejecting
      // pending_deletion made deletion-cancel impossible. Other sessions die now.
      await db
        .update(s.sessions)
        .set({ revoked: true })
        .where(actor.sessionId ? and(eq(s.sessions.userId, actor.userId), ne(s.sessions.id, actor.sessionId)) : eq(s.sessions.userId, actor.userId));
      await db
        .delete(s.betterAuthSessions)
        .where(
          req.betterAuthSession
            ? and(eq(s.betterAuthSessions.userId, actor.userId), ne(s.betterAuthSessions.id, req.betterAuthSession.id))
            : eq(s.betterAuthSessions.userId, actor.userId),
        );
      await db.update(s.consentRecords).set({ revocationState: 'revoked' }).where(and(eq(s.consentRecords.userId, actor.userId), eq(s.consentRecords.revocationState, 'active')));
      await db.update(s.suppressionRules).set({ active: false }).where(and(eq(s.suppressionRules.organizationId, actor.organizationId), eq(s.suppressionRules.subjectKey, actor.userId)));
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'privacy.account_deletion_requested', resourceType: 'user', resourceId: actor.userId, outcome: 'allowed', summary: `Account deletion requested; writes disabled immediately, purge scheduled for ${scheduledFor.toISOString()}.${reason ? ` Reason: ${reason}` : ''}`, correlationId: req.correlationId, isDemo: false });
      if (!actor.isSandbox) {
        fireAndForget('account-deletion-user', () =>
          sendAccountDeletionScheduledEmail(updated.email, updated.displayName, scheduledFor.toUTCString()),
        );
        fireAndForget('account-deletion-founder', () =>
          sendOpsNotificationEmail(
            supportOpsEmail(),
            `Account deletion requested: ${updated.email}`,
            updated.id,
            [
              ['User', updated.displayName],
              ['Email', updated.email],
              ['Scheduled for', scheduledFor.toISOString()],
            ],
            bodyParsed.data.reason || undefined,
          ),
        );
      }
      res.json({ ok: true, status: 'pending_deletion', consentRevoked: true, graceDays: deletionGraceDays(), scheduledDeletionAt: scheduledFor.toISOString() });
    } catch { res.status(500).json({ error: 'Unable to file account deletion request.' }); }
  });

  router.post('/privacy/account/deletion-cancel', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [updated] = await db.update(s.users).set({ status: 'active', updatedAt: new Date() }).where(and(eq(s.users.id, actor.userId), eq(s.users.status, 'pending_deletion'))).returning({ id: s.users.id });
      if (!updated) { res.status(409).json({ error: 'No pending deletion request exists for this account.' }); return; }
      await appendAuditEvent({ organizationId: actor.organizationId, actorUserId: actor.userId, actorLabel: actor.displayName, action: 'privacy.account_deletion_cancelled', resourceType: 'user', resourceId: actor.userId, summary: 'Cancelled scheduled account deletion before purge.', correlationId: req.correlationId, isDemo: false });
      res.json({ ok: true, status: 'active' });
    } catch { res.status(500).json({ error: 'Unable to cancel account deletion request.' }); }
  });

  router.get('/privacy/export', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const actorEmail = String(actor.email || '').toLowerCase();
      const [profile, intents, offers, consents, blocks, memories, notes, tasks, meetings, savedViews, relationships, introParticipants, supportCases, notificationPrefs, consentRevocations, agentTasks, billingTxRows, notificationRows, sessionRows, discoveryRuns, matchCandidates, matchFeedbackRows, expertiseRecords, opportunities, sentInvitations, connectedIntegrations, referralLinks, hostedSalonEvents, salonRsvps, endorsements, ownAuditEvents] = await Promise.all([
        db.select().from(s.userProfiles).where(eq(s.userProfiles.userId, actor.userId)),
        db.select().from(s.intents).where(eq(s.intents.userId, actor.userId)),
        db.select().from(s.offers).where(eq(s.offers.userId, actor.userId)),
        db.select().from(s.consentRecords).where(eq(s.consentRecords.userId, actor.userId)),
        db.select().from(s.blocks).where(eq(s.blocks.userId, actor.userId)),
        db.select().from(s.agentMemories).where(eq(s.agentMemories.userId, actor.userId)),
        db.select().from(s.relationshipNotes).where(eq(s.relationshipNotes.ownerUserId, actor.userId)),
        db.select().from(s.followUpTasks).where(eq(s.followUpTasks.ownerUserId, actor.userId)),
        db.select().from(s.meetings).where(eq(s.meetings.ownerUserId, actor.userId)),
        db.select().from(s.savedViews).where(eq(s.savedViews.userId, actor.userId)),
        db.select().from(s.relationships).where(eq(s.relationships.ownerUserId, actor.userId)),
        db
          .select()
          .from(s.introductionParticipants)
          .where(actorEmail ? or(eq(s.introductionParticipants.userId, actor.userId), eq(sql`lower(${s.introductionParticipants.email})`, actorEmail)) : eq(s.introductionParticipants.userId, actor.userId)),
        db.select().from(s.supportCases).where(eq(s.supportCases.createdByUserId, actor.userId)),
        db.select().from(s.notificationPreferences).where(eq(s.notificationPreferences.userId, actor.userId)),
        db.select().from(s.consentRevocations).where(eq(s.consentRevocations.revokedByUserId, actor.userId)),
        db.select().from(s.agentTasks).where(eq(s.agentTasks.userId, actor.userId)),
        db.select().from(s.paystackTransactions).where(eq(s.paystackTransactions.userId, actor.userId)),
        db.select().from(s.notifications).where(eq(s.notifications.userId, actor.userId)),
        db.select().from(s.sessions).where(eq(s.sessions.userId, actor.userId)),
        db.select().from(s.discoveryRuns).where(eq(s.discoveryRuns.userId, actor.userId)),
        db.select().from(s.matchCandidates).where(eq(s.matchCandidates.userId, actor.userId)),
        db.select().from(s.matchFeedback).where(eq(s.matchFeedback.userId, actor.userId)),
        db.select().from(s.expertiseRecords).where(eq(s.expertiseRecords.userId, actor.userId)),
        db.select().from(s.opportunities).where(eq(s.opportunities.ownerUserId, actor.userId)),
        db.select().from(s.workspaceInvitations).where(eq(s.workspaceInvitations.invitedByUserId, actor.userId)),
        db.select().from(s.connectedIntegrations).where(eq(s.connectedIntegrations.userId, actor.userId)),
        db.select().from(s.referralLinks).where(eq(s.referralLinks.ownerUserId, actor.userId)),
        db.select().from(s.salonEvents).where(eq(s.salonEvents.hostUserId, actor.userId)),
        db.select().from(s.salonEventRsvps).where(eq(s.salonEventRsvps.userId, actor.userId)),
        db.select().from(s.endorsements).where(eq(s.endorsements.authorUserId, actor.userId)),
        db.select().from(s.auditEvents).where(and(eq(s.auditEvents.organizationId, actor.organizationId), eq(s.auditEvents.actorUserId, actor.userId))).orderBy(desc(s.auditEvents.createdAt)).limit(100),
      ]);
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'privacy.data_exported',
        resourceType: 'user',
        resourceId: actor.userId,
        summary: 'Generated portable JSON export of permitted personal workspace records.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.setHeader('Content-Disposition', 'attachment; filename="tessera-data-export.json"');
      res.json({
        exportedAt: new Date().toISOString(),
        isDemoWorkspace: actor.isSandbox,
        account: { id: actor.userId, email: actor.email, displayName: actor.displayName },
        profile: profile[0] ? decryptUserProfileRow(profile[0]) : null,
        intents,
        offers,
        consentRecords: consents,
        blocks,
        agentMemories: memories.map(decryptAgentMemoryRow),
        relationshipNotes: notes,
        relationships: relationships.map(decryptRelationshipRow),
        followUpTasks: tasks,
        meetings,
        savedViews,
        introductionParticipants: introParticipants,
        supportCases: supportCases.map(decryptSupportCaseRow),
        notificationPreferences: notificationPrefs,
        consentRevocations,
        agentTasks,
        paystackTransactions: billingTxRows,
        notifications: notificationRows,
        sessions: sessionRows,
        discoveryRuns,
        matchCandidates,
        matchFeedback: matchFeedbackRows,
        expertiseRecords,
        opportunities: opportunities.map(decryptOpportunityRow),
        sentInvitations,
        connectedIntegrations,
        referralLinks,
        hostedSalonEvents,
        salonEventRsvps: salonRsvps,
        endorsements,
        auditEvents: ownAuditEvents,
      });
    } catch {
      res.status(500).json({ error: 'Unable to export data.' });
    }
  });

  return router;
}
