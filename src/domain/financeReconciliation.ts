import { serializeCsvSafe } from './billingAndTools.ts';

export interface SettlementRecord {
  reference: string;
  status: string;
  amountMinor: number;
  currency: string;
  /** Provider fee in minor units, when verified evidence exists. Do not default unknown to zero. */
  feeMinor?: number | null;
}

export type ReconciliationMismatchType =
  | 'missing_on_paystack'
  | 'missing_in_ledger'
  | 'amount_mismatch'
  | 'currency_mismatch'
  | 'fee_mismatch'
  | 'fee_evidence_missing';

export interface ReconciliationMismatch {
  reference: string;
  type: ReconciliationMismatchType;
  localAmountMinor?: number;
  remoteAmountMinor?: number;
  localCurrency?: string;
  remoteCurrency?: string;
  localFeeMinor?: number;
  remoteFeeMinor?: number;
}

export interface ReconciliationSummary {
  localSettled: number;
  remoteSettled: number;
  matched: number;
  /** Matched payments where both sides had verified fee evidence. */
  feeComparable: number;
  /** Matched payments where at least one side had no fee evidence (unknown, not zero). */
  feeUnknown: number;
  mismatches: ReconciliationMismatch[];
  reconciled: boolean;
}

/**
 * Reconciles successful settlements only. Pending/failed/abandoned rows are not
 * revenue and are intentionally excluded; they are counted separately by callers.
 */
export function reconcilePaystackSettlements(
  localRecords: readonly SettlementRecord[],
  remoteRecords: readonly SettlementRecord[],
): ReconciliationSummary {
  // R3-C-10: a refunded local transaction still corresponds to a settled Paystack
  // charge (refund is a separate adjustment row). Excluding it made every refund
  // look like a missing_in_ledger mismatch.
  const settledStatuses = new Set(['success', 'refunded', 'partially_refunded']);
  const localSettled = localRecords.filter((r) => settledStatuses.has(r.status));
  const remoteSettled = remoteRecords.filter((r) => settledStatuses.has(r.status));
  const localByRef = new Map(localSettled.map((r) => [r.reference, r]));
  const remoteByRef = new Map(remoteSettled.map((r) => [r.reference, r]));
  const mismatches: ReconciliationMismatch[] = [];
  const references = new Set([...localByRef.keys(), ...remoteByRef.keys()]);
  let matched = 0;

  for (const reference of [...references].sort()) {
    const local = localByRef.get(reference);
    const remote = remoteByRef.get(reference);
    if (!local) {
      mismatches.push({ reference, type: 'missing_in_ledger' });
      continue;
    }
    if (!remote) {
      mismatches.push({ reference, type: 'missing_on_paystack' });
      continue;
    }
    const localCurrency = local.currency.toUpperCase();
    const remoteCurrency = remote.currency.toUpperCase();
    if (local.amountMinor !== remote.amountMinor) {
      mismatches.push({
        reference,
        type: 'amount_mismatch',
        localAmountMinor: local.amountMinor,
        remoteAmountMinor: remote.amountMinor,
      });
      continue;
    }
    if (localCurrency !== remoteCurrency) {
      mismatches.push({
        reference,
        type: 'currency_mismatch',
        localCurrency,
        remoteCurrency,
      });
      continue;
    }
    const localFee = typeof local.feeMinor === 'number' && Number.isFinite(local.feeMinor) ? local.feeMinor : null;
    const remoteFee = typeof remote.feeMinor === 'number' && Number.isFinite(remote.feeMinor) ? remote.feeMinor : null;
    if (remoteFee !== null && localFee === null) {
      mismatches.push({
        reference,
        type: 'fee_evidence_missing',
        remoteFeeMinor: remoteFee,
      });
    } else if (localFee !== null && remoteFee !== null && localFee !== remoteFee) {
      mismatches.push({
        reference,
        type: 'fee_mismatch',
        localFeeMinor: localFee,
        remoteFeeMinor: remoteFee,
      });
    }
    matched += 1;
  }

  let feeComparable = 0;
  let feeUnknown = 0;
  for (const record of localByRef.values()) {
    const remote = remoteByRef.get(record.reference);
    if (!remote) continue;
    const localFee = typeof record.feeMinor === 'number' && Number.isFinite(record.feeMinor) ? record.feeMinor : null;
    const remoteFee = typeof remote.feeMinor === 'number' && Number.isFinite(remote.feeMinor) ? remote.feeMinor : null;
    if (localFee !== null && remoteFee !== null) feeComparable += 1;
    else feeUnknown += 1;
  }

  return {
    localSettled: localSettled.length,
    remoteSettled: remoteSettled.length,
    matched,
    feeComparable,
    feeUnknown,
    mismatches,
    reconciled: mismatches.length === 0,
  };
}

/**
 * Render a run's mismatches as CSV for finance export. Uses the shared
 * spreadsheet-safe serializer (formula-prefix neutralization + quoting), so
 * provider references can never inject formulas into an analyst's sheet.
 */
export function buildReconciliationMismatchCsv(summary: {
  mismatches?: ReadonlyArray<{
    reference: string;
    type: string;
    localAmountMinor?: number;
    remoteAmountMinor?: number;
    localCurrency?: string;
    remoteCurrency?: string;
    localFeeMinor?: number;
    remoteFeeMinor?: number;
  }>;
}): string {
  const headers = ['reference', 'type', 'localAmountMinor', 'remoteAmountMinor', 'localCurrency', 'remoteCurrency', 'localFeeMinor', 'remoteFeeMinor'];
  const rows = (summary.mismatches ?? []).map((mismatch) => [
    mismatch.reference,
    mismatch.type,
    mismatch.localAmountMinor ?? '',
    mismatch.remoteAmountMinor ?? '',
    mismatch.localCurrency ?? '',
    mismatch.remoteCurrency ?? '',
    mismatch.localFeeMinor ?? '',
    mismatch.remoteFeeMinor ?? '',
  ]);
  return serializeCsvSafe(headers, rows);
}
