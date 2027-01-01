import crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';

export const DEFAULT_AGENT_CAPABILITIES: Record<string, Array<{ capabilityKey: string; description: string }>> = {
  user_relationship: [
    { capabilityKey: 'relationship_brief', description: 'Draft cited relationship briefings from authorized signals.' },
    { capabilityKey: 'home_summary', description: 'Summarize decisions, objectives and recent activity.' },
    { capabilityKey: 'follow_up_drafting', description: 'Draft follow-up correspondence for human review.' },
  ],
  intent_structuring: [
    { capabilityKey: 'intent_extraction', description: 'Convert natural-language objectives into structured fields.' },
    { capabilityKey: 'constraint_validation', description: 'Detect missing fields and conflicting constraints.' },
  ],
  discovery: [
    { capabilityKey: 'candidate_search', description: 'Search authorized internal and federated candidate pools.' },
    { capabilityKey: 'graph_expansion', description: 'Find connector paths through the relationship graph.' },
    { capabilityKey: 'suppression_filtering', description: 'Exclude blocked, suppressed and never-match entities.' },
  ],
  match_evaluation: [
    { capabilityKey: 'signal_scoring', description: 'Score nine weighted compatibility signals with provenance.' },
    { capabilityKey: 'explanation_generation', description: 'Explain match signals without authorizing disclosure.' },
  ],
  relationship_context: [
    { capabilityKey: 'path_analysis', description: 'Evaluate intermediary path strength and hop counts.' },
    { capabilityKey: 'provenance_aggregation', description: 'Aggregate evidence freshness and confidence.' },
  ],
  consent_coordination: [
    { capabilityKey: 'proposal_drafting', description: 'Draft anonymized proposal summaries for blind approval.' },
    { capabilityKey: 'consent_tracking', description: 'Track participant and connector approvals by version.' },
  ],
  intro_coordination: [
    { capabilityKey: 'brief_generation', description: 'Generate post-reveal introduction briefs.' },
    { capabilityKey: 'meeting_preparation', description: 'Prepare meeting agenda and prep dossiers.' },
  ],
  enterprise_governance: [
    { capabilityKey: 'audit_summary', description: 'Summarize audit activity and policy conflicts.' },
    { capabilityKey: 'policy_conflict_review', description: 'Surface stale integrations and governance conflicts.' },
  ],
};

type AgentRow = {
  id: string;
  agentType: string;
  modelId: string;
  isDemo: boolean;
};

export async function ensureAgentRegistry(agent: AgentRow): Promise<void> {
  const [capCount] = await db
    .select({ count: s.agentCapabilities.id })
    .from(s.agentCapabilities)
    .where(eq(s.agentCapabilities.agentId, agent.id))
    .limit(1);
  if (!capCount) {
    const defaults = DEFAULT_AGENT_CAPABILITIES[agent.agentType] ?? [
      { capabilityKey: 'agent_core', description: 'Core agent task execution within authorized scope.' },
    ];
    for (const cap of defaults) {
      await db
        .insert(s.agentCapabilities)
        .values({
          id: `acap_${crypto.randomBytes(6).toString('hex')}`,
          agentId: agent.id,
          capabilityKey: cap.capabilityKey,
          description: cap.description,
          enabled: true,
          isDemo: agent.isDemo,
        })
        .onConflictDoNothing();
    }
  }
  const [verCount] = await db
    .select({ id: s.agentVersions.id })
    .from(s.agentVersions)
    .where(eq(s.agentVersions.agentId, agent.id))
    .limit(1);
  if (!verCount) {
    const version = '1.0.0';
    await db
      .insert(s.agentVersions)
      .values({
        id: `aver_${crypto.randomBytes(6).toString('hex')}`,
        agentId: agent.id,
        version,
        promptHash: crypto.createHash('sha256').update(`${agent.agentType}:${agent.modelId}:${version}`).digest('hex'),
        modelId: agent.modelId,
        notes: 'Initial baseline version',
        isDemo: agent.isDemo,
      })
      .onConflictDoNothing();
  }
}

