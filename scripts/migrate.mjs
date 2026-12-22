#!/usr/bin/env node
// Forward-only, idempotent SQL migration runner.
//
// Applies every `scripts/migrations/*.sql` file in lexical (timestamp-prefixed)
// order inside its own transaction, recording applied files in
// `public.schema_migrations` so re-runs are no-ops. All migration files are
// written with IF NOT EXISTS guards so the runner is also safe on databases
// that were migrated manually before the ledger existed.
//
// Usage: node scripts/migrate.mjs [--dry-run]
// Connection: SQL_* env (admin credentials preferred when configured).
import 'dotenv/config';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(root, 'scripts', 'migrations');
const dryRun = process.argv.includes('--dry-run');
const sslMode = (process.env['SQL_SSL'] || '').trim().toLowerCase();
const ssl =
  sslMode === 'require'
    ? { rejectUnauthorized: false }
    : sslMode === 'verify-ca' || sslMode === 'verify-full'
      ? { rejectUnauthorized: true }
      : false;

const client = new Client({
  host: process.env['SQL_HOST'],
  port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
  user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'],
  password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'],
  database: process.env['SQL_DB_NAME'],
  ssl,
  connectionTimeoutMillis: 15_000,
});

async function main() {
  await client.connect();
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name text PRIMARY KEY,
      applied_at timestamp NOT NULL DEFAULT now()
    )
  `);
  const already = new Set(
    (await client.query('SELECT name FROM public.schema_migrations')).rows.map((r) => r.name),
  );
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const applied = [];
  for (const file of files) {
    if (already.has(file)) continue;
    const sqlText = readFileSync(join(migrationsDir, file), 'utf8');
    if (dryRun) {
      applied.push({ file, dryRun: true });
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query(sqlText);
      await client.query('INSERT INTO public.schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
      await client.query('COMMIT');
      applied.push({ file, applied: true });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      console.error(`[migrate] FAILED ${file}: ${err instanceof Error ? err.message : err}`);
      throw err;
    }
  }
  const tables = await client.query(
    "SELECT count(*)::int AS tables FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
  );
  const tracked = await client.query('SELECT count(*)::int AS n FROM public.schema_migrations');
  console.log(
    JSON.stringify({
      ok: true,
      dryRun,
      totalMigrations: files.length,
      appliedNow: applied,
      recorded: tracked.rows[0].n,
      publicTables: tables.rows[0].tables,
    }),
  );
}

main()
  .catch((err) => {
    console.error('[migrate] failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => undefined);
  });
