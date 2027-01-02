import crypto from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthActor } from '../middleware/auth.ts';
import { canonicalTokens } from '../../domain/textSimilarity.ts';
import { bestPaths } from '../../domain/graphEngine.ts';
import { loadActorGraph } from './relationshipGraph.ts';
import { confidentialEnterpriseAuthorized } from '../../domain/policyEngine.ts';

export type PortfolioItemType = 'person' | 'company' | 'opportunity' | 'relationship';

export interface PortfolioCoverage {
  portfolioId: string;
  totalItems: number;
  byType: Record<string, number>;
  industries: Array<{ value: string; count: number }>;
  regions: Array<{ value: string; count: number }>;
  warmPaths: { connected: number; viaConnector: number; none: number };
  gapAnalysis: Array<{ intentId: string; title: string; missingIndustries: string[]; missingRegions: string[] }>;
}

export function canManagePortfolio(actor: AuthActor, ownerUserId: string | null): boolean {
  return actor.role === 'org_admin' || actor.platformRole === 'platform_admin' || ownerUserId === actor.userId;
}

export async function listPortfolios(orgId: string) {
  return db.select().from(s.portfolios).where(eq(s.portfolios.organizationId, orgId)).orderBy(s.portfolios.createdAt);
}

export async function createPortfolio(
  actor: AuthActor,
  input: { name: string; description: string; segmentFilters: Record<string, unknown> },
) {
  const [created] = await db
    .insert(s.portfolios)
    .values({
      id: `prt_${crypto.randomBytes(6).toString('hex')}`,
      organizationId: actor.organizationId,
      ownerUserId: actor.userId,
      name: input.name,
      description: input.description,
      segmentFilters: input.segmentFilters,
      status: 'active',
      isDemo: actor.isSandbox,
    })
    .returning();
  return created;
}

export async function updatePortfolio(
  actor: AuthActor,
  portfolioId: string,
  patch: { name?: string; description?: string; status?: string },
) {
  const [existing] = await db
    .select()
    .from(s.portfolios)
    .where(and(eq(s.portfolios.id, portfolioId), eq(s.portfolios.organizationId, actor.organizationId)))
    .limit(1);
  if (!existing) return null;
  if (!canManagePortfolio(actor, existing.ownerUserId)) return 'FORBIDDEN' as const;
  const [updated] = await db
    .update(s.portfolios)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(s.portfolios.id, portfolioId), eq(s.portfolios.organizationId, actor.organizationId)))
    .returning();
  return updated ?? null;
}

export async function deletePortfolio(actor: AuthActor, portfolioId: string) {
  const [existing] = await db
    .select()
    .from(s.portfolios)
    .where(and(eq(s.portfolios.id, portfolioId), eq(s.portfolios.organizationId, actor.organizationId)))
    .limit(1);
  if (!existing) return null;
  if (!canManagePortfolio(actor, existing.ownerUserId)) return 'FORBIDDEN' as const;
  await db.delete(s.portfolios).where(and(eq(s.portfolios.id, portfolioId), eq(s.portfolios.organizationId, actor.organizationId)));
  return { ok: true } as const;
}

async function portfolioItemExists(actor: AuthActor, itemType: PortfolioItemType, itemId: string): Promise<boolean> {
  if (itemType === 'person') {
    const [person] = await db
      .select({ id: s.people.id, visibilityScope: s.people.visibilityScope, ownerUserId: s.people.ownerUserId })
      .from(s.people)
      .where(and(eq(s.people.id, itemId), eq(s.people.organizationId, actor.organizationId)))
      .limit(1);
    if (!person) return false;
    if (person.visibilityScope === 'never_match') return false;
    if (person.visibilityScope === 'private_agent' && person.ownerUserId !== actor.userId) return false;
    if (person.visibilityScope === 'confidential_enterprise' && !confidentialEnterpriseAuthorized(actor)) return false;
    return true;
  }
  if (itemType === 'company') {
    const [row] = await db
      .select({ id: s.companies.id })
      .from(s.companies)
      .where(and(eq(s.companies.id, itemId), eq(s.companies.organizationId, actor.organizationId)))
      .limit(1);
    return Boolean(row);
  }
  if (itemType === 'opportunity') {
    const [row] = await db
      .select({ id: s.opportunities.id })
      .from(s.opportunities)
      .where(and(eq(s.opportunities.id, itemId), eq(s.opportunities.organizationId, actor.organizationId)))
      .limit(1);
    return Boolean(row);
  }
  const [row] = await db
    .select({ id: s.relationships.id })
    .from(s.relationships)
    .where(and(eq(s.relationships.id, itemId), eq(s.relationships.organizationId, actor.organizationId)))
    .limit(1);
  return Boolean(row);
}

