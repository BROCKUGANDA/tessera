import crypto from 'node:crypto';
import { and, eq, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { evaluatePolicy, type RoleKey } from '../../domain/policyEngine.ts';
import { humanApprovalGate, taskBudgetGate } from '../../domain/edgeFallbacks.ts';
import { appendAuditEvent } from './audit.ts';
import { verifyPasskeyEnrollmentProof } from './passkeyEnrollment.ts';

export interface McpToolDefinition {
  key: string;
  name: string;
  protocol: 'mcp';
  description: string;
  sensitivity: 'metadata' | 'directory' | 'calendar_freebusy' | 'sensitive_content';
  inputHint: string;
}

export const MCP_TOOL_CATALOG: McpToolDefinition[] = [
  {
    key: 'internal_graph_search',
    name: 'Internal Relationship Graph Search',
    protocol: 'mcp',
    description: 'Search authorized organization nodes and verified provenance metadata (excludes private_agent and never_match records).',
    sensitivity: 'metadata',
    inputHint: 'Industry or keyword (e.g. Climate)',
  },
  {
    key: 'calendar_freebusy_lookup',
    name: 'Calendar Free/Busy Availability',
    protocol: 'mcp',
    description: 'Read non-identifying open time windows for introduction scheduling without reading event titles.',
    sensitivity: 'calendar_freebusy',
    inputHint: 'Date range (e.g. Next 5 business days)',
  },
  {
    key: 'crm_account_lookup',
    name: 'CRM Account Metadata Lookup',
    protocol: 'mcp',
    description: 'Fetch organization stage and sector metadata without pulling raw email threads or private notes.',
    sensitivity: 'directory',
    inputHint: 'Organization name (e.g. Solstice)',
  },
  {
    key: 'email_body_read',
    name: 'Raw Email Body Reader',
    protocol: 'mcp',
    description: 'Restricted tool for reading full message bodies. Disabled by default under least-privilege policy.',
    sensitivity: 'sensitive_content',
    inputHint: 'Thread identifier',
  },
];

export async function executeMcpTool(params: {
  organizationId: string;
  userId: string;
  actorLabel: string;
  actorRole: RoleKey;
  agentId: string;
  toolKey: string;
  query: string;
  approvalPassword?: string;
  approvalCode?: string;
  humanApproved?: boolean;
  correlationId?: string;
  isDemo?: boolean;
}) {
  const tool = MCP_TOOL_CATALOG.find((t) => t.key === params.toolKey);
  if (!tool) {
    return { ok: false, status: 404, error: 'Unknown MCP tool.' };
  }

  // R3-E-02: enforce the agent's monthly task budget before doing any work, and
  // consume one unit atomically so concurrent calls cannot overshoot.
  const [agentRow] = await db
    .select({
      id: s.agents.id,
      status: s.agents.status,
      monthlyTaskBudget: s.agents.monthlyTaskBudget,
      tasksUsedThisMonth: s.agents.tasksUsedThisMonth,
      updatedAt: s.agents.updatedAt,
    })
    .from(s.agents)
    .where(and(eq(s.agents.id, params.agentId), eq(s.agents.organizationId, params.organizationId)))
    .limit(1);
  if (!agentRow) {
    return { ok: false, status: 404, error: 'Agent not found in this workspace.' };
  }
  if (agentRow.status !== 'active') {
    return { ok: false, status: 403, error: 'Agent is not active; task execution is disabled.' };
  }
  const now = new Date();
  const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const usedThisPeriod =
    agentRow.updatedAt && new Date(agentRow.updatedAt).getTime() >= periodStart.getTime()
      ? agentRow.tasksUsedThisMonth
      : 0;
  const budgetDecision = taskBudgetGate(agentRow.monthlyTaskBudget, usedThisPeriod, 1);
  if (!budgetDecision.ok) {
    return { ok: false, status: 429, error: budgetDecision.reason, code: budgetDecision.code };
  }
  const [charged] = await db
    .update(s.agents)
    .set({
      tasksUsedThisMonth: sql`CASE WHEN ${s.agents.updatedAt} < ${periodStart} THEN 1 ELSE ${s.agents.tasksUsedThisMonth} + 1 END`,
      updatedAt: now,
    })
    .where(
      and(
        eq(s.agents.id, params.agentId),
        eq(s.agents.organizationId, params.organizationId),
        or(
          sql`${s.agents.updatedAt} < ${periodStart}`,
          sql`${s.agents.tasksUsedThisMonth} < ${s.agents.monthlyTaskBudget}`,
        ),
      ),
    )
    .returning({ id: s.agents.id });
  if (!charged) {
    return { ok: false, status: 429, error: 'Agent monthly task budget was exhausted by a concurrent task.', code: 'BUDGET_EXCEEDED' };
  }

  const authRows = await db
    .select()
    .from(s.agentAuthorizations)
    .where(
      and(
        eq(s.agentAuthorizations.agentId, params.agentId),
        eq(s.agentAuthorizations.scopeKey, params.toolKey),
      ),
    );
  const authRecord = authRows[0] ?? null;
  const scopeRequiresHumanApproval = authRecord?.requiresHumanApproval === true;

  // E-08: human approval is NEVER trusted from the client-supplied boolean.
  // A human-only scope requires a server-verified step-up proof (password or
  // TOTP) from the acting user before it may execute.
  let humanApprovedVerified = false;
  if (scopeRequiresHumanApproval) {
    const [userRow] = await db
      .select({
        id: s.users.id,
        mfaEnabled: s.users.mfaEnabled,
        mfaSecret: s.users.mfaSecret,
        passwordHash: s.users.passwordHash,
        passwordSalt: s.users.passwordSalt,
      })
      .from(s.users)
      .where(eq(s.users.id, params.userId))
      .limit(1);
    if (userRow) {
      const proof = await verifyPasskeyEnrollmentProof(userRow, {
        currentPassword: params.approvalPassword,
        code: params.approvalCode,
      });
      humanApprovedVerified = proof.ok;
    }
  } else {
    // Non-human-only scopes do not need approval; honour the gate as passing.
    humanApprovedVerified = true;
  }

  const toolAllowed = authRecord?.allowed === true;
  const humanGate = humanApprovalGate(
    authRecord ? { allowed: authRecord.allowed, requiresHumanApproval: authRecord.requiresHumanApproval } : null,
    humanApprovedVerified,
  );

  const decision = evaluatePolicy({
    actorUserId: params.userId,
    actorOrganizationId: params.organizationId,
    actorRole: params.actorRole,
    targetOrganizationId: params.organizationId,
    action: 'mcp_tool_call',
    toolAllowed,
  });

  const taskId = `tsk_${crypto.randomBytes(6).toString('hex')}`;
  const traceId = `tr_${crypto.randomBytes(4).toString('hex')}`;

  const gateDenied = !decision.allowed || !humanGate.ok;
  const gateReason = !humanGate.ok ? humanGate.reason : decision.reason;
  const gateCode = !humanGate.ok ? humanGate.code : decision.code;
  if (gateDenied) {
    await db.insert(s.agentTasks).values({
      id: taskId,
      organizationId: params.organizationId,
      agentId: params.agentId,
      userId: params.userId,
      traceId,
      taskType: 'mcp_tool_call',
      purpose: `Invoke MCP tool ${tool.name}`,
      source: 'Agent Control Center',
      status: 'denied',
      policyCheckResult: 'denied',
      summary: gateReason,
      isDemo: params.isDemo ?? false,
    });
    await db.insert(s.agentToolCalls).values({
      id: `tc_${crypto.randomBytes(6).toString('hex')}`,
      taskId,
      agentId: params.agentId,
      toolName: params.toolKey,
      protocol: 'mcp',
      authorized: false,
      status: 'denied',
      inputSummary: params.query.slice(0, 120),
      outputSummary: gateReason,
    });
    await appendAuditEvent({
      organizationId: params.organizationId,
      actorUserId: params.userId,
      actorLabel: params.actorLabel,
      action: 'mcp.tool_denied',
      resourceType: 'agent',
      resourceId: params.agentId,
      outcome: 'denied',
      summary: `Denied MCP tool "${params.toolKey}": ${gateReason}`,
      correlationId: params.correlationId,
      isDemo: params.isDemo,
    });
    return { ok: false, status: 403, error: gateReason, code: gateCode, traceId };
  }

  let result: unknown = {};
  const q = params.query.trim().toLowerCase();
  if (params.toolKey === 'internal_graph_search') {
    const rows = await db
      .select({
        id: s.people.id,
        anonymizedDescriptor: s.people.anonymizedDescriptor,
        industry: s.people.industry,
        region: s.people.region,
        verificationStatus: s.people.verificationStatus,
        visibilityScope: s.people.visibilityScope,
      })
      .from(s.people)
      .where(eq(s.people.organizationId, params.organizationId));
    const filtered = rows
      .filter((r) => r.visibilityScope === 'public' || r.visibilityScope === 'approved_network')
      .filter(
        (r) =>
          !q ||
          r.industry.toLowerCase().includes(q) ||
          r.anonymizedDescriptor.toLowerCase().includes(q) ||
          r.region.toLowerCase().includes(q),
      )
      .slice(0, 6);
    result = { matches: filtered, totalScanned: rows.length, excludedPrivate: true };
  } else if (params.toolKey === 'calendar_freebusy_lookup') {
    result = {
      note: 'Metadata-only availability slots (no external calendar OAuth connected yet; showing default preference windows).',
      windows: [
        'Tue, Dec 22 · 10:00–10:30 GMT',
        'Wed, Dec 23 · 14:30–15:00 GMT',
        'Thu, Dec 24 · 09:30–10:00 GMT',
      ],
    };
  } else if (params.toolKey === 'crm_account_lookup') {
    const rows = await db
      .select({
        id: s.companies.id,
        name: s.companies.name,
        industry: s.companies.industry,
        stage: s.companies.stage,
        region: s.companies.region,
      })
      .from(s.companies)
      .where(eq(s.companies.organizationId, params.organizationId));
    result = {
      accounts: rows.filter((c) => !q || c.name.toLowerCase().includes(q) || c.industry.toLowerCase().includes(q)).slice(0, 5),
    };
  } else if (params.toolKey === 'email_body_read') {
    result = {
      note: 'No live email body provider is connected. Connect Google Workspace or Microsoft 365 with explicit content scope to query messages.',
      messages: [],
    };
  }

  await db.insert(s.agentTasks).values({
    id: taskId,
    organizationId: params.organizationId,
    agentId: params.agentId,
    userId: params.userId,
    traceId,
    taskType: 'mcp_tool_call',
    purpose: `Invoke MCP tool ${tool.name}`,
    source: 'Agent Control Center',
    status: 'completed',
    policyCheckResult: 'allowed',
    summary: `Executed ${tool.name} safely within authorized metadata scope.`,
    latencyMs: 28,
    isDemo: params.isDemo ?? false,
  });
  await db.insert(s.agentToolCalls).values({
    id: `tc_${crypto.randomBytes(6).toString('hex')}`,
    taskId,
    agentId: params.agentId,
    toolName: params.toolKey,
    protocol: 'mcp',
    authorized: true,
    status: 'succeeded',
    inputSummary: params.query.slice(0, 120),
    outputSummary: JSON.stringify(result).slice(0, 240),
  });
  await appendAuditEvent({
    organizationId: params.organizationId,
    actorUserId: params.userId,
    actorLabel: params.actorLabel,
    action: 'mcp.tool_executed',
    resourceType: 'agent',
    resourceId: params.agentId,
    outcome: 'allowed',
    summary: `Executed MCP tool "${params.toolKey}" (trace ${traceId}).`,
    correlationId: params.correlationId,
    isDemo: params.isDemo,
  });

  return { ok: true, status: 200, traceId, tool: tool.name, result };
}
