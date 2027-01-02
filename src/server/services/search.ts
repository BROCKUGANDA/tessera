import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthActor } from '../middleware/auth.ts';
import { canonicalTokens } from '../../domain/textSimilarity.ts';
import { confidentialEnterpriseAuthorized } from '../../domain/policyEngine.ts';
import { rankDocumentsTopK } from '../../domain/rankingStructures.ts';

export interface WorkspaceSearchResult {
  intents: Array<{ id: string; title: string; category: string; status: string }>;
  people: Array<{ id: string; fullName: string; title: string; industry: string }>;
  introductions: Array<{ id: string; title: string; anonymizedHeadline: string; state: string }>;
  opportunities: Array<{ id: string; title: string; stage: string; counterpartyLabel: string }>;
  templates: Array<{ id: string; title: string; category: string }>;
}

export async function searchWorkspace(actor: AuthActor, query: string): Promise<WorkspaceSearchResult> {
  const q = query.trim().toLowerCase();
  const empty: WorkspaceSearchResult = { intents: [], people: [], introductions: [], opportunities: [], templates: [] };
  if (q.length < 2) return empty;
  const [intentRows, peopleRows, introRows, oppRows, tplRows] = await Promise.all([
    db.select({ id: s.intents.id, title: s.intents.title, category: s.intents.category, status: s.intents.status, description: s.intents.description }).from(s.intents).where(eq(s.intents.organizationId, actor.organizationId)),
    db.select({ id: s.people.id, fullName: s.people.fullName, title: s.people.title, industry: s.people.industry, region: s.people.region, expertise: s.people.expertise, visibilityScope: s.people.visibilityScope, ownerUserId: s.people.ownerUserId }).from(s.people).where(eq(s.people.organizationId, actor.organizationId)),
    db.select({ id: s.introductionProposals.id, title: s.introductionProposals.title, anonymizedHeadline: s.introductionProposals.anonymizedHeadline, state: s.introductionProposals.state }).from(s.introductionProposals).where(eq(s.introductionProposals.organizationId, actor.organizationId)),
    db.select({ id: s.opportunities.id, title: s.opportunities.title, stage: s.opportunities.stage, counterpartyLabel: s.opportunities.counterpartyLabel, companyName: s.opportunities.companyName }).from(s.opportunities).where(eq(s.opportunities.organizationId, actor.organizationId)),
    db.select({ id: s.introTemplates.id, title: s.introTemplates.title, category: s.introTemplates.category }).from(s.introTemplates).where(eq(s.introTemplates.organizationId, actor.organizationId)),
  ]);

  const confidentialOk = confidentialEnterpriseAuthorized(actor);
  const visiblePeople = peopleRows.filter(
    (p) =>
      ((p.visibilityScope !== 'private_agent' && p.visibilityScope !== 'never_match') || p.ownerUserId === actor.userId) &&
      (p.visibilityScope !== 'confidential_enterprise' || confidentialOk),
  );
  const intentRanked = rankDocumentsTopK(q, intentRows, (d) => [
    { text: d.title, weight: 3 },
    { text: d.category, weight: 2 },
    { text: d.description, weight: 1 },
  ], 5);
  const peopleRanked = rankDocumentsTopK(q, visiblePeople, (d) => [
    { text: d.fullName, weight: 3 },
    { text: d.title, weight: 2 },
    { text: d.industry, weight: 1.5 },
    { text: (d.expertise ?? []).join(' '), weight: 1.2 },
    { text: d.region, weight: 1 },
  ], 5);
  const introRanked = rankDocumentsTopK(q, introRows, (d) => [
    { text: d.title, weight: 3 },
    { text: d.anonymizedHeadline, weight: 2 },
  ], 5);
  const oppRanked = rankDocumentsTopK(q, oppRows, (d) => [
    { text: d.title, weight: 3 },
    { text: d.counterpartyLabel, weight: 2 },
    { text: d.companyName, weight: 1.5 },
  ], 5);
  const tplRanked = rankDocumentsTopK(q, tplRows, (d) => [
    { text: d.title, weight: 3 },
    { text: d.category, weight: 1.5 },
  ], 5);

  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
  const intentMap = byId(intentRows);
  const peopleMap = byId(visiblePeople);
  const introMap = byId(introRows);
  const oppMap = byId(oppRows);
  const tplMap = byId(tplRows);

  return {
    intents: intentRanked.flatMap((r) => {
      const row = intentMap.get(r.id);
      return row ? [{ id: row.id, title: row.title, category: row.category, status: row.status }] : [];
    }),
    people: peopleRanked.flatMap((r) => {
      const row = peopleMap.get(r.id);
      return row ? [{ id: row.id, fullName: row.fullName, title: row.title, industry: row.industry }] : [];
    }),
    introductions: introRanked.flatMap((r) => {
      const row = introMap.get(r.id);
      return row ? [{ id: row.id, title: row.title, anonymizedHeadline: row.anonymizedHeadline, state: row.state }] : [];
    }),
    opportunities: oppRanked.flatMap((r) => {
      const row = oppMap.get(r.id);
      return row ? [{ id: row.id, title: row.title, stage: row.stage, counterpartyLabel: row.counterpartyLabel }] : [];
    }),
    templates: tplRanked.flatMap((r) => {
      const row = tplMap.get(r.id);
      return row ? [{ id: row.id, title: row.title, category: row.category }] : [];
    }),
  };
}

export interface DiscoverySearchItem {
  id: string;
  displayLabel: string;
  organizationLabel: string;
  industry: string;
  region: string;
  expertise: string[];
  declaredOffers: string[];
}

export function rankDiscoveryQuery<T extends DiscoverySearchItem>(q: string, items: T[]): T[] {
  const queryTokens = canonicalTokens(q);
  if (queryTokens.length === 0) return items;
  const ranked = rankDocumentsTopK(q, items, (d) => [
    { text: d.displayLabel, weight: 3 },
    { text: d.industry, weight: 2 },
    { text: d.region, weight: 1.5 },
    { text: d.expertise.join(' '), weight: 1.5 },
    { text: d.declaredOffers.join(' '), weight: 1.2 },
    { text: d.organizationLabel, weight: 1 },
  ], Math.max(items.length, 1));
  const order = new Map(ranked.map((r, index) => [r.id, index]));
  return items.filter((i) => order.has(i.id)).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}
