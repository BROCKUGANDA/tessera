import 'dotenv/config';
import pg from 'pg';
import { resolvePgSsl } from './pg-ssl.mjs';
const { Client } = pg;
const ssl = resolvePgSsl();
const client = new Client({ host: process.env['SQL_HOST'], port: Number(process.env['SQL_PORT'] || 5432), user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'], password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'], database: process.env['SQL_DB_NAME'], ssl });
const PUBLIC_TABLES = ['roles','permissions','promo_codes','feature_flags','plans','plan_versions','plan_features','add_ons','usage_meters','credit_packages','tax_configurations','currency_rates','pricing_rules','marketplace_listings','lifecycle_campaigns'];
const APP_ROLE = (process.env['APP_DB_USER'] || '').trim();
let clientConnected = false;

// Narrow bypass tables for the app_bypass role (granted ONLY to the app role, never
// platform_admin). Lookup tables are read cross-tenant before the row's organization is
// known (pre-actor hash lookups, Paystack reference resolution); bookkeeping tables
// carry null-organization rows until a tenant is resolved; platform read tables serve
// the platform console's explicit per-query helper (app.platform_scope gated).
const LOOKUP_BYPASS_TABLES = new Set(['api_keys','scim_tokens','workspace_invitations','paystack_transactions']);
const BOOKKEEPING_BYPASS_TABLES = new Set(['webhook_events','security_events']);
const PLATFORM_READ_TABLES = new Set(['abuse_reports','support_access_grants','support_cases','security_events','compliance_requests','billing_profiles','invoices','paystack_transactions','agent_tasks','ai_cost_events','credit_transactions','credit_wallets','credit_allocations','financial_ledger_entries','dunning_attempts','credit_notes','finance_resolution_requests','payment_methods','entitlements','usage_events','subscriptions','promotion_redemptions','customer_health_scores','billing_adjustments','acquisition_costs','add_on_purchases','enterprise_contracts','purchase_orders','cost_centers','spending_approvals','workspace_licenses','white_label_licenses','partner_accounts','referral_events','partner_commissions','partner_payouts','marketplace_purchases','cancellation_events','customer_cohort_snapshots']);

function tenantPolicyUsing(table) {
  const tenantArm = "organization_id = current_setting('app.tenant_id', true)::text";
  const platformArm = "(current_user = 'platform_admin' AND current_setting('app.tenant_id', true) IS NULL)";
  const arms = [platformArm, tenantArm];
  if (LOOKUP_BYPASS_TABLES.has(table) && table !== 'subscriptions') arms.push("(current_user = 'app_bypass' AND current_setting('app.bypass_lookup', true) = 'on')");
  if (table === 'subscriptions') arms.push("(current_user = 'app_bypass' AND (organization_id = current_setting('app.tenant_id', true)::text OR current_setting('app.webhook_resolve', true) = 'on' OR current_setting('app.platform_scope', true) = 'on'))");
  if (BOOKKEEPING_BYPASS_TABLES.has(table)) arms.push("(current_user = 'app_bypass' AND (organization_id IS NULL OR organization_id = current_setting('app.tenant_id', true)::text OR current_setting('app.webhook_resolve', true) = 'on' OR current_setting('app.platform_scope', true) = 'on'))");
  if (table === 'audit_events') arms.push("(current_user = 'app_bypass' AND current_setting('app.platform_scope', true) = 'on')");
  if (PLATFORM_READ_TABLES.has(table)) arms.push("(current_user = 'app_bypass' AND current_setting('app.platform_scope', true) = 'on')");
  return arms.join(' OR ');
}

// Child tables without organization_id are isolated through their parent row.
// Identity/global tables (organizations, users, user_profiles, notification_preferences,
// expertise_records, skills, a2a_nonces) intentionally remain application-filtered:
// they are user-global or static lookup tables without a single tenant owner.
const CHILD_TENANT_TABLES = {
  agent_authorizations: { parent: 'agents', fk: 'agent_id' },
  agent_capabilities: { parent: 'agents', fk: 'agent_id' },
  agent_versions: { parent: 'agents', fk: 'agent_id' },
  agent_task_retries: { parent: 'agent_tasks', fk: 'task_id' },
  agent_tool_calls: { parent: 'agents', fk: 'agent_id' },
  consent_revocations: { parent: 'consent_records', fk: 'consent_record_id' },
  integration_scopes: { parent: 'connected_integrations', fk: 'integration_id' },
  sync_runs: { parent: 'connected_integrations', fk: 'integration_id' },
  intent_constraints: { parent: 'intents', fk: 'intent_id' },
  intent_exclusions: { parent: 'intents', fk: 'intent_id' },
  introduction_approvals: { parent: 'introduction_proposals', fk: 'proposal_id' },
  introduction_events: { parent: 'introduction_proposals', fk: 'proposal_id' },
  introduction_messages: { parent: 'introduction_rooms', fk: 'room_id' },
  introduction_participants: { parent: 'introduction_proposals', fk: 'proposal_id' },
  match_explanations: { parent: 'match_candidates', fk: 'match_id' },
  match_feedback: { parent: 'match_candidates', fk: 'match_id' },
  relationship_evidence: { parent: 'relationships', fk: 'relationship_id' },
  salon_event_rsvps: { parent: 'salon_events', fk: 'event_id' },
  invoice_items: { parent: 'invoices', fk: 'invoice_id' },
  subscription_items: { parent: 'subscriptions', fk: 'subscription_id' },
};

