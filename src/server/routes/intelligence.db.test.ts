import 'dotenv/config';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import { pool } from '../../db/index.ts';
import { tenantScope } from '../../db/tenant.ts';
import { createDiscoveryRouter } from './discovery.ts';
import { createBusinessRouter } from './business.ts';
import { createAgentsRouter } from './agents.ts';
import { createWorkspaceRouter } from './workspace.ts';
import { recordIntroductionOutcome } from '../services/relationshipGraph.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('intelligence engines: discovery constraints/ranking/feedback, paths, health loop, portfolios, abuse, agents', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_intel_${suffix}`;
  const platformOrgId = `org_test_intel_plat_${suffix}`;
  const adminId = `usr_test_intel_admin_${suffix}`;
  const platformId = `usr_test_intel_plat_${suffix}`;
  const selfPersonId = `per_test_intel_self_${suffix}`;
  const p1 = `per_test_intel_p1_${suffix}`;
  const p2 = `per_test_intel_p2_${suffix}`;
  const p3 = `per_test_intel_p3_${suffix}`;
  const intentId = `int_test_intel_${suffix}`;
  const agentId = `agt_test_intel_${suffix}`;
  const proposalId = `intro_test_intel_${suffix}`;
  let server: Server | null = null;

  const adminActor = {
    organizationId: orgId,
    userId: adminId,
    uid: `uid_${adminId}`,
    displayName: 'Intel Admin',
    email: `intel-admin-${suffix}@example.test`,
    role: 'org_admin',
    platformRole: 'user',
    isSandbox: false,
  };
  const platformActor = {
    organizationId: platformOrgId,
    userId: platformId,
    uid: `uid_${platformId}`,
    displayName: 'Intel Platform',
    email: `intel-platform-${suffix}@example.test`,
    role: 'platform_admin',
    platformRole: 'platform_admin',
    isSandbox: false,
  };

  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $1, 'network')`, [orgId]);
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $1, 'network')`, [platformOrgId]);
    await pool.query(
      `INSERT INTO users (id, uid, email, display_name, platform_role, status, email_verified) VALUES ($1, $1, $2, 'Intel Admin', 'user', 'active', true)`,
      [adminId, adminActor.email],
    );
    await pool.query(
      `INSERT INTO users (id, uid, email, display_name, platform_role, status, email_verified) VALUES ($1, $1, $2, 'Intel Platform', 'platform_admin', 'active', true)`,
      [platformId, platformActor.email],
    );
    await pool.query(
      `INSERT INTO user_profiles (id, user_id, full_name, title, current_organization, industries, regions, expertise, availability_status, verification_status)
       VALUES ($1, $2, 'Intel Admin', 'Partner', 'Intel Workspace', '["Climate Tech"]'::jsonb, '["Europe"]'::jsonb, '["Grid storage"]'::jsonb, 'open', 'verified')`,
      [`prof_test_intel_${suffix}`, adminId],
    );
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, status, seat_limit, seats_used) VALUES ($1, $2, 'network', 'Network', 'active', 10, 1)`,
      [`sub_test_intel_${suffix}`, orgId],
    );
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, status, seat_limit, seats_used) VALUES ($1, $2, 'network', 'Network', 'active', 10, 1)`,
      [`sub_test_intel_plat_${suffix}`, platformOrgId],
    );
    await pool.query(
      `INSERT INTO people (id, organization_id, linked_user_id, full_name, anonymized_descriptor, title, email, seniority, industry, region, expertise, declared_offers, declared_needs, availability, node_kind, visibility_scope, owner_user_id, source, verification_status, is_demo)
       VALUES ($1, $2, $3, 'Intel Admin', 'Partner · Climate Tech', 'Partner', $4, 'Partner', 'Climate Tech', 'Europe', '["Grid storage"]'::jsonb, '["Series A capital"]'::jsonb, '["Lead climate investor"]'::jsonb, 'open', 'person', 'approved_network', $3, 'user_declared', 'confirmed', false)`,
      [selfPersonId, orgId, adminId, adminActor.email],
    );
    for (const [personId, seniority, name] of [
      [p1, 'CEO', 'Climate Founder One'],
      [p2, 'Director', 'Climate Founder Two'],
      [p3, 'CEO', 'Climate Founder Three'],
    ] as const) {
      await pool.query(
        `INSERT INTO people (id, organization_id, full_name, anonymized_descriptor, title, email, seniority, industry, region, expertise, declared_offers, declared_needs, availability, node_kind, visibility_scope, source, verification_status, is_demo, last_confirmed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $5, 'Climate Tech', 'Europe', '["Grid storage"]'::jsonb, '["Series A capital"]'::jsonb, '["Lead climate investor"]'::jsonb, 'open', 'person', 'approved_network', 'user_declared', 'confirmed', false, now())`,
        [personId, orgId, name, `CEO of ${name}`, seniority, `${personId}@example.test`],
      );
    }
    await pool.query(
      `INSERT INTO relationships (id, organization_id, from_person_id, to_person_id, relationship_type, strength, status, source, source_record_id, discovery_method, verification_status, confidence, owner_user_id, is_demo)
       VALUES ($1, $2, $3, $4, 'warm_connector', 0.9, 'active', 'test', 'r1', 'user_declared', 'confirmed', 0.9, $5, false)`,
      [`rel_test_intel_1_${suffix}`, orgId, selfPersonId, p1, adminId],
    );
    await pool.query(
      `INSERT INTO relationships (id, organization_id, from_person_id, to_person_id, relationship_type, strength, status, source, source_record_id, discovery_method, verification_status, confidence, owner_user_id, is_demo)
       VALUES ($1, $2, $3, $4, 'warm_connector', 0.8, 'active', 'test', 'r2', 'user_declared', 'confirmed', 0.8, $5, false)`,
      [`rel_test_intel_2_${suffix}`, orgId, p1, p2, adminId],
    );
    await pool.query(
      `INSERT INTO intents (id, organization_id, user_id, title, raw_prompt, description, category, desired_relationship, industries, geographies, seniority, expertise, desired_outcome, status, priority, cadence, max_weekly_recommendations, is_demo)
       VALUES ($1, $2, $3, 'Climate storage founders', 'Climate storage founders', 'Looking for Series A climate storage founders in Europe with grid software.', 'founder', 'investor', '["Climate Tech"]'::jsonb, '["Europe"]'::jsonb, 'C-Level', '["Grid storage"]'::jsonb, 'Series A lead investment', 'active', 'high', 'temporary', 5, false)`,
      [intentId, orgId, adminId],
    );
    await pool.query(
      `INSERT INTO intent_constraints (id, intent_id, field, operator, value, required, is_demo) VALUES ($1, $2, 'seniority', 'equals', 'CEO', true, false)`,
      [`ic_test_intel_${suffix}`, intentId],
    );
    await pool.query(
      `INSERT INTO agents (id, organization_id, owner_user_id, name, agent_type, mission, autonomy_level, status, is_demo)
       VALUES ($1, $2, $3, 'Discovery Agent', 'discovery', 'Discover authorized candidates', 1, 'active', false)`,
      [agentId, orgId, adminId],
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const key = String(req.headers['x-test-actor'] ?? '');
      if (key === 'admin') (req as unknown as { actor: unknown }).actor = adminActor;
      if (key === 'platform') (req as unknown as { actor: unknown }).actor = platformActor;
      next();
    });
    app.use(tenantScope());
    app.use('/api/v1', createDiscoveryRouter());
    app.use('/api/v1', createBusinessRouter());
    app.use('/api/v1', createAgentsRouter());
    app.use('/api/v1', createWorkspaceRouter());
    server = await new Promise<Server>((resolve) => {
      const httpServer = app.listen(0, '127.0.0.1');
      httpServer.once('listening', () => resolve(httpServer));
    });
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}/api/v1`;
    const call = async (path: string, method: string, actorKey: string, body?: unknown) => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (actorKey) headers['x-test-actor'] = actorKey;
      const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { raw: text };
      }
      return { status: res.status, body: parsed };
    };

    // 1. Discovery run applies constraint + persists rankScore/explanations
    const run = await call('/discover/run', 'POST', 'admin', { intentId, mode: 'intent' });
    assert.equal(run.status, 200, `discover run: ${JSON.stringify(run.body)}`);
    const matchesRes = await call('/matches', 'GET', 'admin');
    assert.equal(matchesRes.status, 200);
    const matches = matchesRes.body.matches as Array<Record<string, unknown>>;
    assert.ok(matches.length >= 2, 'p1 and p3 pass constraint; p2 fails');
    assert.ok(matches.every((m) => m.personId !== p2), 'seniority constraint excludes Director candidate');
    assert.ok(matches.every((m) => Number(m.rankScore) > 0), 'rankScore persisted');
    assert.ok(matches.every((m) => Array.isArray(m.explanations) && (m.explanations as unknown[]).length === 9), 'nine explanation rows persisted');
    const p1Match = matches.find((m) => m.personId === p1);
    assert.ok(p1Match);
    const matchId = String(p1Match!.id);

    // 2. Repeat run is idempotent for explanations (no duplicate rows)
    const run2 = await call('/discover/run', 'POST', 'admin', { intentId, mode: 'intent' });
    assert.equal(run2.status, 200, `second run: ${JSON.stringify(run2.body)}`);
    const explainCount = await pool.query(`SELECT count(*)::int AS c FROM match_explanations WHERE match_id = $1`, [matchId]);
    assert.equal(explainCount.rows[0].c, 9, 'explanations replaced, not duplicated');

    // 2b. Serendipity mode must complete (regression: temporal-dead-zone read of
    // existingByPerson inside the ranking mapper crashed the run with a 500).
    const serendipity = await call('/discover/run', 'POST', 'admin', { intentId, mode: 'serendipity' });
    assert.equal(serendipity.status, 200, `serendipity run: ${JSON.stringify(serendipity.body)}`);

    // 3. Feedback loop: repeated negatives create suppression and discovery excludes the person
    const fb1 = await call(`/matches/${matchId}/feedback`, 'POST', 'admin', { verdict: 'not_relevant' });
    assert.equal(fb1.status, 200, `feedback 1: ${JSON.stringify(fb1.body)}`);
    const fb2 = await call(`/matches/${matchId}/feedback`, 'POST', 'admin', { verdict: 'not_relevant' });
    assert.equal(fb2.status, 200, `feedback 2: ${JSON.stringify(fb2.body)}`);
    const supRow = await pool.query(
      `SELECT id FROM suppression_rules WHERE organization_id = $1 AND subject_key = $2 AND counterparty_key = $3 AND rule_reason = 'repeated_decline' AND active = true`,
      [orgId, adminId, p1],
    );
    assert.ok(supRow.rowCount && supRow.rowCount > 0, 'repeated negative feedback creates suppression rule');
    const discoverAfter = await call('/discover?mode=intent', 'GET', 'admin');
    assert.equal(discoverAfter.status, 200);
    const results = discoverAfter.body.results as Array<{ id: string }>;
    assert.ok(!results.some((r) => r.id === p1), 'suppressed person excluded from discovery');

    // 4. Org-level suppression rule hides candidate in discovery
    await pool.query(
      `INSERT INTO suppression_rules (id, organization_id, subject_key, counterparty_key, rule_reason, active, is_demo) VALUES ($1, $2, 'organization', $3, 'org_policy', true, false)`,
      [`sup_test_intel_org_${suffix}`, orgId, p3],
    );
    const discoverOrg = await call('/discover?mode=intent', 'GET', 'admin');
    assert.ok(!((discoverOrg.body.results as Array<{ id: string }>) || []).some((r) => r.id === p3), 'org-level suppression hides person');

    // 4b. Browsing GET /discover is a read and writes no usage events; an explicit
    // run is metered exactly once under a stable per-run idempotency key.
    const usageCount = async () =>
      pool.query<{ c: number }>(
        `SELECT count(*)::int AS c FROM usage_events WHERE organization_id = $1 AND feature_key = 'discovery_runs'`,
        [orgId],
      );
    const beforeBrowsing = (await usageCount()).rows[0]!.c;
    await call('/discover?mode=relationship', 'GET', 'admin');
    await call('/discover?mode=serendipity', 'GET', 'admin');
    const afterBrowsing = (await usageCount()).rows[0]!.c;
    assert.equal(afterBrowsing, beforeBrowsing, 'GET /discover browsing must not be metered');
    const meteredRun = await call('/discover/run', 'POST', 'admin', { intentId, mode: 'intent' });
    assert.equal(meteredRun.status, 200, `metered run: ${JSON.stringify(meteredRun.body)}`);
    const meteredRunId = String((meteredRun.body.run as { id: string }).id);
    const keyedEvents = await pool.query(
      `SELECT count(*)::int AS c FROM usage_events WHERE organization_id = $1 AND feature_key = 'discovery_runs' AND idempotency_key = $2`,
      [orgId, `discovery-run:${meteredRunId}`],
    );
    assert.equal(keyedEvents.rows[0]!.c, 1, 'exactly one usage event keyed to the run id');

    // 5. Network paths use graph engine + persist relationship_paths
    const pathRes = await call(`/network/paths/${p2}`, 'GET', 'admin');
    assert.equal(pathRes.status, 200, `path: ${JSON.stringify(pathRes.body)}`);
    const path = pathRes.body.path as Array<{ id: string }>;
    assert.equal(path.length, 3, 'self -> p1 -> p2');
    assert.ok(Array.isArray(pathRes.body.alternatives));
    const pathRow = await pool.query(`SELECT hop_count, edge_ids, path_score FROM relationship_paths WHERE organization_id = $1 AND source_person_id = $2 AND target_person_id = $3`, [orgId, selfPersonId, p2]);
    assert.equal(pathRow.rows[0]?.hop_count, 2);
    assert.ok(Array.isArray(pathRow.rows[0]?.edge_ids) && pathRow.rows[0].edge_ids.length === 2);

    // 6. Introduction outcome closes the compounding loop and persists health
    const outcome = await recordIntroductionOutcome({ actor: adminActor as never, proposalId, counterpartyPersonId: p1, rating: 5, isDemo: false });
    assert.ok(outcome?.relationshipId);
    const relRow = await pool.query(`SELECT strength, health_score, evidence_count FROM relationships WHERE id = $1`, [outcome!.relationshipId]);
    assert.ok(Number(relRow.rows[0]?.strength) >= 0.5);
    assert.ok(relRow.rows[0]?.health_score !== null, 'health persisted');
    assert.ok(Number(relRow.rows[0]?.evidence_count) >= 1, 'evidence recorded');
    const healthRes = await call('/relationships/health', 'GET', 'admin');
    assert.equal(healthRes.status, 200);
    const healthMap = healthRes.body.health as Record<string, { band: string }>;
    assert.ok(healthMap[outcome!.relationshipId]);

    // 7. Portfolios CRUD + coverage + duplicate idempotency
    const portfolio = await call('/portfolios', 'POST', 'admin', { name: 'Climate Coverage', description: 'Grid and storage' });
    assert.equal(portfolio.status, 201, `portfolio: ${JSON.stringify(portfolio.body)}`);
    const portfolioId = String((portfolio.body.portfolio as { id: string }).id);
    const item1 = await call(`/portfolios/${portfolioId}/items`, 'POST', 'admin', { itemType: 'person', itemId: p1 });
    assert.equal(item1.status, 201);
    const itemDup = await call(`/portfolios/${portfolioId}/items`, 'POST', 'admin', { itemType: 'person', itemId: p1 });
    assert.equal(itemDup.status, 200);
    assert.equal(itemDup.body.duplicate, true);
    const coverage = await call(`/portfolios/${portfolioId}/coverage`, 'GET', 'admin');
    assert.equal(coverage.status, 200);
    const cov = coverage.body.coverage as { totalItems: number; industries: Array<{ value: string }> };
    assert.equal(cov.totalItems, 1);
    assert.ok(cov.industries.some((i) => i.value === 'Climate Tech'));

    // 7b. Options picker, items list with labels, rename, and item removal
    const optionsRes = await call('/portfolios/options', 'GET', 'admin');
    assert.equal(optionsRes.status, 200, `options: ${JSON.stringify(optionsRes.body)}`);
    assert.ok(((optionsRes.body.options as { people: unknown[] }).people ?? []).length >= 1, 'people options returned');
    const itemsRes = await call(`/portfolios/${portfolioId}/items`, 'GET', 'admin');
    assert.equal(itemsRes.status, 200, `items: ${JSON.stringify(itemsRes.body)}`);
    const portfolioItems = itemsRes.body.items as Array<{ id: string; label: string }>;
    assert.equal(portfolioItems.length, 1);
    assert.ok(portfolioItems[0]!.label.length > 0, 'item label resolved');
    const renameRes = await call(`/portfolios/${portfolioId}`, 'PATCH', 'admin', { name: 'Climate Coverage II' });
    assert.equal(renameRes.status, 200, `rename: ${JSON.stringify(renameRes.body)}`);
    assert.equal((renameRes.body.portfolio as { name: string }).name, 'Climate Coverage II');
    const removeItemRes = await call(`/portfolios/${portfolioId}/items/${portfolioItems[0]!.id}`, 'DELETE', 'admin');
    assert.equal(removeItemRes.status, 200, `remove item: ${JSON.stringify(removeItemRes.body)}`);
    const itemsAfter = await call(`/portfolios/${portfolioId}/items`, 'GET', 'admin');
    assert.equal(((itemsAfter.body.items as unknown[]) ?? []).length, 0);

    // 8. Abuse report create → platform triage → resolve creates suppression
    const abuse = await call('/org/abuse-reports', 'POST', 'admin', { targetType: 'person', targetRef: p2, category: 'harassment', severity: 'high', summary: 'Repeated unsolicited contact' });
    assert.equal(abuse.status, 201, `abuse create: ${JSON.stringify(abuse.body)}`);
    const reportId = String((abuse.body.report as { id: string }).id);
    const platformList = await call('/platform/abuse-reports', 'GET', 'platform');
    assert.equal(platformList.status, 200, `platform list: ${JSON.stringify(platformList.body)}`);
    assert.ok((platformList.body.reports as Array<{ id: string }>).some((r) => r.id === reportId));
    const resolved = await call(`/platform/abuse-reports/${reportId}`, 'PATCH', 'platform', { status: 'resolved', resolution: 'Confirmed; suppressed.' });
    assert.equal(resolved.status, 200, `resolve: ${JSON.stringify(resolved.body)}`);
    assert.equal(resolved.body.suppressionCreated, true);
    const abuseSup = await pool.query(`SELECT id FROM suppression_rules WHERE organization_id = $1 AND subject_key = 'organization' AND counterparty_key = $2 AND rule_reason = 'abuse_report' AND active = true`, [orgId, p2]);
    assert.ok(abuseSup.rowCount && abuseSup.rowCount > 0);

    // 9. Search ranking
    const search = await call('/search?q=climate%20storage', 'GET', 'admin');
    assert.equal(search.status, 200);
    assert.ok((search.body.intents as Array<{ title: string }>).some((i) => i.title === 'Climate storage founders'));

    // 10. Agent registry capabilities + versions
    const agentsRes = await call('/agents', 'GET', 'admin');
    assert.equal(agentsRes.status, 200);
    const agentList = agentsRes.body.agents as Array<{ id: string; capabilities: Array<{ id: string; enabled: boolean }>; versions: Array<{ version: string }> }>;
    const agent = agentList.find((a) => a.id === agentId);
    assert.ok(agent && agent.capabilities.length > 0 && agent.versions.length > 0);
    const capId = agent!.capabilities[0]!.id;
    const capToggle = await call(`/agents/capabilities/${capId}`, 'PATCH', 'admin', { enabled: false });
    assert.equal(capToggle.status, 200);
    assert.equal((capToggle.body.capability as { enabled: boolean }).enabled, false);
    const publish = await call(`/agents/${agentId}/versions`, 'POST', 'admin', { version: '1.1.0', notes: 'Improved graph expansion' });
    assert.equal(publish.status, 201, `publish: ${JSON.stringify(publish.body)}`);
    const dupPublish = await call(`/agents/${agentId}/versions`, 'POST', 'admin', { version: '1.1.0' });
    assert.equal(dupPublish.status, 409);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await pool.query(`DELETE FROM organizations WHERE id = ANY($1::text[])`, [[orgId, platformOrgId]]).catch(() => undefined);
    await pool.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [[adminId, platformId]]).catch(() => undefined);
  }
});
