import 'dotenv/config';
import { runPaystackReconciliation } from '../src/server/services/commercial/paystackReconciliation.ts';

/**
 * Operator CLI for provider reconciliation. The heavy lifting (local loads,
 * Paystack fetches, comparison, persistence, mismatch alerting) lives in
 * src/server/services/commercial/paystackReconciliation.ts and is shared
 * with the env-gated scheduled runner in the lifecycle worker.
 */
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

async function main(): Promise<void> {
  const secret = (process.env['PAYSTACK_SECRET_KEY'] || '').trim();
  if (secret.length < 10) throw new Error('PAYSTACK_SECRET_KEY is required for reconciliation.');
  const { from, to } = parseWindow();
  const persist = !argvFlagsReconcile.includes('--no-persist');
  const output = await runPaystackReconciliation({
    secret,
    from,
    to,
    persist,
    createdBy: 'reconcile-paystack CLI',
  });
  console.log(JSON.stringify(output, null, 2));
  if (!output.reconciled || (persist && !output.persisted)) process.exitCode = 1;
}

main().catch((err) => {
  console.error('Finance reconciliation failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
