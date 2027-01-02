import crypto from 'node:crypto';
import { and, eq, like } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { withSystemDb } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { reconcilePaystackSettlements, type SettlementRecord } from '../../../domain/financeReconciliation.ts';

/**
 * Shared Paystack reconciliation core used by the operator CLI
 * (`npm run finance:reconcile`) and the env-gated scheduled runner in the
 * lifecycle worker. Local reads and run persistence run cross-tenant through
 * the system connection; remote reads use the Paystack transactions/transfers
 * APIs exactly as the CLI always has.
 */

const PAYSTACK_API_BASE = 'https://api.paystack.co';

export async function fetchPaystackSettlements(secret: string, from: Date, to: Date): Promise<SettlementRecord[]> {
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

interface TransferRecord { id?: string; amount?: number; currency?: string; status?: string; created_at?: string | null; createdAt?: string | null }

export async function fetchPaystackTransfers(secret: string, from: Date, to: Date): Promise<{ count: number; totalMinor: number; currencies: Record<string, number> }> {
  const agg = { count: 0, totalMinor: 0, currencies: {} as Record<string, number> };
  for (let page = 1; page <= 100; page += 1) {
    const resp = await fetch(`${PAYSTACK_API_BASE}/transfer?perPage=100&page=${page}`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await resp.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: TransferRecord[] };
    // Fail loudly: a partial page aggregate must never be reported as a
    // complete reconciliation (the caller catches and surfaces the error).
    if (!resp.ok || !json.status) throw new Error(json.message || `Paystack transfer list failed (HTTP ${resp.status}).`);
    const data = json.data || [];
    for (const row of data) {
      const occurredAtRaw = row.created_at ?? row.createdAt;
      const occurredAt = occurredAtRaw ? new Date(occurredAtRaw).getTime() : Number.NaN;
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

interface AdjustmentAggregate { kind: string; status: string; count: number; amountMinor: number }

async function loadLocalReconciliationData(from: Date, to: Date): Promise<{ local: SettlementRecord[]; adjustments: AdjustmentAggregate[] }> {
  return withSystemDb(async (sys) => {
    const localResult = await sys.execute(sql`
      SELECT reference, status, amount_minor, currency
        FROM paystack_transactions
       WHERE is_demo = false AND mode = 'live'
         AND COALESCE(paid_at, created_at) >= ${from} AND COALESCE(paid_at, created_at) < ${to}`);
    const localRows = (localResult.rows ?? []) as Array<Record<string, unknown>>;
    const localReferences = localRows.map((row) => String(row.reference));
    const feeByReference = new Map<string, number>();
    if (localReferences.length > 0) {
      const feeResult = await sys.execute(sql`
        SELECT reference_id, COALESCE(SUM(debit_minor), 0)::bigint AS fee_minor
          FROM financial_ledger_entries
         WHERE account = 'provider_fees' AND reference_id = ANY(${localReferences}::text[])
         GROUP BY reference_id`);
      for (const row of (feeResult.rows ?? []) as Array<Record<string, unknown>>) {
        if (typeof row.reference_id === 'string' && Number.isFinite(Number(row.fee_minor))) feeByReference.set(row.reference_id, Number(row.fee_minor));
      }
    }
    const local: SettlementRecord[] = localRows.map((row) => ({
      reference: String(row.reference),
      status: String(row.status).toLowerCase(),
      amountMinor: Number(row.amount_minor),
      currency: String(row.currency).toUpperCase(),
      feeMinor: feeByReference.has(String(row.reference)) ? feeByReference.get(String(row.reference))! : null,
    }));
    const adjustmentsResult = await sys.execute(sql`
      SELECT kind, status, count(*)::int AS count, COALESCE(SUM(amount_minor), 0)::bigint AS amount_minor
        FROM billing_adjustments
       WHERE is_demo = false AND created_at >= ${from} AND created_at < ${to}
       GROUP BY kind, status
       ORDER BY kind, status`);
    const adjustments: AdjustmentAggregate[] = ((adjustmentsResult.rows ?? []) as Array<Record<string, unknown>>).map((row) => ({
      kind: String(row.kind),
      status: String(row.status),
      count: Number(row.count),
      amountMinor: Number(row.amount_minor),
    }));
    return { local, adjustments };
  });
}

export interface PaystackReconciliationOutput {
  reconciledAt: string;
  window: { from: string; to: string };
  localRows: number;
  remoteRows: number;
  transfers: { count: number; totalMinor: number; currencies: Record<string, number> };
  transfersError?: string;
  adjustments: AdjustmentAggregate[];
  localSettled: number;
  remoteSettled: number;
  matched: number;
  feeComparable: number;
  feeUnknown: number;
  mismatches: ReturnType<typeof reconcilePaystackSettlements>['mismatches'];
  reconciled: boolean;
  persisted: boolean;
  runId?: string;
  persistError?: string;
  persistSkipped?: boolean;
}

export async function runPaystackReconciliation(input: {
  secret: string;
  from: Date;
  to: Date;
  persist: boolean;
  createdBy: string;
}): Promise<PaystackReconciliationOutput> {
  const { secret, from, to } = input;
  const { local, adjustments } = await loadLocalReconciliationData(from, to);
  const remote = await fetchPaystackSettlements(secret, from, to);
  let transfers: { count: number; totalMinor: number; currencies: Record<string, number> } = { count: 0, totalMinor: 0, currencies: {} };
  let transfersError: string | undefined;
  try {
    transfers = await fetchPaystackTransfers(secret, from, to);
  } catch (err) {
    transfersError = err instanceof Error ? err.message : String(err);
    console.error('Paystack transfer reconciliation failed:', transfersError);
  }
  const summary = reconcilePaystackSettlements(local, remote);
  const output: PaystackReconciliationOutput = {
    reconciledAt: new Date().toISOString(),
    window: { from: from.toISOString(), to: to.toISOString() },
    localRows: local.length,
    remoteRows: remote.length,
    transfers,
    ...(transfersError ? { transfersError } : {}),
    adjustments,
    ...summary,
    persisted: false,
  };
  if (!input.persist) {
    output.persistSkipped = true;
    return output;
  }
  const runId = `recon_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  try {
    await withSystemDb(async (sys) => {
      await sys.insert(s.providerReconciliationRuns).values({
        id: runId,
        provider: 'paystack',
        windowFrom: from,
        windowTo: to,
        reconciledAt: new Date(),
        reconciled: summary.reconciled,
        localSettled: summary.localSettled,
        remoteSettled: summary.remoteSettled,
        matched: summary.matched,
        feeComparable: summary.feeComparable ?? 0,
        feeUnknown: summary.feeUnknown ?? 0,
        summary: output as unknown as Record<string, unknown>,
        createdBy: input.createdBy,
      });
    });
    output.persisted = true;
    output.runId = runId;
  } catch (err) {
    output.persistError = err instanceof Error ? err.message.slice(0, 240) : 'Unable to persist reconciliation run.';
    return output;
  }
  if (!summary.reconciled) {
    await alertOnReconciliationRun(runId).catch((err) => console.error('Reconciliation mismatch alert failed:', err instanceof Error ? err.message : err));
  }
  return output;
}

/**
 * Raise one deduped high-severity security event for a persisted run that
 * finished with mismatches. Alerting failures never fail the run itself.
 * Returns true when a new event was recorded.
 */
export async function alertOnReconciliationRun(runId: string): Promise<boolean> {
  return withSystemDb(async (sys) => {
    const [run] = await sys.select().from(s.providerReconciliationRuns).where(eq(s.providerReconciliationRuns.id, runId)).limit(1);
    if (!run || run.reconciled) return false;
    const mismatches = (run.summary as { mismatches?: unknown[] } | null)?.mismatches;
    const mismatchCount = Array.isArray(mismatches) ? mismatches.length : Math.max(0, run.localSettled + run.remoteSettled - run.matched * 2);
    const [existing] = await sys
      .select({ id: s.securityEvents.id })
      .from(s.securityEvents)
      .where(and(eq(s.securityEvents.eventType, 'provider_reconciliation_mismatch'), like(s.securityEvents.summary, `%${runId}%`)))
      .limit(1);
    if (existing) return false;
    await sys.insert(s.securityEvents).values({
      id: `sec_${crypto.randomBytes(8).toString('hex')}`,
      organizationId: null,
      severity: 'high',
      eventType: 'provider_reconciliation_mismatch',
      summary: `Provider reconciliation run ${runId} (${run.provider}) finished with ${mismatchCount} mismatch(es) for window ${run.windowFrom.toISOString()} to ${run.windowTo.toISOString()}. Investigate in Commercial Control Centre > Reconciliation.`,
      isDemo: false,
    });
    return true;
  });
}
