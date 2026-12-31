import 'dotenv/config';
import crypto from 'node:crypto';
import pg from 'pg';
import { reconcilePaystackSettlements, type SettlementRecord } from '../src/domain/financeReconciliation.ts';

/** Mirror the app pool TLS rules: require = TLS without cert verify; verify-ca/verify-full = verify. */
function pgSslOption(mode: string | undefined): false | { rejectUnauthorized: boolean } {
  const m = (mode || '').trim().toLowerCase();
  if (m === 'require') return { rejectUnauthorized: false };
  if (m === 'verify-ca' || m === 'verify-full') return { rejectUnauthorized: true };
  return false;
}

const PAYSTACK_API_BASE = 'https://api.paystack.co';

function argValue(prefix: string): string | undefined {
  const match = process.argv.find((arg) => arg.startsWith(`${prefix}=`));
  return match ? match.slice(prefix.length + 1) : undefined;
}

const argvFlagsReconcile = process.argv.slice(2);
const unknownReconcile = argvFlagsReconcile.filter((a) => !a.startsWith('--from=') && !a.startsWith('--to=') && a !== '--no-persist' && a !== '--persist');
if (unknownReconcile.length > 0) {
  console.error(`reconcile-paystack.ts: unknown argument(s) ${unknownReconcile.join(', ')}; usage: npm run finance:reconcile -- [--from=YYYY-MM-DD] [--to=YYYY-MM-DD] [--no-persist]`);
  process.exit(1);
}

function parseWindow(): { from: Date; to: Date } {
  const to = argValue('--to') || process.env['RECONCILE_TO'];
  const from = argValue('--from') || process.env['RECONCILE_FROM'];
  const toDate = to ? new Date(to) : new Date();
  const fromDate = from ? new Date(from) : new Date(toDate.getTime() - 30 * 86_400_000);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
    throw new Error('Provide a valid --from=YYYY-MM-DD and --to=YYYY-MM-DD range (from must precede to).');
  }
  return { from: fromDate, to: toDate };
}

async function fetchPaystackSettlements(secret: string, from: Date, to: Date): Promise<SettlementRecord[]> {
  const rows: SettlementRecord[] = [];
  for (let page = 1; page <= 100; page += 1) {
    const resp = await fetch(`${PAYSTACK_API_BASE}/transaction?perPage=100&page=${page}`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await resp.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: Array<{ reference?: string; status?: string; amount?: number; currency?: string; fees?: number | string | null; paid_at?: string | null; created_at?: string | null }>;
    };
    if (!resp.ok || !json.status) throw new Error(json.message || `Paystack transaction list failed (HTTP ${resp.status}).`);
    const data = json.data || [];
    for (const row of data) {
      if (!row.reference) continue;
      const occurredAt = row.paid_at || row.created_at;
      const timestamp = occurredAt ? new Date(occurredAt).getTime() : Number.NaN;
      if (!Number.isFinite(timestamp) || timestamp < from.getTime() || timestamp >= to.getTime()) continue;
      rows.push({
        reference: row.reference,
        status: String(row.status || 'unknown').toLowerCase(),
        amountMinor: Number(row.amount || 0),
        currency: String(row.currency || 'USD').toUpperCase(),
        feeMinor: row.fees !== undefined && row.fees !== null && Number.isFinite(Number(row.fees)) ? Math.round(Number(row.fees)) : null,
      });
    }
    if (data.length < 100) break;
  }
  return rows;
}

interface TransferRecord { id?: string; amount?: number; currency?: string; status?: string; createdAt?: string | null }

async function fetchPaystackTransfers(secret: string, from: Date, to: Date): Promise<{ count: number; totalMinor: number; currencies: Record<string, number> }> {
  const agg = { count: 0, totalMinor: 0, currencies: {} as Record<string, number> };
  for (let page = 1; page <= 100; page += 1) {
    const resp = await fetch(`${PAYSTACK_API_BASE}/transfer?perPage=100&page=${page}`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) break;
    const json = (await resp.json().catch(() => ({}))) as { status?: boolean; data?: TransferRecord[] };
    if (!json.status) break;
    const data = json.data || [];
    for (const row of data) {
      const occurredAt = row.createdAt ? new Date(row.createdAt).getTime() : Number.NaN;
      if (!Number.isFinite(occurredAt) || occurredAt < from.getTime() || occurredAt >= to.getTime()) continue;
      agg.count += 1;
      const amount = Number(row.amount || 0);
      agg.totalMinor += amount;
      const cur = String(row.currency || 'USD').toUpperCase();
      agg.currencies[cur] = (agg.currencies[cur] || 0) + amount;
    }
    if (data.length < 100) break;
  }
  return agg;
}