export async function addPortfolioItem(
  actor: AuthActor,
  portfolioId: string,
  input: { itemType: PortfolioItemType; itemId: string; notes: string },
): Promise<
  | { ok: true; item: typeof s.portfolioItems.$inferSelect; duplicate: boolean }
  | { ok: false; code: 'PORTFOLIO_NOT_FOUND' | 'ITEM_NOT_FOUND' | 'FORBIDDEN' }
> {
  const [portfolio] = await db
    .select()
    .from(s.portfolios)
    .where(and(eq(s.portfolios.id, portfolioId), eq(s.portfolios.organizationId, actor.organizationId)))
    .limit(1);
  if (!portfolio) return { ok: false, code: 'PORTFOLIO_NOT_FOUND' };
  if (!canManagePortfolio(actor, portfolio.ownerUserId)) return { ok: false, code: 'FORBIDDEN' };
  if (!(await portfolioItemExists(actor, input.itemType, input.itemId))) return { ok: false, code: 'ITEM_NOT_FOUND' };
  const [inserted] = await db
    .insert(s.portfolioItems)
    .values({
      id: `pit_${crypto.randomBytes(6).toString('hex')}`,
      organizationId: actor.organizationId,
      portfolioId,
      itemType: input.itemType,
      itemId: input.itemId,
      notes: input.notes,
      isDemo: actor.isSandbox,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted) return { ok: true, item: inserted, duplicate: false };
  const [existing] = await db
    .select()
    .from(s.portfolioItems)
    .where(
      and(
        eq(s.portfolioItems.portfolioId, portfolioId),
        eq(s.portfolioItems.itemType, input.itemType),
        eq(s.portfolioItems.itemId, input.itemId),
      ),
    )
    .limit(1);
  if (!existing) return { ok: false, code: 'ITEM_NOT_FOUND' };
  return { ok: true, item: existing, duplicate: true };
}

export async function removePortfolioItem(actor: AuthActor, portfolioId: string, itemRowId: string): Promise<boolean> {
  const [portfolio] = await db
    .select()
    .from(s.portfolios)
    .where(and(eq(s.portfolios.id, portfolioId), eq(s.portfolios.organizationId, actor.organizationId)))
    .limit(1);
  if (!portfolio || !canManagePortfolio(actor, portfolio.ownerUserId)) return false;
  const [existing] = await db
    .select({ id: s.portfolioItems.id })
    .from(s.portfolioItems)
    .where(
      and(
        eq(s.portfolioItems.id, itemRowId),
        eq(s.portfolioItems.portfolioId, portfolioId),
        eq(s.portfolioItems.organizationId, actor.organizationId),
      ),
    )
    .limit(1);
  if (!existing) return false;
  await db.delete(s.portfolioItems).where(eq(s.portfolioItems.id, itemRowId));
  return true;
}

export async function computePortfolioCoverage(actor: AuthActor, portfolioId: string): Promise<PortfolioCoverage | null> {
  const [portfolio] = await db
    .select()
    .from(s.portfolios)
    .where(and(eq(s.portfolios.id, portfolioId), eq(s.portfolios.organizationId, actor.organizationId)))
    .limit(1);
  if (!portfolio) return null;
  const items = await db
    .select()
    .from(s.portfolioItems)
    .where(and(eq(s.portfolioItems.portfolioId, portfolioId), eq(s.portfolioItems.organizationId, actor.organizationId)));
  const byType: Record<string, number> = {};
  for (const item of items) byType[item.itemType] = (byType[item.itemType] ?? 0) + 1;

  const industryCounts = new Map<string, number>();
  const regionCounts = new Map<string, number>();
  const personIds: string[] = [];
  const itemIds = (type: PortfolioItemType) => items.filter((i) => i.itemType === type).map((i) => i.itemId);

  const people = await db.select().from(s.people).where(eq(s.people.organizationId, actor.organizationId));
  const companies = await db.select().from(s.companies).where(eq(s.companies.organizationId, actor.organizationId));
  const peopleMap = new Map(people.map((p) => [p.id, p]));
  const companiesMap = new Map(companies.map((c) => [c.id, c]));
  const bucket = (value: string | null | undefined): string => {
    const normalized = (value ?? '').trim();
    return normalized || 'Unspecified';
  };
  for (const id of itemIds('person')) {
    const person = peopleMap.get(id);
    if (!person) continue;
    personIds.push(id);
    const industry = bucket(person.industry);
    const region = bucket(person.region);
    industryCounts.set(industry, (industryCounts.get(industry) ?? 0) + 1);
    regionCounts.set(region, (regionCounts.get(region) ?? 0) + 1);
  }
  for (const id of itemIds('company')) {
    const company = companiesMap.get(id);
    if (!company) continue;
    const industry = bucket(company.industry);
    const region = bucket(company.region);
    industryCounts.set(industry, (industryCounts.get(industry) ?? 0) + 1);
    regionCounts.set(region, (regionCounts.get(region) ?? 0) + 1);
  }

  const graph = await loadActorGraph(actor);
  let connected = 0;
  let viaConnector = 0;
  let none = 0;
  for (const personId of personIds) {
    const paths = graph.selfId ? bestPaths(graph.graph, graph.selfId, personId, { maxHops: 4, maxPaths: 1 }) : [];
    if (paths.length === 0) none += 1;
    else if (paths[0]!.hopCount <= 1) connected += 1;
    else viaConnector += 1;
  }

  const activeIntents = await db
    .select()
    .from(s.intents)
    .where(and(eq(s.intents.organizationId, actor.organizationId), eq(s.intents.status, 'active')));
  const coveredIndustryTokens = new Set([...industryCounts.keys()].flatMap((i) => canonicalTokens(i)));
  const coveredRegionTokens = new Set([...regionCounts.keys()].flatMap((r) => canonicalTokens(r)));
  const gapAnalysis = activeIntents.map((intent) => {
    const missingIndustries = (intent.industries ?? []).filter((industry) => {
      const tokens = canonicalTokens(industry);
      return tokens.length > 0 && !tokens.some((t) => coveredIndustryTokens.has(t));
    });
    const missingRegions = (intent.geographies ?? []).filter((region) => {
      const tokens = canonicalTokens(region);
      if (tokens.some((t) => t === 'global' || t === 'any')) return false;
      return tokens.length > 0 && !tokens.some((t) => coveredRegionTokens.has(t));
    });
    return { intentId: intent.id, title: intent.title, missingIndustries, missingRegions };
  });

  return {
    portfolioId,
    totalItems: items.length,
    byType,
    industries: [...industryCounts.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
    regions: [...regionCounts.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
    warmPaths: { connected, viaConnector, none },
    gapAnalysis,
  };
}

export interface PortfolioItemView {
  id: string;
  itemType: PortfolioItemType;
  itemId: string;
  notes: string;
  createdAt: Date;
  label: string;
  secondary: string;
}

/** Lists a portfolio's items with resolved human-readable labels. */
export async function listPortfolioItems(actor: AuthActor, portfolioId: string): Promise<PortfolioItemView[] | null> {
  const [portfolio] = await db
    .select({ id: s.portfolios.id })
    .from(s.portfolios)
    .where(and(eq(s.portfolios.id, portfolioId), eq(s.portfolios.organizationId, actor.organizationId)))
    .limit(1);
  if (!portfolio) return null;

  const items = await db
    .select()
    .from(s.portfolioItems)
    .where(and(eq(s.portfolioItems.portfolioId, portfolioId), eq(s.portfolioItems.organizationId, actor.organizationId)))
    .orderBy(desc(s.portfolioItems.createdAt));

  const idsOfType = (type: PortfolioItemType) => items.filter((i) => i.itemType === type).map((i) => i.itemId);
  const personIds = idsOfType('person');
  const companyIds = idsOfType('company');
  const opportunityIds = idsOfType('opportunity');
  const relationshipIds = idsOfType('relationship');

  const [people, companies, opportunities, relationships] = await Promise.all([
    personIds.length ? db.select({ id: s.people.id, fullName: s.people.fullName, title: s.people.title }).from(s.people).where(inArray(s.people.id, personIds)) : [],
    companyIds.length ? db.select({ id: s.companies.id, name: s.companies.name, industry: s.companies.industry }).from(s.companies).where(inArray(s.companies.id, companyIds)) : [],
    opportunityIds.length ? db.select({ id: s.opportunities.id, title: s.opportunities.title }).from(s.opportunities).where(inArray(s.opportunities.id, opportunityIds)) : [],
    relationshipIds.length
      ? db
          .select({ id: s.relationships.id, fromPersonId: s.relationships.fromPersonId, toPersonId: s.relationships.toPersonId })
          .from(s.relationships)
          .where(inArray(s.relationships.id, relationshipIds))
      : [],
  ]);

  const relationshipPersonIds = Array.from(new Set(relationships.flatMap((r) => [r.fromPersonId, r.toPersonId])));
  const relationshipPeople = relationshipPersonIds.length
    ? await db.select({ id: s.people.id, fullName: s.people.fullName }).from(s.people).where(inArray(s.people.id, relationshipPersonIds))
    : [];

  const personMap = new Map(people.map((p) => [p.id, p]));
  const companyMap = new Map(companies.map((c) => [c.id, c]));
  const opportunityMap = new Map(opportunities.map((o) => [o.id, o]));
  const relationshipMap = new Map(relationships.map((r) => [r.id, r]));
  const relationshipPersonMap = new Map(relationshipPeople.map((p) => [p.id, p.fullName]));

  return items.map((item) => {
    let label = 'Unknown item';
    let secondary = '';
    if (item.itemType === 'person') {
      const person = personMap.get(item.itemId);
      label = person?.fullName ?? 'Unknown person';
      secondary = person?.title ?? '';
    } else if (item.itemType === 'company') {
      const company = companyMap.get(item.itemId);
      label = company?.name ?? 'Unknown company';
      secondary = company?.industry ?? '';
    } else if (item.itemType === 'opportunity') {
      label = opportunityMap.get(item.itemId)?.title ?? 'Unknown opportunity';
    } else {
      const relationship = relationshipMap.get(item.itemId);
      if (relationship) {
        const from = relationshipPersonMap.get(relationship.fromPersonId) ?? 'Unknown';
        const to = relationshipPersonMap.get(relationship.toPersonId) ?? 'Unknown';
        label = `${from} ↔ ${to}`;
      } else {
        label = 'Unknown relationship';
      }
    }
    return {
      id: item.id,
      itemType: item.itemType as PortfolioItemType,
      itemId: item.itemId,
      notes: item.notes,
      createdAt: item.createdAt,
      label,
      secondary,
    };
  });
}

export interface PortfolioOptions {
  people: Array<{ id: string; label: string }>;
  companies: Array<{ id: string; label: string }>;
  opportunities: Array<{ id: string; label: string }>;
  relationships: Array<{ id: string; label: string }>;
}

/** Candidate records a portfolio can reference, scoped to the tenant. */
export async function listPortfolioOptions(organizationId: string, actor?: AuthActor | null): Promise<PortfolioOptions> {
  const [peopleRows, companies, opportunities, relationships] = await Promise.all([
    db
      .select({ id: s.people.id, fullName: s.people.fullName, visibilityScope: s.people.visibilityScope })
      .from(s.people)
      .where(eq(s.people.organizationId, organizationId))
      .limit(300),
    db.select({ id: s.companies.id, name: s.companies.name }).from(s.companies).where(eq(s.companies.organizationId, organizationId)).limit(300),
    db.select({ id: s.opportunities.id, title: s.opportunities.title }).from(s.opportunities).where(eq(s.opportunities.organizationId, organizationId)).limit(300),
    db
      .select({ id: s.relationships.id, fromPersonId: s.relationships.fromPersonId, toPersonId: s.relationships.toPersonId })
      .from(s.relationships)
      .where(eq(s.relationships.organizationId, organizationId))
      .limit(300),
  ]);

  const relationshipPersonIds = Array.from(new Set(relationships.flatMap((r) => [r.fromPersonId, r.toPersonId])));
  const relationshipPeople = relationshipPersonIds.length
    ? await db.select({ id: s.people.id, fullName: s.people.fullName }).from(s.people).where(inArray(s.people.id, relationshipPersonIds))
    : [];
  const nameMap = new Map(relationshipPeople.map((p) => [p.id, p.fullName]));

  return {
    // Never offer records that cannot be added (agent-private or hard-blocked).
    people: peopleRows
      .filter(
        (p) =>
          p.visibilityScope !== 'private_agent' &&
          p.visibilityScope !== 'never_match' &&
          (p.visibilityScope !== 'confidential_enterprise' || confidentialEnterpriseAuthorized(actor)),
      )
      .map((p) => ({ id: p.id, label: p.fullName })),
    companies: companies.map((c) => ({ id: c.id, label: c.name })),
    opportunities: opportunities.map((o) => ({ id: o.id, label: o.title })),
    relationships: relationships.map((r) => ({
      id: r.id,
      label: `${nameMap.get(r.fromPersonId) ?? 'Unknown'} ↔ ${nameMap.get(r.toPersonId) ?? 'Unknown'}`,
    })),
  };
}
