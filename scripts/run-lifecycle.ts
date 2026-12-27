import 'dotenv/config';
import { runLifecycleJobs } from '../src/server/services/lifecycle.ts';
import { pool } from '../src/db/index.ts';
(async () => {
  const purgesEnabled = process.env['ENABLE_LIFECYCLE_JOBS'] === 'true';
  const result = await runLifecycleJobs(new Date(), purgesEnabled);
  console.log(JSON.stringify({ at: new Date().toISOString(), ...result }, null, 2));
  if (result.errors.length) process.exitCode = 1;
})().catch((err) => { console.error('Lifecycle run failed:', err instanceof Error ? err.message : err); process.exitCode = 1; }).finally(async () => { await pool.end().catch(() => undefined); });
