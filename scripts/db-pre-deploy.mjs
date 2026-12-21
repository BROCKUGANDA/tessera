#!/usr/bin/env node
// Pre-deploy database gate: applies tenant RLS policies and ensures the
// platform_admin bypass role exists so lifecycle/retry workers can run.
// Runs automatically on Render (preDeployCommand) when admin credentials are
// configured (SQL_ADMIN_USER / SQL_ADMIN_PASSWORD, sync:false). Without admin
// credentials it warns loudly and exits 0 so the application still deploys,
// but RLS/role state must be remediated before enterprise traffic.
import 'dotenv/config';
import { spawnSync } from 'node:child_process';

const adminUser = (process.env['SQL_ADMIN_USER'] || '').trim();
const adminPassword = (process.env['SQL_ADMIN_PASSWORD'] || '').trim();

if (!adminUser || !adminPassword) {
  console.error('[db-pre-deploy] WARNING: SQL_ADMIN_USER/SQL_ADMIN_PASSWORD not configured; skipping RLS/role pre-deploy. Production DB RLS policies and platform_admin role must be applied manually (scripts/apply-rls.mjs) before enterprise traffic.');
  process.exit(0);
}

const res = spawnSync(process.execPath, ['scripts/apply-rls.mjs'], { stdio: 'inherit', env: process.env });
if (res.status !== 0) {
  console.error('[db-pre-deploy] RLS pre-deploy FAILED; deploy blocked until database roles/policies are remediated.');
  process.exit(1);
}
console.log('[db-pre-deploy] RLS policies and platform_admin role verified.');
