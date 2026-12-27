#!/usr/bin/env node
// Rehash legacy audit rows written before the hash covered actorUserId/actorLabel/
// createdAt/isDemo. Rewrites each org chain in append order under the per-org
// advisory lock so verification stays valid after the hash-scheme change.
import crypto from 'node:crypto';
import 'dotenv/config';
import pg from 'pg';
const ssl = process.env['SQL_SSL'] === 'require' ? { rejectUnauthorized: false } : process.env['SQL_SSL'] === 'verify-ca' || process.env['SQL_SSL'] === 'verify-full' ? { rejectUnauthorized: true } : false;
const client = new pg.Client({ host: process.env['SQL_HOST'], port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432), user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'], password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'], database: process.env['SQL_DB_NAME'], ssl });
async function main() {
  await client.connect();
  const orgs = await client.query('SELECT DISTINCT organization_id FROM audit_events ORDER BY organization_id');
  let rehashed = 0; let orgsDone = 0;
  for (const row of orgs.rows) {
    const orgId = row.organization_id;
    await client.query('BEGIN');
    try {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [orgId]);
      const rows = await client.query('SELECT * FROM audit_events WHERE organization_id = $1 ORDER BY created_at ASC, id ASC', [orgId]);
      let expectedPrev = 'GENESIS';
      for (const ev of rows.rows) {
        const chainPayload = [expectedPrev, ev.id, ev.organization_id, ev.action, ev.resource_type, ev.resource_id, ev.outcome, ev.summary, ev.correlation_id, ev.actor_user_id ?? null, ev.actor_label ?? '', ev.created_at instanceof Date ? ev.created_at.toISOString() : String(ev.created_at ?? ''), ev.is_demo ?? false];
        const chainHash = crypto.createHash('sha256').update(JSON.stringify(chainPayload)).digest('hex');
        const storedPrev = ev.prev_hash ?? 'GENESIS';
        const selfPayload = [storedPrev, ev.id, ev.organization_id, ev.action, ev.resource_type, ev.resource_id, ev.outcome, ev.summary, ev.correlation_id, ev.actor_user_id ?? null, ev.actor_label ?? '', ev.created_at instanceof Date ? ev.created_at.toISOString() : String(ev.created_at ?? ''), ev.is_demo ?? false];
        const selfHash = crypto.createHash('sha256').update(JSON.stringify(selfPayload)).digest('hex');
        const storedHashOk = typeof ev.event_hash === 'string' && selfHash === ev.event_hash;
        if (storedHashOk && ev.prev_hash === expectedPrev && chainHash === ev.event_hash) {
          expectedPrev = ev.event_hash;
          continue; // already matches the chain: never rewrite a sound row
        }
        if (storedHashOk && ev.prev_hash !== expectedPrev) {
          throw new Error(`linkage tamper at ${ev.id}: self-consistent row does not chain; hashes left untouched`);
        }
        await client.query('UPDATE audit_events SET prev_hash = $1, event_hash = $2 WHERE id = $3', [expectedPrev, chainHash, ev.id]);
        expectedPrev = chainHash;
        rehashed += 1;
      }
      await client.query('COMMIT');
      orgsDone += 1;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      console.error(`[rehash] org ${orgId} failed: ${err instanceof Error ? err.message : err}`);
      process.exitCode = 1;
    }
  }
  console.log(JSON.stringify({ ok: process.exitCode ? false : true, orgs: orgsDone, eventsRehashed: rehashed }));
}
main().catch((err) => { console.error('[rehash] failed:', err instanceof Error ? err.message : err); process.exitCode = 1; }).finally(async () => { await client.end().catch(() => undefined); });
