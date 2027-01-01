// Idempotent / resumable backfill for free-text PII field encryption.
//
// Covers (see src/server/services/piiFieldEncryption.ts for the registry):
//   user_profiles.private_agent_notes
//   relationships.private_note
//   agent_memories.content
//   introduction_rooms.brief
//   introduction_messages.body
//   support_cases.description, support_cases.resolution_note
//   contact_requests.message, contact_requests.review_note
//   compliance_requests.notes, compliance_requests.review_note
//
// Legacy plaintext (and any migration-default empty strings) is left as-is
// until this runs; the app dual-reads plaintext and envelopes, so deploying
// the code first and running this afterwards is safe. Every value is encrypted
// with AES-256-GCM under a per-field HKDF purpose and AAD bound to row id +
// column, so a row moved to another id/column fails authentication.
//
// Usage:
//   npx tsx scripts/backfill-pii-encryption.ts                  # dry run (default)
//   npx tsx scripts/backfill-pii-encryption.ts --apply          # write envelopes
//   npx tsx scripts/backfill-pii-encryption.ts --apply --batch-size=250
//
// Runs against the external/production database via the SQL_ADMIN_* connection
// settings (same pattern as scripts/backfill-at-rest-encryption.ts). Requires
// DATA_ENCRYPTION_KEY (or WEBHOOK_SECRET_ENCRYPTION_KEY) so nothing is silently
// left plaintext. Already-encrypted values under the current key are skipped,
// which makes re-runs safe; values encrypted under DATA_ENCRYPTION_KEY_PREVIOUS
// are decrypted with the fallback key and re-encrypted under the current key.
// Rows that are tampered, undecryptable, or changed concurrently are reported
// by id (never by content) and make the process exit non-zero.
import 'dotenv/config';
import pg from 'pg';
import { resolvePgSsl } from '../src/db/ssl.ts';
import { dataEncryptionConfigured, isDataAtRestEnvelope } from '../src/server/services/fieldEncryption.ts';
import {
  PII_FIELDS,
  PII_FIELD_KEYS,
  planPiiBackfill,
  type PiiFieldKey,
} from '../src/server/services/piiFieldEncryption.ts';

const args = process.argv.slice(2);
let apply = false;
let batchSize = 500;
const problems: string[] = [];

for (const arg of args) {
  if (arg === '--apply') {
    apply = true;
    continue;
  }
  const batchMatch = /^--batch-size=(\d+)$/.exec(arg);
  if (batchMatch) {
    batchSize = Number(batchMatch[1]);
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 5000) {
      console.error('backfill-pii-encryption.ts: --batch-size must be an integer between 1 and 5000.');
      process.exit(1);
    }
    continue;
  }
  console.error(`backfill-pii-encryption.ts: unknown argument "${arg}"; usage: npx tsx scripts/backfill-pii-encryption.ts [--apply] [--batch-size=N]`);
  process.exit(1);
}

if (!dataEncryptionConfigured()) {
  console.error('[pii-backfill] DATA_ENCRYPTION_KEY / WEBHOOK_SECRET_ENCRYPTION_KEY is not configured; refusing to run because data would remain plaintext.');
  process.exit(1);
}

const client = new pg.Client({
  host: process.env['SQL_HOST'],
  port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
  user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'],
  password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'],
  database: process.env['SQL_DB_NAME'],
  ssl: resolvePgSsl(),
  connectionTimeoutMillis: 15_000,
});

interface FieldReport {
  table: string;
  column: string;
  scanned: number;
  empty: number;
  /** Legacy plaintext values newly encrypted. */
  migrated: number;
  /** Values encrypted under the previous key and re-encrypted under the current key. */
  rotated: number;
  /** Values already encrypted under the current key (no-op). */
  alreadyProtected: number;
  problems: number;
}

const MAX_PROBLEM_ROWS = 50;
const problemRows: Array<{ field: string; id: string; reason: string }> = [];
const problemIdSet = new Set<string>();

