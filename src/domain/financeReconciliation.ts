export interface SettlementRecord {
  reference: string;
  status: string;
  amountMinor: number;
  currency: string;
}

export type ReconciliationMismatchType =
  | 'missing_on_paystack'
  | 'missing_in_ledger'
  | 'amount_mismatch'
  | 'currency_mismatch';

export interface ReconciliationMismatch {
  reference: string;
  type: ReconciliationMismatchType;
  localAmountMinor?: number;
  remoteAmountMinor?: number;
  localCurrency?: string;
  remoteCurrency?: string;
}

export interface ReconciliationSummary {
  localSettled: number;
  remoteSettled: number;
  matched: number;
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
    matched += 1;
  }

  return {
    localSettled: localSettled.length,
    remoteSettled: remoteSettled.length,
    matched,
    mismatches,
    reconciled: mismatches.length === 0,
  };
}