async function main() {
  if (!APP_ROLE && process.env['NODE_ENV'] === 'production') {
    throw new Error('APP_DB_USER is required in production: apply-rls would otherwise silently skip the runtime-role grants (table DML + app_bypass membership).');
  }
  await client.connect();
  clientConnected = true;
  const { rows: tenantTables } = await client.query(`SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='organization_id' ORDER BY table_name`);
  const { rows: globalTables } = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name = ANY($1::text[])`, [PUBLIC_TABLES]);
  await client.query('BEGIN');
  for (const { table_name: table } of tenantTables) {
    await client.query(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY`);
    await client.query(`DROP POLICY IF EXISTS tenant_isolation ON public."${table}"`);
    if (table === 'sessions') {
      // Legacy sessions carry organization_id only informationally (the login org at
      // mint). Tenant-scoping them by organization_id hides a user's other-org session
      // rows after a workspace switch, so logout/revoke/list/delete silently miss
      // cross-org sessions. Scope sessions by user instead: the row's user_id must
      // match the request's app.user_id GUC (set by applyTenant), the narrow
      // app_bypass lookup window (pre-actor auth reads) keeps hash/id lookups, and
      // platform console reads keep the platform arm.
      const sessionsArms = [
        "(current_user = 'platform_admin' AND current_setting('app.tenant_id', true) IS NULL)",
        "(current_user = 'app_bypass' AND current_setting('app.bypass_lookup', true) = 'on')",
        "user_id = current_setting('app.user_id', true)::text",
      ].join(' OR ');
      await client.query(`DROP POLICY IF EXISTS sessions_user_scope ON public."sessions"`);
      await client.query(`CREATE POLICY sessions_user_scope ON public."sessions" USING (${sessionsArms}) WITH CHECK (${sessionsArms})`);
      continue;
    }
    await client.query(`CREATE POLICY tenant_isolation ON public."${table}" USING (${tenantPolicyUsing(table)}) WITH CHECK (${tenantPolicyUsing(table)})`);
  }
  for (const { table_name: table } of globalTables) {
    await client.query(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY`);
    await client.query(`DROP POLICY IF EXISTS public_access ON public."${table}"`);
    // Global catalog tables stay publicly readable (USING true) but only platform
    // console writes may mutate them: any tenant member role reaching a catalog write
    // without the platform bypass fails closed instead of rewriting global pricing.
    // promo_codes is exempt: checkout settlement increments redemption_count from a
    // tenant-scoped app-role connection, so its write arm stays open (route guards +
    // step-up own that surface) rather than breaking paid checkout.
    const catalogWriteArm = table === 'promo_codes'
      ? 'true'
      : "(current_user = 'platform_admin') OR (current_user = 'app_bypass' AND current_setting('app.platform_scope', true) = 'on')";
    await client.query(`CREATE POLICY public_access ON public."${table}" USING (true) WITH CHECK (${catalogWriteArm})`);
  }
  // contact_requests carries inbound PII (fullName/email/message) with no single
  // tenant owner until assigned: tenant-scoped app sessions must never read or
  // write rows outside their tenant arm, so the legacy public_access USING(true)
  // is replaced by a tenant-scoped policy. Platform console reads keep working
  // through the narrow app_bypass + app.platform_scope arm; unauthenticated
  // inbound submissions insert organization_id IS NULL rows through the insert arm.
  {
    const contactArms = "(current_user = 'platform_admin') OR (current_user = 'app_bypass' AND current_setting('app.platform_scope', true) = 'on') OR (organization_id IS NOT NULL AND organization_id = current_setting('app.tenant_id', true)::text)";
    await client.query(`ALTER TABLE public."contact_requests" ENABLE ROW LEVEL SECURITY`);
    await client.query(`DROP POLICY IF EXISTS public_access ON public."contact_requests"`);
    await client.query(`DROP POLICY IF EXISTS tenant_isolation ON public."contact_requests"`);
    await client.query(`CREATE POLICY tenant_isolation ON public."contact_requests" USING (${contactArms}) WITH CHECK (${contactArms})`);
    await client.query(`DROP POLICY IF EXISTS contact_requests_inbound_insert ON public."contact_requests"`);
    await client.query(`CREATE POLICY contact_requests_inbound_insert ON public."contact_requests" FOR INSERT WITH CHECK (organization_id IS NULL OR ${contactArms})`);
  }
  {
    // Financial reconciliation runs have no organization_id and no tenant owner;
    // give them an RLS floor so only platform console reads/writes reach them and
    // any org-scoped route that ever joins them fails closed instead of leaking.
    const platformArms = "(current_user = 'platform_admin' AND current_setting('app.tenant_id', true) IS NULL) OR (current_user = 'app_bypass' AND current_setting('app.platform_scope', true) = 'on')";
    await client.query(`ALTER TABLE public."provider_reconciliation_runs" ENABLE ROW LEVEL SECURITY`);
    await client.query(`ALTER TABLE public."provider_reconciliation_runs" FORCE ROW LEVEL SECURITY`);
    await client.query(`DROP POLICY IF EXISTS provider_reconciliation_platform ON public."provider_reconciliation_runs"`);
    await client.query(`CREATE POLICY provider_reconciliation_platform ON public."provider_reconciliation_runs" USING (${platformArms}) WITH CHECK (${platformArms})`);
  }
  let childPolicies = 0;
  for (const [table, { parent, fk }] of Object.entries(CHILD_TENANT_TABLES)) {
    const exists = await client.query(`SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`, [table]);
    const parentExists = await client.query(`SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name='organization_id'`, [parent]);
    if (exists.rowCount === 0 || parentExists.rowCount === 0) continue;
    await client.query(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY`);
    await client.query(`DROP POLICY IF EXISTS tenant_isolation ON public."${table}"`);
    await client.query(
      `CREATE POLICY tenant_isolation ON public."${table}" USING ((current_user = 'platform_admin' AND current_setting('app.tenant_id', true) IS NULL) OR EXISTS (SELECT 1 FROM public."${parent}" parent_row WHERE parent_row.id = public."${table}"."${fk}" AND parent_row.organization_id = current_setting('app.tenant_id', true)::text)) WITH CHECK ((current_user = 'platform_admin' AND current_setting('app.tenant_id', true) IS NULL) OR EXISTS (SELECT 1 FROM public."${parent}" parent_row WHERE parent_row.id = public."${table}"."${fk}" AND parent_row.organization_id = current_setting('app.tenant_id', true)::text))`,
    );
    childPolicies += 1;
  }
  // Render/Cloud SQL application users are not superusers and cannot create
  // BYPASSRLS roles. Use NOLOGIN roles that policies explicitly recognise on
  // current_user. platform_admin stays member-free: the app role is granted ONLY the
  // narrow app_bypass role so it can never SET ROLE platform_admin (ALL-tables grant).
  await client.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='platform_admin') THEN CREATE ROLE platform_admin NOLOGIN; END IF; END $$;`);
  await client.query('GRANT USAGE ON SCHEMA public TO platform_admin');
  await client.query('GRANT ALL ON ALL TABLES IN SCHEMA public TO platform_admin');
  await client.query('GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO platform_admin');
  await client.query('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO platform_admin');
  await client.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO platform_admin');
  await client.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO platform_admin');
  await client.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_bypass') THEN CREATE ROLE app_bypass NOLOGIN; END IF; END $$;`);
  await client.query('GRANT USAGE ON SCHEMA public TO app_bypass');
  await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_bypass');
  await client.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_bypass');
  await client.query('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_bypass');
  await client.query('REVOKE UPDATE, DELETE ON public.schema_migrations FROM app_bypass');
  if (APP_ROLE) {
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [APP_ROLE]);
    if (exists.rowCount === 0) throw new Error(`APP_DB_USER=${APP_ROLE} does not exist.`);
    const q = `"${APP_ROLE.replace(/"/g, '""')}"`;
    await client.query(`GRANT USAGE ON SCHEMA public TO ${q}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${q}`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${q}`);
    await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${q}`);
    await client.query(`GRANT app_bypass TO ${q}`);
    await client.query(`ALTER ROLE ${q} LOGIN NOCREATEDB NOCREATEROLE`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${q}`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${q}`);
    // schema_migrations is an append-only ledger: the app role must never UPDATE/DELETE
    // its rows (migration replay/tamper guard). Revoked directly and from platform_admin
    // so the app role's platform_admin membership cannot re-grant DELETE/UPDATE through it.
    await client.query(`REVOKE UPDATE, DELETE ON public.schema_migrations FROM ${q}`);
    await client.query('REVOKE UPDATE, DELETE ON public.schema_migrations FROM platform_admin');
  }
  await client.query('COMMIT');
  console.log(JSON.stringify({ ok: true, tenantTables: tenantTables.length, childTables: childPolicies, publicTables: globalTables.length, appRole: APP_ROLE || null }));
}
main().catch(async (err) => { if (clientConnected) await client.query('ROLLBACK').catch(() => undefined); console.error('RLS apply failed:', err instanceof Error ? err.message : err); process.exitCode = 1; }).finally(async () => { await client.end().catch(() => undefined); });
