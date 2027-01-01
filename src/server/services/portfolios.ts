import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthActor } from '../middleware/auth.ts';
import { canonicalTokens } from '../../domain/textSimilarity.ts';
import { bestPaths } from '../../domain/graphEngine.ts';
import { loadActorGraph } from './relationshipGraph.ts';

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
    return person.visibilityScope !== 'private_agent' || person.ownerUserId === actor.userId;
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
  for (const id of itemIds('person')) {
    const person = peopleMap.get(id);
    if (!person) continue;
    personIds.push(id);
    industryCounts.set(person.industry, (industryCounts.get(person.industry) ?? 0) + 1);
    regionCounts.set(person.region, (regionCounts.get(person.region) ?? 0) + 1);
  }
  for (const id of itemIds('company')) {
    const company = companiesMap.get(id);
    if (!company) continue;
    industryCounts.set(company.industry, (industryCounts.get(company.industry) ?? 0) + 1);
    regionCounts.set(company.region, (regionCounts.get(company.region) ?? 0) + 1);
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
