// End-to-end verification of the privacy / DSAR workflow against a LOCAL server and
// LOCAL database. It creates a throwaway workspace, exercises the real HTTP endpoints
// (session JWT, privacy center, export, compliance request, deletion request/cancel,
// write lock), runs the lifecycle purge after the grace period, checks the last-admin
// safeguard, and cleans up everything it created.
//
// Safety: refuses to run unless both the HTTP base and SQL_HOST are local.
//
// Usage:
//   npm run verify:dsar-e2e -- --base=http://127.0.0.1:3300
//   (SERVER MUST BE RUNNING WITH THE CURRENT CODE; local .env SQL_* connection)
//
// Output: JSON report on stdout; exit code 1 when any check fails.
import 'dotenv/config';
import crypto from 'node:crypto';
import pg from 'pg';
import { mintBoundSessionJwt } from '../src/server/services/sessionJwt.ts';
import { runLifecycleJobs } from '../src/server/services/lifecycle.ts';
import { pool } from '../src/db/index.ts';

function argValue(prefix: string): string | undefined {
  const match = process.argv.find((arg) => arg.startsWith(`${prefix}=`));
  return match ? match.slice(prefix.length + 1) : undefined;
}

const argvFlagsDsar = process.argv.slice(2);
const unknownDsar = argvFlagsDsar.filter((a) => !a.startsWith('--base='));
if (unknownDsar.length > 0) {
  console.error(`verify-dsar-e2e.ts: unknown argument(s) ${unknownDsar.join(', ')}; usage: npm run verify:dsar-e2e -- --base=http://127.0.0.1:3300`);
  process.exit(1);
}
const base = (argValue('--base') || process.env['DSAR_BASE_URL'] || 'http://127.0.0.1:3000').replace(/\/$/, '');
const sqlHost = (process.env['SQL_HOST'] || '').trim().toLowerCase();
const localHosts: readonly string[] = ['localhost', '127.0.0.1', '::1'];
if (!localHosts.includes(sqlHost)) {
  console.error(`Refusing to run: SQL_HOST must be local (got "${sqlHost}").`);
  process.exit(1);
}
try {
  const u = new URL(base);
  if (!localHosts.includes(u.hostname)) {
    console.error(`Refusing to run: --base must be a local URL (got "${base}").`);
    process.exit(1);
  }
} catch {
  console.error(`Refusing to run: invalid --base URL "${base}".`);
  process.exit(1);
}

const PREFIX = 'dsar_e2e_';
const ids = {
  org: `${PREFIX}org`,
  org2: `${PREFIX}org2`,
  user: `${PREFIX}user`,
  admin: `${PREFIX}platform_admin`,
  user2a: `${PREFIX}user2a`,
  user2b: `${PREFIX}user2b`,
  member: `${PREFIX}member`,
  member2a: `${PREFIX}member2a`,
  member2b: `${PREFIX}member2b`,
  sub: `${PREFIX}sub`,
  sub2: `${PREFIX}sub2`,
  profile: `${PREFIX}profile`,
  consent: `${PREFIX}consent`,
  block: `${PREFIX}block`,
  agent: `${PREFIX}agent`,
  memory: `${PREFIX}memory`,
  view: `${PREFIX}view`,
};
const email = 'dsar.e2e@example.test';

const client = new pg.Client({
  host: process.env['SQL_HOST'],
  port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
  user: process.env['SQL_USER'],
  password: process.env['SQL_PASSWORD'],
  database: process.env['SQL_DB_NAME'],
  connectionTimeoutMillis: 15_000,
});

interface StepResult {
  name: string;
  ok: boolean;
  detail?: unknown;
  error?: string;
}
const steps: StepResult[] = [];
function check(name: string, ok: boolean, detail?: unknown): void {
  steps.push({ name, ok, detail });
  if (!ok) console.log(`FAIL ${name}: ${JSON.stringify(detail)}`);
}
async function step(name: string, fn: () => Promise<unknown>): Promise<unknown> {
  try {
    const detail = await fn();
    check(name, true, detail);
    return detail;
  } catch (err) {
    check(name, false, err instanceof Error ? err.message : String(err));
    return null;
  }
}
function assert(cond: unknown, message: string): void {
  if (!cond) throw new Error(message);
}

