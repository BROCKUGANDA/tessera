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
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { migrationChecksum, migrationChecksumMatches } from './migration-checksum.mjs';

const { Client } = pg;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(root, 'scripts', 'migrations');
const argvFlagsMigrate = process.argv.slice(2);
const unknownMigrate = argvFlagsMigrate.filter((a) => a !== '--dry-run');
if (unknownMigrate.length > 0) {
  console.error(`migrate.mjs: unknown argument(s) ${unknownMigrate.join(', ')}; usage: node scripts/migrate.mjs [--dry-run]`);
  process.exit(1);
}
const dryRun = argvFlagsMigrate.includes('--dry-run');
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
      applied_at timestamp NOT NULL DEFAULT now(),
      file_sha256 text
    )
  `);
  await client.query('ALTER TABLE public.schema_migrations ADD COLUMN IF NOT EXISTS file_sha256 text');
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migration_failures (
      id text PRIMARY KEY,
      failed_file text,
      applied_before text[],
      detail text,
      recorded_at timestamp NOT NULL DEFAULT now()
    )
  `);
  const ledger = (
    await client.query('SELECT name, file_sha256 FROM public.schema_migrations')
  ).rows;
  const already = new Set(ledger.map((r) => r.name));
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const BASELINE = '20261219_000000_baseline_schema.sql';
  const applied = [];
  const sha256OfFile = (file) => migrationChecksum(readFileSync(join(migrationsDir, file)));
  const checksumMatches = (file, recorded) => migrationChecksumMatches(readFileSync(join(migrationsDir, file)), recorded);
  for (const row of ledger) {
    if (!files.includes(row.name)) continue;
    const sha = sha256OfFile(row.name);
    if (!row.file_sha256) {
      // R3-A-11 / R3-I-02: backfill checksum rows written by the old runner, then
      // every subsequent run can verify the ledger is an unbroken chain.
      await client.query('UPDATE public.schema_migrations SET file_sha256 = $2 WHERE name = $1', [row.name, sha]);
    } else if (!checksumMatches(row.name, row.file_sha256)) {
      throw new Error(`Migration checksum mismatch for ${row.name}: ledger ${row.file_sha256} != file ${sha}`);
    }
  }
  for (const file of files) {
    if (already.has(file)) continue;
    const sqlText = readFileSync(join(migrationsDir, file), 'utf8');
    if (file === BASELINE && !dryRun) {
      // R3-I-01: databases provisioned before the baseline ledger existed already
      // contain the schema. Record the baseline as applied instead of re-running
      // 127 CREATE TABLE statements; a genuinely fresh database has no organizations
      // table and executes the baseline normally.
      const existing = await client.query("SELECT to_regclass('public.organizations') AS name");
      if (existing.rows[0]?.name) {
        await client.query(
          'INSERT INTO public.schema_migrations (name, file_sha256) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING',
          [file, sha256OfFile(file)],
        );
        applied.push({ file, applied: false, reason: 'existing schema; baseline marked applied' });
        continue;
      }
    }
    if (dryRun) {
      applied.push({ file, dryRun: true });
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query(sqlText);
      await client.query(
        'INSERT INTO public.schema_migrations (name, file_sha256) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING',
        [file, sha256OfFile(file)],
      );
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