export async function listAgentRegistry(orgId: string) {
  const agents = await db.select().from(s.agents).where(eq(s.agents.organizationId, orgId)).orderBy(s.agents.name);
  if (agents.length === 0) return [];
  const ids = agents.map((a) => a.id);
  for (const agent of agents) {
    await ensureAgentRegistry({
      id: agent.id,
      agentType: agent.agentType,
      modelId: agent.modelId,
      isDemo: agent.isDemo,
    });
  }
  const [capabilities, versions] = await Promise.all([
    db.select().from(s.agentCapabilities).where(inArray(s.agentCapabilities.agentId, ids)),
    db.select().from(s.agentVersions).where(inArray(s.agentVersions.agentId, ids)),
  ]);
  return agents.map((agent) => ({
    ...agent,
    capabilities: capabilities.filter((c) => c.agentId === agent.id).sort((a, b) => a.capabilityKey.localeCompare(b.capabilityKey)),
    versions: versions
      .filter((v) => v.agentId === agent.id)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
  }));
}

export async function setCapabilityEnabled(orgId: string, capabilityId: string, enabled: boolean) {
  const [row] = await db
    .select({ id: s.agentCapabilities.id })
    .from(s.agentCapabilities)
    .innerJoin(s.agents, eq(s.agentCapabilities.agentId, s.agents.id))
    .where(and(eq(s.agentCapabilities.id, capabilityId), eq(s.agents.organizationId, orgId)))
    .limit(1);
  if (!row) return null;
  const [updated] = await db
    .update(s.agentCapabilities)
    .set({ enabled })
    .where(eq(s.agentCapabilities.id, capabilityId))
    .returning();
  return updated ?? null;
}

export async function addAgentCapability(
  orgId: string,
  agentId: string,
  capabilityKey: string,
  description: string,
): Promise<{ ok: true; capability: typeof s.agentCapabilities.$inferSelect } | { ok: false; code: 'AGENT_NOT_FOUND' | 'CAPABILITY_EXISTS' }> {
  const [agent] = await db
    .select({ id: s.agents.id, isDemo: s.agents.isDemo })
    .from(s.agents)
    .where(and(eq(s.agents.id, agentId), eq(s.agents.organizationId, orgId)))
    .limit(1);
  if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND' };
  const [inserted] = await db
    .insert(s.agentCapabilities)
    .values({
      id: `acap_${crypto.randomBytes(6).toString('hex')}`,
      agentId,
      capabilityKey,
      description,
      enabled: true,
      isDemo: agent.isDemo,
    })
    .onConflictDoNothing()
    .returning();
  if (!inserted) return { ok: false, code: 'CAPABILITY_EXISTS' };
  return { ok: true, capability: inserted };
}

export async function publishAgentVersion(
  orgId: string,
  agentId: string,
  version: string,
  notes: string,
): Promise<{ ok: true; version: typeof s.agentVersions.$inferSelect } | { ok: false; code: 'AGENT_NOT_FOUND' | 'VERSION_EXISTS' }> {
  const [agent] = await db
    .select()
    .from(s.agents)
    .where(and(eq(s.agents.id, agentId), eq(s.agents.organizationId, orgId)))
    .limit(1);
  if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND' };
  const [inserted] = await db
    .insert(s.agentVersions)
    .values({
      id: `aver_${crypto.randomBytes(6).toString('hex')}`,
      agentId,
      version,
      promptHash: crypto.createHash('sha256').update(`${agent.agentType}:${agent.modelId}:${version}`).digest('hex'),
      modelId: agent.modelId,
      notes,
      isDemo: agent.isDemo,
    })
    .onConflictDoNothing()
    .returning();
  if (!inserted) return { ok: false, code: 'VERSION_EXISTS' };
  return { ok: true, version: inserted };
}
