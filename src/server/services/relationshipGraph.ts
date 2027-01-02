import crypto from 'node:crypto';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthActor } from '../middleware/auth.ts';
import { bestPaths, buildGraph, type GraphPath, type GraphEdge, type WeightedAdjacency } from '../../domain/graphEngine.ts';
import { aggregateEvidenceConfidence, computeRelationshipHealth } from '../../domain/relationshipEngine.ts';
import { sanitizeUntrustedText } from '../../domain/matchEngine.ts';
import { confidentialEnterpriseAuthorized } from '../../domain/policyEngine.ts';

export interface ActorGraph {
  graph: WeightedAdjacency;
  people: Map<string, typeof s.people.$inferSelect>;
  companies: Map<string, typeof s.companies.$inferSelect>;
  selfId: string | null;
  edges: GraphEdge[];
}

function normalizedPersonFields(
  actor: AuthActor,
  profile: typeof s.userProfiles.$inferSelect | null,
): {
  fullName: string;
  anonymizedDescriptor: string;
  title: string;
  industry: string;
  region: string;
  expertise: string[];
  availability: string;
  verificationStatus: string;
} {
  const title = (profile?.title || 'Member').slice(0, 120);
  const industry = profile?.industries?.[0] || 'Professional Network';
  const region = profile?.regions?.[0] || 'Global';
  const availability = profile?.availabilityStatus === 'open' ? 'open' : 'selective';
  const verificationStatus = profile?.verificationStatus === 'verified' ? 'confirmed' : 'user_declared';
  return {
    fullName: profile?.fullName || actor.displayName,
    anonymizedDescriptor: sanitizeUntrustedText(`${title} · ${industry}`, 160),
    title,
    industry,
    region,
    expertise: profile?.expertise ?? [],
    availability,
    verificationStatus,
  };
}

/**
 * Ensures the signed-in user has a person node in the organization graph.
 * Real accounts previously had no self node, so relationship paths and
 * connectors were always empty for them.
 */
export async function ensureSelfPerson(actor: AuthActor): Promise<{ id: string; created: boolean }> {
  const [existing] = await db
    .select({ id: s.people.id })
    .from(s.people)
    .where(and(eq(s.people.organizationId, actor.organizationId), eq(s.people.linkedUserId, actor.userId)))
    .limit(1);
  if (existing) return { id: existing.id, created: false };
  const [profile] = await db.select().from(s.userProfiles).where(eq(s.userProfiles.userId, actor.userId)).limit(1);
  const fields = normalizedPersonFields(actor, profile ?? null);
  const id = `per_${crypto.randomBytes(6).toString('hex')}`;
  await db.insert(s.people).values({
    id,
    organizationId: actor.organizationId,
    linkedUserId: actor.userId,
    fullName: fields.fullName,
    anonymizedDescriptor: fields.anonymizedDescriptor,
    title: fields.title,
    email: actor.email,
    seniority: 'Partner',
    industry: fields.industry,
    region: fields.region,
    expertise: fields.expertise,
    declaredOffers: [],
    declaredNeeds: [],
    availability: fields.availability,
    nodeKind: 'person',
    visibilityScope: 'approved_network',
    ownerUserId: actor.userId,
    source: 'user_declared',
    verificationStatus: fields.verificationStatus,
    isFederated: false,
    isDemo: actor.isSandbox,
  }).onConflictDoNothing();
  return { id, created: true };
}

/** Keeps the self person node in sync after profile edits. */
export async function syncSelfPersonFromProfile(actor: AuthActor): Promise<void> {
  const { id } = await ensureSelfPerson(actor);
  const [profile] = await db.select().from(s.userProfiles).where(eq(s.userProfiles.userId, actor.userId)).limit(1);
  if (!profile) return;
  const fields = normalizedPersonFields(actor, profile);
  await db
    .update(s.people)
    .set({
      fullName: fields.fullName,
      anonymizedDescriptor: fields.anonymizedDescriptor,
      title: fields.title,
      email: actor.email,
      industry: fields.industry,
      region: fields.region,
      expertise: fields.expertise,
      availability: fields.availability,
      verificationStatus: fields.verificationStatus,
    })
    .where(and(eq(s.people.id, id), eq(s.people.organizationId, actor.organizationId)));
}

