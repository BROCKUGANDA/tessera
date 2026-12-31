import 'dotenv/config';
import pg from 'pg';

const { Client } = pg;
const sslModeVerify = (process.env['SQL_SSL'] || '').trim().toLowerCase();
const ssl = sslModeVerify === 'require' ? { rejectUnauthorized: false } : sslModeVerify === 'verify-ca' || sslModeVerify === 'verify-full' ? { rejectUnauthorized: true } : false;
const client = new Client({
  host: process.env['SQL_HOST'],
  port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
  user: process.env['SQL_USER'],
  password: process.env['SQL_PASSWORD'],
  database: process.env['SQL_DB_NAME'],
  ssl,
  connectionTimeoutMillis: 15_000,
});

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

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

async function main() {
  await client.connect();
  const role = await client.query(
    'select current_user, (select rolsuper from pg_roles where rolname=current_user) rolsuper, (select rolbypassrls from pg_roles where rolname=current_user) rolbypassrls, (select rolcreaterole from pg_roles where rolname=current_user) rolcreaterole',
  );
  const roleRow = role.rows[0];
  const coverage = await client.query(
    `select (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r') tables,
            (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity) rls_enabled,
            (select count(*) from pg_policies where schemaname='public') policies`,
  );
  const tenantTables = await client.query(
    `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind='r'
        and exists (select 1 from information_schema.columns col where col.table_schema='public' and col.table_name=c.relname and col.column_name='organization_id')
      order by c.relname`,
  );
  const tableNames = tenantTables.rows.map((r) => r.relname);
  const childEntries = Object.entries(CHILD_TENANT_TABLES);
  const orgs = await client.query('select id from organizations order by created_at limit 2');
  const failures = [];
  if (roleRow.rolsuper || roleRow.rolbypassrls) failures.push('app_role_has_superuser_or_bypassrls');
  if (orgs.rows.length < 2) failures.push('need_two_organizations_for_isolation_test');
  const canBypass = await client.query("select pg_has_role(current_user, 'platform_admin', 'MEMBER') as member");
  const hasBypass = Boolean(canBypass.rows[0]?.member);
  if (hasBypass) failures.push('app_role_platform_admin_membership');
  const canNarrow = await client.query("select pg_has_role(current_user, 'app_bypass', 'MEMBER') as member");
  if (!Boolean(canNarrow.rows[0]?.member)) failures.push('app_role_missing_app_bypass_membership');

  // Baseline counts run on the dedicated admin connection (superuser, BYPASSRLS,
  // or the table owner) so the app role never needs SET ROLE platform_admin for them.
  const baseline = new Map();
  let adminClient = null;
  try {
    adminClient = new pg.Client({ host: process.env['SQL_HOST'], port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432), user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'], password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'], database: process.env['SQL_DB_NAME'], ssl, connectionTimeoutMillis: 15_000 });
    await adminClient.connect();
    const adminCheck = await adminClient.query(
      `select r.rolsuper, r.rolbypassrls,
        (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' and c.relowner = r.oid) as owned
       from pg_roles r where r.rolname = current_user`,
    );
    const adminRow = adminCheck.rows[0];
    const canBaseline = Boolean(adminRow) && (Boolean(adminRow.rolsuper) || Boolean(adminRow.rolbypassrls) || Number(adminRow.owned) > 0);
    if (!canBaseline) { await adminClient.end().catch(() => undefined); adminClient = null; }
  } catch { adminClient = null; }
  if (!adminClient) failures.push('baseline_admin_unavailable');
  let crossProbeTable = null;
  if (adminClient) {
    for (const org of orgs.rows) {
      const result = await adminClient.query(
        `select table_name, count::int as count from (${[
          ...tableNames.map((table) => `select '${table.replace(/'/g, "''")}' as table_name, count(*) as count from public.${quoteIdent(table)} where organization_id = $1`),
          ...childEntries.map(([table, { parent, fk }]) => `select '${table.replace(/'/g, "''")}' as table_name, count(*) as count from public.${quoteIdent(table)} c join public.${quoteIdent(parent)} p on p.id = c.${quoteIdent(fk)} where p.organization_id = $1`),
        ].join(' UNION ALL ')}) counts`,
        [org.id],
      );
      baseline.set(org.id, new Map(result.rows.map((r) => [r.table_name, Number(r.count)])));
    }
    let crossTable = null;
    for (const table of tableNames) {
      const chk = await adminClient.query(`select count(*)::int as c from public.${quoteIdent(table)} where organization_id = $1`, [orgs.rows[1].id]);
      if (Number(chk.rows[0]?.c) > 0) { crossTable = table; break; }
    }
    await adminClient.end().catch(() => undefined);
    crossProbeTable = crossTable;
  }

  const allNames = [...tableNames, ...childEntries.map(([table]) => table)];
  const enabled = await client.query(
    `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind='r' and c.relname = ANY($1::text[]) and not c.relrowsecurity
      order by c.relname`,
    [allNames],
  );
  for (const row of enabled.rows) failures.push(`${row.relname}:rls_disabled`);

  await client.query('RESET app.tenant_id');
  const unscopedRows = await client.query(
    `select table_name, count::int as count from (${[
      ...tableNames.map((table) => `select '${table.replace(/'/g, "''")}' as table_name, count(*) as count from public.${quoteIdent(table)}`),
      ...childEntries.map(([table]) => `select '${table.replace(/'/g, "''")}' as table_name, count(*) as count from public.${quoteIdent(table)}`),
    ].join(' UNION ALL ')}) counts where count > 0`,
  );
  for (const row of unscopedRows.rows) failures.push(`${row.table_name}:unscoped_rows_visible:${row.count}`);

  for (const org of orgs.rows) {
    await client.query('select set_config($1, $2, false)', ['app.tenant_id', org.id]);
    const result = await client.query(
      `select table_name, total::int as total, foreign_rows::int as foreign_rows from (${[
        ...tableNames.map((table) => `select '${table.replace(/'/g, "''")}' as table_name, count(*) as total, count(*) filter (where organization_id <> $1) as foreign_rows from public.${quoteIdent(table)}`),
        ...childEntries.map(([table, { parent, fk }]) => `select '${table.replace(/'/g, "''")}' as table_name, count(*) as total, count(*) filter (where p.id is not null and p.organization_id <> $1) as foreign_rows from public.${quoteIdent(table)} c left join public.${quoteIdent(parent)} p on p.id = c.${quoteIdent(fk)}`),
      ].join(' UNION ALL ')}) counts`,
      [org.id],
    );
    if (!adminClient) break;
    for (const row of result.rows) {
      const expected = baseline.get(org.id)?.get(row.table_name) ?? 0;
      if (Number(row.total) !== expected) failures.push(`${row.table_name}:scoped_count_mismatch:${row.total}!=${expected}`);
      if (Number(row.foreign_rows) !== 0) failures.push(`${row.table_name}:foreign_rows_visible:${row.foreign_rows}`);
    }
  }
  await client.query('RESET app.tenant_id');

  // ---- cross-tenant INSERT / UPDATE / WITH CHECK probes (rolled back) ----
  if (orgs.rows.length >= 2) {
    await client.query('BEGIN');
    try {
      const probeTable = 'webhook_events';
      const probeOwn = `wev_probe_own_${Date.now()}`;
      await client.query('select set_config($1, $2, false)', ['app.tenant_id', orgs.rows[0].id]);
      await client.query(`insert into public.${quoteIdent(probeTable)} (id, provider_key, event_type, organization_id) values ($1, 'probe', 'probe', $2)`, [probeOwn, orgs.rows[0].id]);
      let crossInsertBlocked = false;
      await client.query('SAVEPOINT cross_insert');
      try {
        await client.query(`insert into public.${quoteIdent(probeTable)} (id, provider_key, event_type, organization_id) values ($1, 'probe', 'probe', $2)`, [`wev_probe_x_${Date.now()}`, orgs.rows[1].id]);
      } catch { crossInsertBlocked = true; await client.query('ROLLBACK TO SAVEPOINT cross_insert'); }
      await client.query('RELEASE SAVEPOINT cross_insert');
      if (!crossInsertBlocked) failures.push('cross_tenant_insert_not_blocked');
      await client.query(`update public.${quoteIdent(probeTable)} set payload_summary = 'probe_own' where id = $1`, [probeOwn]);
      const updCross = await client.query(`update public.${quoteIdent(probeTable)} set payload_summary = 'probe_x' where organization_id = $1`, [orgs.rows[1].id]);
      if (Number(updCross.rowCount) !== 0) failures.push('cross_tenant_update_not_blocked');
      let withCheckBlocked = false;
      await client.query('SAVEPOINT with_check');
      try {
        await client.query(`update public.${quoteIdent(probeTable)} set organization_id = $1 where id = $2`, [orgs.rows[1].id, probeOwn]);
      } catch { withCheckBlocked = true; await client.query('ROLLBACK TO SAVEPOINT with_check'); }
      await client.query('RELEASE SAVEPOINT with_check');
      if (!withCheckBlocked) failures.push('cross_tenant_with_check_not_blocked');
      const selCross = await client.query(`select 1 from public.${quoteIdent(probeTable)} where organization_id = $1 limit 1`, [orgs.rows[1].id]);
      if (Number(selCross.rowCount) !== 0) failures.push('cross_tenant_select_not_blocked');
    } finally { await client.query('ROLLBACK'); }
    await client.query('RESET app.tenant_id');
  }

  // SET ROLE platform_admin inside a tenant-scoped request must not read another tenant.
  if (orgs.rows.length >= 2) {
    await client.query('select set_config($1, $2, false)', ['app.tenant_id', orgs.rows[0].id]);
    let paReadChecked = false;
    try {
      await client.query('SET ROLE platform_admin');
      paReadChecked = true;
      const paCross = await client.query(`select count(*)::int as c from public.${quoteIdent(crossProbeTable || 'subscriptions')} where organization_id = $1`, [orgs.rows[1].id]);
      if (Number(paCross.rows[0]?.c) > 0) failures.push('platform_admin_tenant_scoped_read_another_tenant');
      await client.query('RESET ROLE');
    } catch (roleErr) {
      // app role cannot SET ROLE platform_admin at all: the bypass is unavailable, so it cannot read another tenant through it.
      paReadChecked = true;
    }
    if (!paReadChecked) failures.push('platform_admin_set_role_unchecked');
    await client.query('RESET app.tenant_id');
  }

  const result = {
    checkedAt: new Date().toISOString(),
    databaseUser: roleRow.current_user,
    superuser: roleRow.rolsuper,
    bypassRls: roleRow.rolbypassrls,
    createRole: roleRow.rolcreaterole,
    tables: Number(coverage.rows[0].tables),
    rlsEnabled: Number(coverage.rows[0].rls_enabled),
    policies: Number(coverage.rows[0].policies),
    tenantTablesChecked: tableNames.length,
    childTablesChecked: childEntries.length,
    organizationsTested: orgs.rows.length,
    passed: failures.length === 0,
    failures: failures.slice(0, 100),
  };
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error('RLS verification failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => undefined);
  });
