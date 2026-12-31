import 'dotenv/config';
import { pool } from '../src/db/index.ts';
import { ensureRolesAndFlags } from '../src/db/seed.ts';

/**
 * CI/test-database bootstrap: insert the canonical roles + feature flags a
 * fresh database needs before DB-gated tests can insert organization members
 * (role_key FK). Production servers run the same function at boot; this
 * script exists so a CI job can provision a throwaway database without
 * booting the full server. Idempotent (on-conflict-do-nothing).
 */
async function main(): Promise<void> {
  await ensureRolesAndFlags();
  console.log('roles + feature flags ensured');
}

main()
  .catch((err) => {
    console.error('ensure-roles failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => undefined);
  });
