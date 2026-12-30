#!/usr/bin/env node
// Pre-deploy database gate: applies forward-only SQL migrations, then tenant RLS
// policies and the platform_admin bypass role so lifecycle/retry workers can run.
// Runs automatically on Render (preDeployCommand) when admin credentials are
// configured (SQL_ADMIN_USER / SQL_ADMIN_PASSWORD, sync:false). Without admin
// credentials it warns loudly and exits 0 so the application still deploys,
// but migrations/RLS/role state must be remediated before enterprise traffic.
import 'dotenv/config';
import { spawnSync } from 'node:child_process';

const adminUser = (process.env['SQL_ADMIN_USER'] || '').trim();
const adminPassword = (process.env['SQL_ADMIN_PASSWORD'] || '').trim();

if (!adminUser || !adminPassword) {
  if (process.env['NODE_ENV'] === 'production') {
    console.error('[db-pre-deploy] FAILED: SQL_ADMIN_USER/SQL_ADMIN_PASSWORD are required in production; refusing to deploy without applying migrations and RLS policies.');
    process.exit(1);
  }
  console.error('[db-pre-deploy] WARNING: SQL_ADMIN_USER/SQL_ADMIN_PASSWORD not configured; skipping migration/RLS/role pre-deploy (non-production only - production fails closed). Set both to run migrations and RLS before deploys.');
  process.exit(0);
}

const migrations = spawnSync(process.execPath, ['scripts/migrate.mjs'], { stdio: 'inherit', env: process.env });
if (migrations.status !== 0) {
  console.error('[db-pre-deploy] Migration pre-deploy FAILED; deploy blocked until migrations are remediated.');
  process.exit(1);
}
const res = spawnSync(process.execPath, ['scripts/apply-rls.mjs'], { stdio: 'inherit', env: process.env });
if (res.status !== 0) {
  console.error('[db-pre-deploy] RLS pre-deploy FAILED; deploy blocked until database roles/policies are remediated.');
  process.exit(1);
}
console.log('[db-pre-deploy] Migrations, RLS policies and platform_admin role verified.');