/** Loads the authorized relationship graph for the actor's organization. */
export async function loadActorGraph(actor: AuthActor): Promise<ActorGraph> {
  await ensureSelfPerson(actor);
  const [ppl, cos, rels] = await Promise.all([
    db.select().from(s.people).where(eq(s.people.organizationId, actor.organizationId)),
    db.select().from(s.companies).where(eq(s.companies.organizationId, actor.organizationId)),
    db.select().from(s.relationships).where(eq(s.relationships.organizationId, actor.organizationId)),
  ]);
  const confidentialOk = confidentialEnterpriseAuthorized(actor);
  const visiblePeople = ppl.filter(
    (p) =>
      p.visibilityScope !== 'never_match' &&
      (p.visibilityScope !== 'private_agent' || p.ownerUserId === actor.userId) &&
      (p.visibilityScope !== 'confidential_enterprise' || confidentialOk),
  );
  const visibleIds = new Set(visiblePeople.map((p) => p.id));
  const visibleEdges = rels.filter(
    (r) =>
      visibleIds.has(r.fromPersonId) &&
      visibleIds.has(r.toPersonId) &&
      (r.visibilityScope !== 'private_agent' || r.ownerUserId === actor.userId) &&
      (r.visibilityScope !== 'confidential_enterprise' || confidentialOk),
  );
  const edges: GraphEdge[] = visibleEdges.map((r) => ({
    id: r.id,
    from: r.fromPersonId,
    to: r.toPersonId,
    relationshipType: r.relationshipType,
    strength: r.strength,
    confidence: r.confidence,
    verificationStatus: r.verificationStatus,
    visibilityScope: r.visibilityScope,
    source: r.source,
  }));
  const graph = buildGraph(edges, visibleIds);
  const self = visiblePeople.find((p) => p.linkedUserId === actor.userId) ?? null;
  return {
    graph,
    people: new Map(visiblePeople.map((p) => [p.id, p])),
    companies: new Map(cos.map((c) => [c.id, c])),
    selfId: self?.id ?? null,
    edges,
  };
}

export function computePathsFromSelf(
  graph: WeightedAdjacency,
  selfId: string | null,
  targetPersonIds: string[],
): Map<string, GraphPath[]> {
  const result = new Map<string, GraphPath[]>();
  if (!selfId) return result;
  for (const targetId of targetPersonIds) {
    if (targetId === selfId) continue;
    const paths = bestPaths(graph, selfId, targetId, { maxHops: 4, maxPaths: 3 });
    if (paths.length > 0) result.set(targetId, paths);
  }
  return result;
}

