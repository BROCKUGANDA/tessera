import 'dotenv/config';
import pg from 'pg';
import { reconcilePaystackSettlements, type SettlementRecord } from '../src/domain/financeReconciliation.ts';

const PAYSTACK_API_BASE = 'https://api.paystack.co';

function argValue(prefix: string): string | undefined {
  const match = process.argv.find((arg) => arg.startsWith(`${prefix}=`));
  return match ? match.slice(prefix.length + 1) : undefined;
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
      data?: Array<{ reference?: string; status?: string; amount?: number; currency?: string; paid_at?: string | null; created_at?: string | null }>;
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
      });
    }
    if (data.length < 100) break;
  }
  return rows;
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
    ssl: /^(require|verify-ca|verify-full|true)$/i.test(process.env['SQL_SSL'] || '') ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 15_000,
  });
  await client.connect();
  try {
    const roleCheck = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'platform_admin'");
    if ((roleCheck.rowCount ?? 0) > 0) await client.query('SET ROLE platform_admin');
    const localResult = await client.query(
      `SELECT reference, status, amount_minor, currency
         FROM paystack_transactions
        WHERE is_demo = false AND mode = 'live'
          AND COALESCE(paid_at, created_at) >= $1 AND COALESCE(paid_at, created_at) < $2`,
      [from, to],
    );
    const local: SettlementRecord[] = localResult.rows.map((row) => ({
      reference: String(row.reference),
      status: String(row.status).toLowerCase(),
      amountMinor: Number(row.amount_minor),
      currency: String(row.currency).toUpperCase(),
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
    const summary = reconcilePaystackSettlements(local, remote);
    const output = {
      reconciledAt: new Date().toISOString(),
      window: { from: from.toISOString(), to: to.toISOString() },
      localRows: local.length,
      remoteRows: remote.length,
      adjustments: adjustmentsResult.rows.map((row) => ({
        kind: String(row.kind),
        status: String(row.status),
        count: Number(row.count),
        amountMinor: Number(row.amount_minor),
      })),
      ...summary,
    };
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