function recordProblem(field: string, id: string, reason: string): number {
  problems.push(`${field}[${id}]: ${reason}`);
  const key = `${field}\u0000${id}`;
  if (!problemIdSet.has(key)) {
    problemIdSet.add(key);
    if (problemRows.length < MAX_PROBLEM_ROWS) problemRows.push({ field, id, reason });
  }
  return 1;
}

async function backfillField(field: PiiFieldKey): Promise<FieldReport> {
  const { table, column } = PII_FIELDS[field];
  // Identifiers come from the static registry above (never from user input).
  const sqlTable = `public."${table}"`;
  const sqlColumn = `"${column}"`;
  const report: FieldReport = {
    table,
    column,
    scanned: 0,
    empty: 0,
    migrated: 0,
    rotated: 0,
    alreadyProtected: 0,
    problems: 0,
  };

  let lastId = '';
  for (;;) {
    // Keyset pagination keeps memory bounded and lets a re-run resume
    // naturally after any partial progress.
    const { rows } = await client.query(
      `SELECT id, ${sqlColumn} AS value FROM ${sqlTable} WHERE id > $1 ORDER BY id ASC LIMIT $2`,
      [lastId, batchSize],
    );
    if (rows.length === 0) break;

    for (const row of rows) {
      const id = String(row.id);
      lastId = id;
      report.scanned += 1;

      const stored = row.value == null ? null : String(row.value);
      const plan = planPiiBackfill(field, id, stored);
      if (plan.action === 'skip-empty') {
        report.empty += 1;
        continue;
      }
      if (plan.action === 'skip-current') {
        report.alreadyProtected += 1;
        continue;
      }
      if (plan.action === 'problem') {
        report.problems += 1;
        recordProblem(`${table}.${column}`, id, plan.reason || 'problem');
        continue;
      }
      if (!plan.next || !isDataAtRestEnvelope(plan.next)) {
        report.problems += 1;
        recordProblem(`${table}.${column}`, id, 'encryption-produced-no-envelope');
        continue;
      }

      if (apply) {
        // Compare-and-swap on the value we just read so a concurrent write is
        // never overwritten. If the row changed, report it and let the next
        // run pick up the new value (which the app already encrypts on write).
        const result =
          stored == null
            ? await client.query(`UPDATE ${sqlTable} SET ${sqlColumn} = $1 WHERE id = $2 AND ${sqlColumn} IS NULL`, [plan.next, id])
            : await client.query(`UPDATE ${sqlTable} SET ${sqlColumn} = $1 WHERE id = $2 AND ${sqlColumn} = $3`, [plan.next, id, stored]);
        if (result.rowCount !== 1) {
          report.problems += 1;
          recordProblem(`${table}.${column}`, id, 'concurrent-update');
          continue;
        }
      }

      if (plan.action === 'rotate') report.rotated += 1;
      else report.migrated += 1;
    }
  }
  return report;
}

async function main(): Promise<void> {
  await client.connect();
  const fields: Record<string, FieldReport> = {};
  const totals = { scanned: 0, empty: 0, migrated: 0, rotated: 0, alreadyProtected: 0, problems: 0 };

  for (const field of PII_FIELD_KEYS) {
    const { table, column } = PII_FIELDS[field];
    const report = await backfillField(field);
    fields[`${table}.${column}`] = report;
    totals.scanned += report.scanned;
    totals.empty += report.empty;
    totals.migrated += report.migrated;
    totals.rotated += report.rotated;
    totals.alreadyProtected += report.alreadyProtected;
    totals.problems += report.problems;
  }

  const output = {
    at: new Date().toISOString(),
    mode: apply ? 'apply' : 'dry-run',
    batchSize,
    fields,
    totals,
    problemRows,
    problemRowsTruncated: totals.problems > problemRows.length,
  };
  console.log(JSON.stringify(output, null, 2));

  if (totals.problems > 0) {
    console.error(`[pii-backfill] ${totals.problems} row(s) need attention (see fields/totals/problemRows); inspect and re-run.`);
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('PII encryption backfill failed:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => undefined);
  });