async function cleanupFixtures(): Promise<void> {
  await client.query('DELETE FROM introduction_proposals WHERE organization_id = ANY($1)', [[ids.org, ids.org2]]).catch(() => undefined);
  await client.query('DELETE FROM subscriptions WHERE organization_id = ANY($1)', [[ids.org, ids.org2]]);
  await client.query('DELETE FROM organization_members WHERE organization_id = ANY($1)', [[ids.org, ids.org2]]);
  await client.query('DELETE FROM organizations WHERE id = ANY($1)', [[ids.org, ids.org2]]);
  await client.query('DELETE FROM users WHERE id = ANY($1)', [[ids.user, ids.admin, ids.user2a, ids.user2b]]);
  await client.query('DELETE FROM compliance_requests WHERE organization_id = ANY($1)', [[ids.org, ids.org2]]);
  await client.query('DELETE FROM security_events WHERE summary LIKE $1', [`%${PREFIX}%`]);
}

async function createFixtures(): Promise<void> {
  await cleanupFixtures();
  const now = new Date();
  await client.query(
    `INSERT INTO organizations (id, slug, name, domain, domain_verified, industry, size_tier, region, plan_tier, status, retention_days, policies, federated_peers, is_demo, created_at, updated_at)
     VALUES ($1, $2, $3, 'example.test', true, 'Venture Capital', '11-50', 'Europe', 'enterprise', 'active', 365, '{}'::jsonb, '[]'::jsonb, false, $4, $4)`,
    [ids.org, 'dsar-e2e', 'DSAR E2E Workspace', now],
  );
  await client.query(
    `INSERT INTO users (id, uid, email, display_name, email_verified, platform_role, status, onboarding_completed, active_organization_id, is_demo, created_at, updated_at, mfa_enabled)
     VALUES ($1, $2, $3, 'DSAR E2E User', true, 'user', 'active', true, $4, false, $5, $5, false),
            ($6, $7, 'dsar.e2e.admin@example.test', 'DSAR E2E Platform Admin', true, 'platform_admin', 'active', true, NULL, false, $5, $5, false)`,
    [ids.user, `${PREFIX}uid`, email, ids.org, now, ids.admin, `${PREFIX}admin_uid`],
  );
  await client.query(
    `INSERT INTO organization_members (id, organization_id, user_id, role_key, department, share_personal_network_for_org, status, joined_at, is_demo)
     VALUES ($1, $2, $3, 'org_admin', 'Investments', false, 'active', $4, false)`,
    [ids.member, ids.org, ids.user, now],
  );
  await client.query(
    `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, seat_limit, seats_used, monthly_price_usd, extra_seats, addons, currency, status, cancel_at_period_end, renews_at, is_demo, updated_at)
     VALUES ($1, $2, 'enterprise', 'Enterprise', 'annual', 50, 1, 4900, 0, '[]'::jsonb, 'USD', 'active', false, $3, false, $3)`,
    [ids.sub, ids.org, new Date(now.getTime() + 365 * 86_400_000)],
  );
  await client.query(
    `INSERT INTO user_profiles (id, user_id, full_name, title, current_organization, bio, is_demo)
     VALUES ($1, $2, 'DSAR E2E User', 'Privacy Tester', 'DSAR E2E Workspace', 'Synthetic DSAR E2E profile', false)`,
    [ids.profile, ids.user],
  );
  await client.query(
    `INSERT INTO consent_records (id, organization_id, user_id, human_authorized, requested_action, authorized_categories, intended_recipient, purpose, policy_version, revocation_state, request_origin, correlation_id, expires_at, is_demo)
     VALUES ($1, $2, $3, true, 'Share professional profile', '["profile"]'::jsonb, 'DSAR counterparty', 'DSAR E2E consent', '2026.12.1', 'active', 'web_workbench', 'corr_dsar_e2e', $4, false)`,
    [ids.consent, ids.org, ids.user, new Date(now.getTime() + 30 * 86_400_000)],
  );
  await client.query(
    `INSERT INTO blocks (id, organization_id, user_id, target_type, target_value, reason, is_demo)
     VALUES ($1, $2, $3, 'email', 'blocked@example.test', 'DSAR E2E block', false)`,
    [ids.block, ids.org, ids.user],
  );
  await client.query(
    `INSERT INTO agents (id, organization_id, owner_user_id, name, agent_type, mission, autonomy_level, status, is_demo)
     VALUES ($1, $2, $3, 'DSAR E2E Agent', 'user_relationship', 'Synthetic DSAR E2E agent', 1, 'active', false)`,
    [ids.agent, ids.org, ids.user],
  );
  await client.query(
    `INSERT INTO agent_memories (id, organization_id, user_id, agent_id, tier, content, source, is_demo)
     VALUES ($1, $2, $3, $4, 'user_persistent', 'Private agent memory for DSAR E2E', 'user_input', false)`,
    [ids.memory, ids.org, ids.user, ids.agent],
  );
  await client.query(
    `INSERT INTO saved_views (id, organization_id, user_id, module, name, filters, is_demo)
     VALUES ($1, $2, $3, 'intents', 'DSAR E2E saved view', '{}'::jsonb, false)`,
    [ids.view, ids.org, ids.user],
  );
}