/** Replaces cached paths for one source node and upserts the current set. */
export async function persistRelationshipPaths(
  orgId: string,
  sourcePersonId: string,
  pathsByTarget: Map<string, GraphPath[]>,
  isDemo: boolean,
): Promise<number> {
  await db
    .delete(s.relationshipPaths)
    .where(and(eq(s.relationshipPaths.organizationId, orgId), eq(s.relationshipPaths.sourcePersonId, sourcePersonId)));
  let written = 0;
  const now = new Date();
  const memoryExpiry = new Date(now.getTime() + 7 * 86_400_000);
  for (const [targetId, paths] of pathsByTarget) {
    const path = paths[0];
    if (!path) continue;
    await db
      .insert(s.relationshipPaths)
      .values({
        id: `rpath_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: orgId,
        sourcePersonId,
        targetPersonId: targetId,
        hopPersonIds: path.nodeIds,
        hopCount: path.hopCount,
        requiresConnectorApproval: path.hopCount > 2,
        computedAt: now,
        isDemo,
        pathScore: path.score,
        edgeIds: path.edgeIds,
        evidenceConfidence: path.score,
        expiresAt: memoryExpiry,
      })
      .onConflictDoUpdate({
        target: [s.relationshipPaths.organizationId, s.relationshipPaths.sourcePersonId, s.relationshipPaths.targetPersonId],
        set: {
          hopPersonIds: path.nodeIds,
          hopCount: path.hopCount,
          requiresConnectorApproval: path.hopCount > 2,
          computedAt: now,
          pathScore: path.score,
          edgeIds: path.edgeIds,
          evidenceConfidence: path.score,
          expiresAt: memoryExpiry,
        },
      });
    written += 1;
  }
  return written;
}

/** Recomputes and persists relationship health from evidence, notes and interactions. */
export async function refreshRelationshipHealth(
  orgId: string,
  relationshipIds?: string[],
): Promise<Record<string, { score: number; band: string; notesCount: number }>> {
  const relWhere = relationshipIds && relationshipIds.length > 0
    ? and(eq(s.relationships.organizationId, orgId), inArray(s.relationships.id, relationshipIds))
    : eq(s.relationships.organizationId, orgId);
  const rels = await db.select().from(s.relationships).where(relWhere);
  if (rels.length === 0) return {};
  const ids = rels.map((r) => r.id);
  const cutoff = new Date(Date.now() - 30 * 86_400_000);
  const [evidenceRows, noteRows] = await Promise.all([
    db.select().from(s.relationshipEvidence).where(inArray(s.relationshipEvidence.relationshipId, ids)),
    db
      .select({ relationshipId: s.relationshipNotes.relationshipId, occurredAt: s.relationshipNotes.occurredAt })
      .from(s.relationshipNotes)
      .where(and(eq(s.relationshipNotes.organizationId, orgId), inArray(s.relationshipNotes.relationshipId, ids))),
  ]);
  const evidenceByRel = new Map<string, Array<{ verificationStatus: string; confidence: number; lastConfirmedAt: Date | null }>>();
  for (const row of evidenceRows) {
    const list = evidenceByRel.get(row.relationshipId) ?? [];
    list.push({
      verificationStatus: row.verificationStatus,
      confidence: row.confidence,
      lastConfirmedAt: row.lastConfirmedAt ?? row.observedAt,
    });
    evidenceByRel.set(row.relationshipId, list);
  }
  const notesByRel = new Map<string, number>();
  for (const row of noteRows) {
    if (row.occurredAt.getTime() < cutoff.getTime()) continue;
    notesByRel.set(row.relationshipId, (notesByRel.get(row.relationshipId) ?? 0) + 1);
  }
  const now = new Date();
  const result: Record<string, { score: number; band: string; notesCount: number }> = {};
  for (const rel of rels) {
    const evidence = aggregateEvidenceConfidence(evidenceByRel.get(rel.id) ?? [], now);
    const days = Math.max(0, (now.getTime() - rel.lastConfirmedAt.getTime()) / 86_400_000);
    const notesCount = notesByRel.get(rel.id) ?? 0;
    const health = computeRelationshipHealth({
      strength: rel.strength,
      daysSinceLastConfirmed: days,
      recentNotesCount: notesCount,
      status: rel.status,
      evidenceConfidence: evidence.confidence,
      evidenceCount: evidence.count,
    });
    await db
      .update(s.relationships)
      .set({
        healthScore: health.score,
        healthBand: health.band,
        healthComputedAt: now,
        freshnessDays: Math.floor(days),
        evidenceCount: evidence.count,
      })
      .where(and(eq(s.relationships.id, rel.id), eq(s.relationships.organizationId, orgId)));
    result[rel.id] = { score: health.score, band: health.band, notesCount };
  }
  return result;
}

/**
 * Closes the relationship-compounding loop: completed introduction feedback
 * creates or strengthens the relationship edge, stores evidence and refreshes
 * health. Cached paths touching either endpoint are invalidated.
 */
export async function recordIntroductionOutcome(params: {
  actor: AuthActor;
  proposalId: string;
  counterpartyPersonId: string;
  rating: number;
  isDemo: boolean;
}): Promise<{ relationshipId: string } | null> {
  const { actor, proposalId, counterpartyPersonId, rating, isDemo } = params;
  if (!counterpartyPersonId) return null;
  const self = await ensureSelfPerson(actor);
  if (self.id === counterpartyPersonId) return null;
  const now = new Date();
  const confidence = Math.max(0.2, Math.min(1, rating / 5));
  const strength = Math.max(0.5, Math.min(1, 0.5 + rating * 0.1));
  const [existing] = await db
    .select()
    .from(s.relationships)
    .where(
      and(
        eq(s.relationships.organizationId, actor.organizationId),
        or(
          and(eq(s.relationships.fromPersonId, self.id), eq(s.relationships.toPersonId, counterpartyPersonId)),
          and(eq(s.relationships.fromPersonId, counterpartyPersonId), eq(s.relationships.toPersonId, self.id)),
        ),
      ),
    )
    .limit(1);
  let relationshipId: string;
  if (existing) {
    relationshipId = existing.id;
    await db
      .update(s.relationships)
      .set({
        strength: Math.max(existing.strength, strength),
        confidence: Math.max(existing.confidence, confidence),
        lastConfirmedAt: now,
        status: 'active',
      })
      .where(and(eq(s.relationships.id, existing.id), eq(s.relationships.organizationId, actor.organizationId)));
  } else {
    relationshipId = `rel_${crypto.randomBytes(6).toString('hex')}`;
    await db.insert(s.relationships).values({
      id: relationshipId,
      organizationId: actor.organizationId,
      fromPersonId: self.id,
      toPersonId: counterpartyPersonId,
      relationshipType: 'introduced',
      strength,
      status: 'active',
      source: 'tessera_introduction',
      sourceRecordId: proposalId,
      discoveryMethod: 'user_declared',
      verificationStatus: 'confirmed',
      userAuthorized: true,
      visibilityScope: 'approved_network',
      ownerUserId: actor.userId,
      confidence,
      lastConfirmedAt: now,
      isDemo,
    });
  }
  await db.insert(s.relationshipEvidence).values({
    id: `rev_${crypto.randomBytes(6).toString('hex')}`,
    relationshipId,
    evidenceType: 'introduction_completed',
    summary: `Introduction feedback ${rating}/5 recorded for proposal ${proposalId}.`,
    sourceSystem: 'tessera',
    source: 'tessera_introduction',
    sourceRecordId: proposalId,
    discoveryMethod: 'user_declared',
    verificationStatus: 'confirmed',
    userAuthorized: true,
    visibilityScope: 'approved_network',
    confidence,
    retentionDays: 365,
    lastConfirmedAt: now,
    observedAt: now,
    isDemo,
  });
  await refreshRelationshipHealth(actor.organizationId, [relationshipId]);
  await db
    .delete(s.relationshipPaths)
    .where(
      and(
        eq(s.relationshipPaths.organizationId, actor.organizationId),
        or(
          eq(s.relationshipPaths.sourcePersonId, self.id),
          eq(s.relationshipPaths.targetPersonId, self.id),
          eq(s.relationshipPaths.sourcePersonId, counterpartyPersonId),
          eq(s.relationshipPaths.targetPersonId, counterpartyPersonId),
        ),
      ),
    );
  return { relationshipId };
}

// Keep the sql import referenced for drizzle query builders used by callers.
export const relationshipGraphSql = sql;
