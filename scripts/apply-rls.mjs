import 'dotenv/config';
import pg from 'pg';
const { Client } = pg;
const ssl = process.env['SQL_SSL'] === 'require' ? { rejectUnauthorized: false } : process.env['SQL_SSL'] === 'verify-ca' || process.env['SQL_SSL'] === 'verify-full' ? { rejectUnauthorized: true } : false;
const client = new Client({ host: process.env['SQL_HOST'], port: Number(process.env['SQL_PORT'] || 5432), user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'], password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'], database: process.env['SQL_DB_NAME'], ssl });
const PUBLIC_TABLES = ['roles','permissions','promo_codes','feature_flags','contact_requests'];
const APP_ROLE = (process.env['APP_DB_USER'] || '').trim();
async function main() {
  await client.connect();
  const { rows: tenantTables } = await client.query(`SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='organization_id' ORDER BY table_name`);
  const { rows: globalTables } = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name = ANY($1::text[])`, [PUBLIC_TABLES]);
  await client.query('BEGIN');
  for (const { table_name: table } of tenantTables) {
    await client.query(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY`);
    await client.query(`DROP POLICY IF EXISTS tenant_isolation ON public."${table}"`);
    await client.query(`CREATE POLICY tenant_isolation ON public."${table}" USING (current_user = 'platform_admin' OR organization_id = current_setting('app.tenant_id', true)::text) WITH CHECK (current_user = 'platform_admin' OR organization_id = current_setting('app.tenant_id', true)::text)`);
  }
  for (const { table_name: table } of globalTables) {
    await client.query(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY`);
    await client.query(`DROP POLICY IF EXISTS public_access ON public."${table}"`);
    await client.query(`CREATE POLICY public_access ON public."${table}" USING (true) WITH CHECK (true)`);
  }
  // Render/Cloud SQL application users are not superusers and cannot create
  // BYPASSRLS roles. Use a NOLOGIN role that policies explicitly recognise on
  // current_user, granted to the app role for the app's audited bypassScope path.
  await client.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='platform_admin') THEN CREATE ROLE platform_admin NOLOGIN; END IF; END $$;`);
  await client.query('GRANT USAGE ON SCHEMA public TO platform_admin');
  await client.query('GRANT ALL ON ALL TABLES IN SCHEMA public TO platform_admin');
  await client.query('GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO platform_admin');
  await client.query('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO platform_admin');
  await client.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO platform_admin');
  await client.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO platform_admin');
  if (APP_ROLE) {
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [APP_ROLE]);
    if (exists.rowCount === 0) throw new Error(`APP_DB_USER=${APP_ROLE} does not exist.`);
    const q = `"${APP_ROLE.replace(/"/g, '""')}"`;
    await client.query(`GRANT USAGE ON SCHEMA public TO ${q}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${q}`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${q}`);
    await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${q}`);
    await client.query(`GRANT platform_admin TO ${q}`);
    await client.query(`ALTER ROLE ${q} LOGIN NOCREATEDB NOCREATEROLE`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${q}`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${q}`);
  }
  await client.query('COMMIT');
  console.log(JSON.stringify({ ok: true, tenantTables: tenantTables.length, publicTables: globalTables.length, appRole: APP_ROLE || null }));
}
main().catch(async (err) => { await client.query('ROLLBACK').catch(() => undefined); console.error('RLS apply failed:', err instanceof Error ? err.message : err); process.exitCode = 1; }).finally(async () => { await client.end().catch(() => undefined); });