async function main(): Promise<void> {
  const secret = (process.env['PAYSTACK_SECRET_KEY'] || '').trim();
  if (secret.length < 10) throw new Error('PAYSTACK_SECRET_KEY is required for reconciliation.');
  const { from, to } = parseWindow();
  const client = new pg.Client({
    host: process.env['SQL_HOST'],
    port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
    user: process.env['SQL_USER'],
    password: process.env['SQL_PASSWORD'],
    database: process.env['SQL_DB_NAME'],
    ssl: pgSslOption(process.env['SQL_SSL']),
    connectionTimeoutMillis: 15_000,
  });
  await client.connect();
  try {
    const narrowCheck = await client.query("SELECT pg_has_role(current_user, 'app_bypass', 'MEMBER') AS m");
    if (Boolean(narrowCheck.rows[0]?.m)) {
      await client.query('SET ROLE app_bypass');
      await client.query("SELECT set_config('app.platform_scope', 'on', false)");
    }
    const localResult = await client.query(
      `SELECT reference, status, amount_minor, currency
         FROM paystack_transactions
        WHERE is_demo = false AND mode = 'live'
          AND COALESCE(paid_at, created_at) >= $1 AND COALESCE(paid_at, created_at) < $2`,
      [from, to],
    );
    const localReferences = localResult.rows.map((row) => String(row.reference));
    const feeByReference = new Map<string, number>();
    if (localReferences.length > 0) {
      const feeResult = await client.query(
        `SELECT reference_id, COALESCE(SUM(debit_minor), 0)::bigint AS fee_minor
           FROM financial_ledger_entries
          WHERE account = 'provider_fees' AND reference_id = ANY($1::text[])
          GROUP BY reference_id`,
        [localReferences],
      );
      for (const row of feeResult.rows) {
        if (typeof row.reference_id === 'string' && Number.isFinite(Number(row.fee_minor))) feeByReference.set(row.reference_id, Number(row.fee_minor));
      }
    }
    const local: SettlementRecord[] = localResult.rows.map((row) => ({
      reference: String(row.reference),
      status: String(row.status).toLowerCase(),
      amountMinor: Number(row.amount_minor),
      currency: String(row.currency).toUpperCase(),
      feeMinor: feeByReference.has(String(row.reference)) ? feeByReference.get(String(row.reference))! : null,
    }));
    const adjustmentsResult = await client.query(
      `SELECT kind, status, count(*)::int AS count, COALESCE(SUM(amount_minor), 0)::bigint AS amount_minor
         FROM billing_adjustments
        WHERE is_demo = false AND created_at >= $1 AND created_at < $2
        GROUP BY kind, status
        ORDER BY kind, status`,
      [from, to],
    );
    const remote = await fetchPaystackSettlements(secret, from, to);
    let transfers: { count: number; totalMinor: number; currencies: Record<string, number> } = { count: 0, totalMinor: 0, currencies: {} };
    try {
      transfers = await fetchPaystackTransfers(secret, from, to);
    } catch (err) {
      console.error('Paystack transfer reconciliation failed:', err instanceof Error ? err.message : err);
    }
    const summary = reconcilePaystackSettlements(local, remote);
    const output: Record<string, unknown> = {
      reconciledAt: new Date().toISOString(),
      window: { from: from.toISOString(), to: to.toISOString() },
      localRows: local.length,
      remoteRows: remote.length,
      transfers: transfers,
      adjustments: adjustmentsResult.rows.map((row) => ({
        kind: String(row.kind),
        status: String(row.status),
        count: Number(row.count),
        amountMinor: Number(row.amount_minor),
      })),
      ...summary,
    };
    if (!argvFlagsReconcile.includes('--no-persist')) {
      const runId = `recon_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      try {
        await client.query(
          `INSERT INTO provider_reconciliation_runs
             (id, provider, window_from, window_to, reconciled_at, reconciled, local_settled, remote_settled, matched, fee_comparable, fee_unknown, summary, created_by)
           VALUES ($1, 'paystack', $2, $3, now(), $4, $5, $6, $7, $8, $9, $10::jsonb, 'reconcile-paystack CLI')`,
          [
            runId, from, to, summary.reconciled, summary.localSettled, summary.remoteSettled, summary.matched,
            summary.feeComparable ?? 0, summary.feeUnknown ?? 0, JSON.stringify(output),
          ],
        );
        output.persisted = true;
        output.runId = runId;
      } catch (err) {
        output.persisted = false;
        output.persistError = err instanceof Error ? err.message.slice(0, 240) : 'Unable to persist reconciliation run.';
        process.exitCode = 1;
      }
    } else {
      output.persisted = false;
      output.persistSkipped = true;
    }
    console.log(JSON.stringify(output, null, 2));
    if (!summary.reconciled) process.exitCode = 1;
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('Finance reconciliation failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
