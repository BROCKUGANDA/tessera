import { postLedgerEvent, type LedgerTransaction } from './ledger.ts';

/** Accept only finite non-negative fee evidence that cannot exceed the captured amount. */
export function normalizeProviderFeeMinor(feeMinor: unknown, amountMinor: number): number | null {
  if (feeMinor === undefined || feeMinor === null) return null;
  const value = Number(feeMinor);
  if (!Number.isFinite(value) || value < 0 || value > amountMinor) return null;
  return Math.round(value);
}

/**
 * Post the verified provider fee as its own expense journal after the existing
 * gross settlement posting. The shared idempotency key makes retries safe and
 * leaves net cash equal to gross cash minus the provider fee.
 */
export async function postProviderFeeJournal(input: {
  organizationId: string;
  reference: string;
  currency: string;
  feeMinor: number;
}, existingTx?: LedgerTransaction): Promise<void> {
  if (!(input.feeMinor > 0)) return;
  await postLedgerEvent({
    organizationId: input.organizationId,
    referenceType: 'payment_fee',
    referenceId: input.reference,
    currency: input.currency,
    idempotencyKey: `payment-fee:${input.reference}`,
    entries: [
      { account: 'provider_fees', debitMinor: input.feeMinor, description: `Provider fee ${input.reference}` },
      { account: 'cash', creditMinor: input.feeMinor, description: `Provider fee withheld ${input.reference}` },
    ],
  }, existingTx);
}
