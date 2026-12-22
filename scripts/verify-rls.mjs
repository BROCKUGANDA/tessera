import 'dotenv/config';
import pg from 'pg';

const { Client } = pg;
const ssl = /^(require|verify-ca|verify-full|true)$/i.test(process.env['SQL_SSL'] || '') ? { rejectUnauthorized: false } : undefined;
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
  if (!hasBypass) failures.push('app_role_missing_platform_admin_membership');

  const baseline = new Map();
  if (hasBypass) {
    await client.query('SET ROLE platform_admin');
    for (const org of orgs.rows) {
      const result = await client.query(
        `select table_name, count::int as count from (${[
          ...tableNames.map((table) => `select '${table.replace(/'/g, "''")}' as table_name, count(*) as count from public.${quoteIdent(table)} where organization_id = $1`),
          ...childEntries.map(([table, { parent, fk }]) => `select '${table.replace(/'/g, "''")}' as table_name, count(*) as count from public.${quoteIdent(table)} c join public.${quoteIdent(parent)} p on p.id = c.${quoteIdent(fk)} where p.organization_id = $1`),
        ].join(' UNION ALL ')}) counts`,
        [org.id],
      );
      baseline.set(org.id, new Map(result.rows.map((r) => [r.table_name, Number(r.count)])));
    }
    await client.query('RESET ROLE');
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
        ...childEntries.map(([table, { parent, fk }]) => `select '${table.replace(/'/g, "''")}' as table_name, count(*) as total, count(*) filter (where p.organization_id <> $1) as foreign_rows from public.${quoteIdent(table)} c left join public.${quoteIdent(parent)} p on p.id = c.${quoteIdent(fk)}`),
      ].join(' UNION ALL ')}) counts`,
      [org.id],
    );
    for (const row of result.rows) {
      const expected = baseline.get(org.id)?.get(row.table_name) ?? 0;
      if (Number(row.total) !== expected) failures.push(`${row.table_name}:scoped_count_mismatch:${row.total}!=${expected}`);
      if (Number(row.foreign_rows) !== 0) failures.push(`${row.table_name}:foreign_rows_visible:${row.foreign_rows}`);
    }
  }
  await client.query('RESET app.tenant_id');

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
