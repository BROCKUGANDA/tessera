import 'dotenv/config';
import pg from 'pg';

/** Mirror the app pool TLS rules: require = TLS without cert verify; verify-ca/verify-full = verify. */
function pgSslOption(mode: string | undefined): false | { rejectUnauthorized: boolean } {
  const m = (mode || '').trim().toLowerCase();
  if (m === 'require') return { rejectUnauthorized: false };
  if (m === 'verify-ca' || m === 'verify-full') return { rejectUnauthorized: true };
  return false;
}

function argValue(prefix: string): string | undefined {
  const match = process.argv.find((arg) => arg.startsWith(`${prefix}=`));
  return match ? match.slice(prefix.length + 1) : undefined;
}

const argvFlagsFinance = process.argv.slice(2);
const unknownFinance = argvFlagsFinance.filter(
  (a) => !a.startsWith('--from=') && !a.startsWith('--to=') && a !== '--summary',
);
if (unknownFinance.length > 0) {
  console.error(`finance-export.ts: unknown argument(s) ${unknownFinance.join(', ')}; usage: npm run finance:export -- [--from=YYYY-MM-DD] [--to=YYYY-MM-DD] [--summary]`);
  process.exit(1);
}

function parseWindow(): { from: Date; to: Date } {
  const to = argValue('--to') || process.env['EXPORT_TO'];
  const from = argValue('--from') || process.env['EXPORT_FROM'];
  const toDate = to ? new Date(to) : new Date();
  const fromDate = from ? new Date(from) : new Date(toDate.getTime() - 365 * 86_400_000);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
    throw new Error('Provide valid --from=YYYY-MM-DD and --to=YYYY-MM-DD values (from must precede to).');
  }
  return { from: fromDate, to: toDate };
}

function csvEscape(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function main(): Promise<void> {
  const { from, to } = parseWindow();
  const summaryOnly = process.argv.includes('--summary');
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
    const rows = await client.query(
      `WITH inv AS (
         SELECT 'invoice' AS record_type, i.issued_at AS occurred_at, i.organization_id,
                i.invoice_number, i.paystack_reference AS reference, 'invoice' AS kind,
                i.status, i.currency, i.amount_minor, i.plan_name AS plan, i.billing_cycle AS cycle,
                bp.tax_id, bp.country AS billing_country
           FROM invoices i
           LEFT JOIN billing_profiles bp ON bp.organization_id = i.organization_id
          WHERE i.is_demo = false AND i.issued_at >= $1 AND i.issued_at < $2
       ), txn AS (
         SELECT 'payment' AS record_type, COALESCE(t.paid_at, t.created_at) AS occurred_at, t.organization_id,
                NULL AS invoice_number, t.reference, 'payment' AS kind, t.status, t.currency,
                t.amount_minor, t.plan_key AS plan, t.billing_cycle AS cycle, bp.tax_id, bp.country AS billing_country
           FROM paystack_transactions t
           LEFT JOIN billing_profiles bp ON bp.organization_id = t.organization_id
          WHERE t.is_demo = false AND t.mode = 'live' AND COALESCE(t.paid_at, t.created_at) >= $1 AND COALESCE(t.paid_at, t.created_at) < $2
       ), adj AS (
         SELECT 'adjustment' AS record_type, a.created_at AS occurred_at, a.organization_id,
                NULL AS invoice_number, a.reference, a.kind, a.status, a.currency, a.amount_minor,
                NULL AS plan, NULL AS cycle, bp.tax_id, bp.country AS billing_country
           FROM billing_adjustments a
           LEFT JOIN billing_profiles bp ON bp.organization_id = a.organization_id
          WHERE a.is_demo = false AND a.created_at >= $1 AND a.created_at < $2
       )
       SELECT * FROM inv UNION ALL SELECT * FROM txn UNION ALL SELECT * FROM adj
       ORDER BY occurred_at ASC, record_type ASC`,
      [from, to],
    );
    if (summaryOnly) {
      const byType: Record<string, number> = {};
      const adjustmentsByKind: Record<string, number> = {};
      for (const row of rows.rows) {
        byType[row.record_type] = (byType[row.record_type] || 0) + 1;
        if (row.record_type === 'adjustment') adjustmentsByKind[`${row.kind}:${row.status}`] = (adjustmentsByKind[`${row.kind}:${row.status}`] || 0) + 1;
      }
      console.log(
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            window: { from: from.toISOString(), to: to.toISOString() },
            rows: rows.rows.length,
            byType,
            adjustmentsByKind,
            note: 'Tax identity/country fields are included for finance computation; tax rates/filings remain finance/legal configuration.',
          },
          null,
          2,
        ),
      );
      return;
    }
    const header = ['record_type', 'occurred_at', 'organization_id', 'invoice_number', 'reference', 'kind', 'status', 'currency', 'amount_minor', 'plan', 'cycle', 'tax_id', 'billing_country'];
    const lines = [header.join(',')];
    for (const row of rows.rows) {
      lines.push(header.map((key) => csvEscape(row[key])).join(','));
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('Finance export failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