async function createSecondOrgFixtures(): Promise<void> {
  const now = new Date();
  await client.query(
    `INSERT INTO organizations (id, slug, name, domain, domain_verified, industry, size_tier, region, plan_tier, status, retention_days, policies, federated_peers, is_demo, created_at, updated_at)
     VALUES ($1, 'dsar-e2e-two', 'DSAR E2E Two Admins Workspace', 'example.test', true, 'Venture Capital', '11-50', 'Europe', 'enterprise', 'active', 365, '{}'::jsonb, '[]'::jsonb, false, $2, $2)`,
    [ids.org2, now],
  );
  await client.query(
    `INSERT INTO users (id, uid, email, display_name, email_verified, platform_role, status, onboarding_completed, active_organization_id, is_demo, created_at, updated_at, mfa_enabled)
     VALUES ($1, $2, 'dsar.e2e.a@example.test', 'DSAR E2E Admin A', true, 'user', 'active', true, $3, false, $4, $4, false),
            ($5, $6, 'dsar.e2e.b@example.test', 'DSAR E2E Admin B', true, 'user', 'active', true, $3, false, $4, $4, false)`,
    [ids.user2a, `${PREFIX}uid2a`, ids.org2, now, ids.user2b, `${PREFIX}uid2b`],
  );
  await client.query(
    `INSERT INTO organization_members (id, organization_id, user_id, role_key, department, share_personal_network_for_org, status, joined_at, is_demo)
     VALUES ($1, $3, $4, 'org_admin', 'Investments', false, 'active', $5, false),
            ($2, $3, $6, 'org_admin', 'Investments', false, 'active', $5, false)`,
    [ids.member2a, ids.member2b, ids.org2, ids.user2a, now, ids.user2b],
  );
  await client.query(
    `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, seat_limit, seats_used, monthly_price_usd, extra_seats, addons, currency, status, cancel_at_period_end, renews_at, is_demo, updated_at)
     VALUES ($1, $2, 'enterprise', 'Enterprise', 'annual', 50, 2, 4900, 0, '[]'::jsonb, 'USD', 'active', false, $3, false, $3)`,
    [ids.sub2, ids.org2, new Date(now.getTime() + 365 * 86_400_000)],
  );
}

let userToken = '';
let adminToken = '';
// Session JWTs are bound to a live sessions row (sid) plus the account's reset-token
// version, so they are minted after the fixtures exist.
async function mintE2eTokens(): Promise<void> {
  const user = await mintBoundSessionJwt({ sub: ids.user, org: ids.org, role: 'org_admin', name: 'DSAR E2E User', email }, 'dsar-e2e');
  const admin = await mintBoundSessionJwt({ sub: ids.admin, org: ids.org, role: 'platform_admin', name: 'DSAR E2E Platform Admin', email: 'dsar.e2e.admin@example.test' }, 'dsar-e2e');
  userToken = user.token;
  adminToken = admin.token;
}

type JsonBody = Record<string, unknown>;
function record(value: unknown): JsonBody {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonBody) : {};
}
function list(value: unknown): JsonBody[] {
  return Array.isArray(value) ? value.map(record) : [];
}
async function api(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: unknown; raw: string; headers: Headers }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* keep raw text */
  }
  return { status: res.status, body: parsed, raw: text, headers: res.headers };
}

async function main(): Promise<void> {
  await client.connect();
  await createFixtures();
  await mintE2eTokens();

  await step('session_me', async () => {
    const r = await api('GET', '/api/v1/me', userToken);
    assert(r.status === 200, `expected 200, got ${r.status}: ${r.raw.slice(0, 200)}`);
    const actor = record(record(r.body).actor);
    assert(actor.userId === ids.user, `unexpected actor: ${JSON.stringify(actor)}`);
    assert(actor.organizationId === ids.org, 'unexpected org');
    return { status: r.status, role: actor.role, email: actor.email };
  });

  await step('privacy_overview', async () => {
    const r = await api('GET', '/api/v1/privacy/overview', userToken);
    assert(r.status === 200, `expected 200, got ${r.status}`);
    const body = record(r.body);
    const consents = list(body.consents);
    const blocks = list(body.blocks);
    assert(consents.some((c) => c.id === ids.consent), 'consent not listed');
    assert(blocks.some((b) => b.id === ids.block), 'block not listed');
    return { consents: consents.length, blocks: blocks.length };
  });

  await step('privacy_export_contains_user_data', async () => {
    const r = await api('GET', '/api/v1/privacy/export', userToken);
    assert(r.status === 200, `expected 200, got ${r.status}`);
    assert((r.headers.get('content-disposition') || '').includes('tessera-data-export.json'), 'missing content-disposition');
    const body = record(r.body);
    assert(record(body.profile).fullName === 'DSAR E2E User', 'profile missing in export');
    assert(list(body.consentRecords).some((c) => c.id === ids.consent), 'consent missing in export');
    assert(list(body.blocks).some((b) => b.id === ids.block), 'block missing in export');
    assert(list(body.agentMemories).some((m) => m.id === ids.memory), 'agent memory missing in export');
    assert(list(body.savedViews).some((v) => v.id === ids.view), 'saved view missing in export');
    return { keys: Object.keys(body), exportedAt: body.exportedAt };
  });

  let complianceRequestId = '';
  await step('compliance_request_create_and_org_update', async () => {
    const created = await api('POST', '/api/v1/compliance/requests', userToken, {
      requestType: 'dsar_export',
      notes: 'DSAR E2E verification request',
    });
    assert(created.status === 201, `expected 201, got ${created.status}: ${created.raw.slice(0, 200)}`);
    complianceRequestId = String(record(record(created.body).request).id || '');
    assert(complianceRequestId.startsWith('creq_'), 'missing request id');
    const inReview = await api('PATCH', `/api/v1/org/compliance/requests/${complianceRequestId}`, userToken, { status: 'in_review' });
    assert(inReview.status === 200 && record(record(inReview.body).request).status === 'in_review', `org update failed: ${inReview.status} ${inReview.raw.slice(0, 200)}`);
    const fulfilled = await api('PATCH', `/api/v1/org/compliance/requests/${complianceRequestId}`, userToken, { status: 'fulfilled' });
    assert(fulfilled.status === 200 && record(record(fulfilled.body).request).status === 'fulfilled', `org fulfil failed: ${fulfilled.status}`);
    const listRes = await api('GET', '/api/v1/org/compliance', userToken);
    assert(listRes.status === 200, `org compliance list failed: ${listRes.status}`);
    const listBody = record(listRes.body);
    const requests = list(listBody.requests).length > 0 ? list(listBody.requests) : list(listBody.complianceRequests);
    assert(requests.some((x) => x.id === complianceRequestId && x.status === 'fulfilled'), 'request not listed as fulfilled');
    return { id: complianceRequestId, statuses: ['received', 'in_review', 'fulfilled'] };
  });

  await step('platform_admin_sees_and_updates_request', async () => {
    const overview = await api('GET', '/api/v1/platform/overview', adminToken);
    assert(overview.status === 200, `platform overview failed: ${overview.status}: ${overview.raw.slice(0, 200)}`);
    assert(list(record(overview.body).complianceRequests).some((x) => x.id === complianceRequestId), 'platform overview missing request');
    const patched = await api('PATCH', `/api/v1/platform/compliance-requests/${complianceRequestId}`, adminToken, {
      status: 'in_review',
      reviewNote: 'DSAR E2E platform review note',
    });
    const updated = record(record(patched.body).complianceRequest);
    assert(patched.status === 200 && updated.status === 'in_review', `platform update failed: ${patched.status}: ${patched.raw.slice(0, 200)}`);
    return { status: updated.status, reviewNote: updated.reviewNote };
  });

  await step('deletion_request_sets_pending_and_revokes_consent', async () => {
    const r = await api('POST', '/api/v1/privacy/account/deletion-request', userToken, { reason: 'DSAR E2E deletion test' });
    const body = record(r.body);
    assert(r.status === 200 && body.status === 'pending_deletion', `expected pending_deletion, got ${r.status} ${r.raw.slice(0, 200)}`);
    assert(body.consentRevoked === true, 'consentRevoked not true');
    return { status: body.status, consentRevoked: body.consentRevoked, graceDays: body.graceDays, scheduledDeletionAt: body.scheduledDeletionAt };
  });

  // Account deletion revokes the account's sessions by design, so the walk re-mints
  // a bound session for the pending account before continuing.
  userToken = (await mintBoundSessionJwt({ sub: ids.user, org: ids.org, role: 'org_admin', name: 'DSAR E2E User', email }, 'dsar-e2e')).token;

  await step('write_locked_while_pending_deletion', async () => {
    const blocked = await api('POST', '/api/v1/privacy/blocks', userToken, { targetType: 'email', targetValue: 'late@example.test', reason: 'should be blocked' });
    assert(blocked.status === 423, `expected 423, got ${blocked.status}: ${blocked.raw.slice(0, 200)}`);
    const code = record(blocked.body).code;
    assert(code === 'ACCOUNT_PENDING_DELETION', 'expected ACCOUNT_PENDING_DELETION code');
    return { status: blocked.status, code };
  });

  await step('export_still_allowed_while_pending_deletion', async () => {
    const r = await api('GET', '/api/v1/privacy/export', userToken);
    assert(r.status === 200 && record(record(r.body).account).id === ids.user, `export failed while pending: ${r.status}`);
    const me = await api('GET', '/api/v1/me', userToken);
    const accountStatus = record(record(me.body).actor).accountStatus;
    assert(me.status === 200 && accountStatus === 'pending_deletion', `me accountStatus: ${accountStatus}`);
    return { exportStatus: r.status, accountStatus };
  });

  await step('deletion_cancel_restores_writes', async () => {
    const cancel = await api('POST', '/api/v1/privacy/account/deletion-cancel', userToken, {});
    assert(cancel.status === 200 && record(cancel.body).status === 'active', `cancel failed: ${cancel.status} ${cancel.raw.slice(0, 200)}`);
    const ok = await api('POST', '/api/v1/privacy/blocks', userToken, { targetType: 'email', targetValue: 'after-cancel@example.test', reason: 'allowed after cancel' });
    assert(ok.status === 201, `write after cancel expected 201, got ${ok.status}: ${ok.raw.slice(0, 200)}`);
    return { cancelStatus: record(cancel.body).status, writeAfterCancel: ok.status };
  });

  await step('audit_trail_records_privacy_actions', async () => {
    const r = await api('GET', '/api/v1/org/audit/export?format=json', userToken);
    assert(r.status === 200, `audit export failed: ${r.status}`);
    const actions: string[] = list(record(r.body).events).map((e) => String(e.action ?? ''));
    for (const expected of ['privacy.data_exported', 'privacy.account_deletion_requested', 'privacy.account_deletion_cancelled', 'privacy.block_added', 'compliance.request_submitted']) {
      assert(actions.includes(expected), `missing audit action ${expected} (have: ${[...new Set(actions)].join(', ')})`);
    }
    return { auditCount: actions.length, actions: [...new Set(actions)].slice(0, 12) };
  });

  await step('grace_period_purge_removes_account_and_data', async () => {
    // Re-request deletion and backdate updated_at beyond the grace window
    const again = await api('POST', '/api/v1/privacy/account/deletion-request', userToken, { reason: 'DSAR E2E purge test' });
    assert(again.status === 200 && record(again.body).status === 'pending_deletion', `re-request failed: ${again.status}`);
    await client.query("UPDATE users SET updated_at = now() - interval '31 days' WHERE id = $1 AND status = 'pending_deletion'", [ids.user]);
    const lifecycle = await runLifecycleJobs(new Date());
    assert(Array.isArray(lifecycle.errors) && lifecycle.errors.length === 0, `lifecycle errors: ${JSON.stringify(lifecycle.errors)}`);
    assert(lifecycle.purgedAccounts >= 1, `expected purgedAccounts >= 1, got ${lifecycle.purgedAccounts}`);
    const remaining: Record<string, number> = {};
    const checks: Array<[string, string, string]> = [
      ['users', 'id', ids.user],
      ['user_profiles', 'user_id', ids.user],
      ['organization_members', 'user_id', ids.user],
      ['consent_records', 'user_id', ids.user],
      ['blocks', 'user_id', ids.user],
      ['agent_memories', 'user_id', ids.user],
      ['saved_views', 'user_id', ids.user],
      ['agents', 'owner_user_id', ids.user],
      ['subscriptions', 'organization_id', ids.org],
      ['organizations', 'id', ids.org],
    ];
    for (const [table, col, val] of checks) {
      const res = await client.query(`SELECT count(*)::int AS c FROM ${table} WHERE ${col} = $1`, [val]);
      remaining[table] = res.rows[0].c;
      assert(res.rows[0].c === 0, `${table} still has ${res.rows[0].c} rows after purge`);
    }
    const userRefs = await client.query(`SELECT conrelid::regclass::text AS table, a.attname AS column FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey) WHERE c.confrelid = 'users'::regclass`);
    for (const ref of userRefs.rows) {
      const res = await client.query(`SELECT count(*)::int AS c FROM ${ref.table} WHERE ${ref.column} = $1`, [ids.user]);
      remaining[`${ref.table}.${ref.column}`] = res.rows[0].c;
      assert(res.rows[0].c === 0, `${ref.table}.${ref.column} still has ${res.rows[0].c} rows referencing the purged user`);
    }
    return { lifecycle, remaining, userRefTables: userRefs.rows.length };
  });

  await step('last_admin_safeguard_blocks_purge_and_records_security_event', async () => {
    await createSecondOrgFixtures();
    // Admin A requests deletion; Admin B remains active org_admin
    const tokenA = (
        await mintBoundSessionJwt({ sub: ids.user2a, org: ids.org2, role: 'org_admin', name: 'DSAR E2E Admin A', email: 'dsar.e2e.a@example.test' }, 'dsar-e2e')
      ).token;
    const req = await api('POST', '/api/v1/privacy/account/deletion-request', tokenA, { reason: 'last admin safeguard test' });
    assert(req.status === 200, `deletion request failed: ${req.status}`);
    await client.query("UPDATE users SET updated_at = now() - interval '31 days' WHERE id = $1", [ids.user2a]);
    // Make Admin B a non-admin active member so Admin A is the last active admin in a multi-member org
    await client.query("UPDATE organization_members SET role_key = 'member' WHERE user_id = $1", [ids.user2b]);
    const lifecycle = await runLifecycleJobs(new Date());
    assert(lifecycle.skippedAccounts >= 1, `expected skippedAccounts >= 1, got ${lifecycle.skippedAccounts}`);
    const userStill = await client.query('SELECT status FROM users WHERE id = $1', [ids.user2a]);
    assert(userStill.rows[0]?.status === 'pending_deletion', 'admin A should remain pending_deletion (not purged)');
    const ev = await client.query("SELECT event_type, summary FROM security_events WHERE event_type = 'privacy.deletion_blocked_last_admin' ORDER BY created_at DESC LIMIT 1");
    assert(ev.rows.length > 0, 'expected privacy.deletion_blocked_last_admin security event');
    return { lifecycle: { purgedAccounts: lifecycle.purgedAccounts, skippedAccounts: lifecycle.skippedAccounts, errors: lifecycle.errors }, event: ev.rows[0] };
  });

  await cleanupFixtures();
  const ok = steps.every((s) => s.ok);
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), base, ok, steps }, null, 2));
  if (!ok) process.exitCode = 1;
}

main()
  .catch(async (err) => {
    console.error('DSAR E2E verification crashed:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanupFixtures().catch(() => undefined);
    await client.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
  });
