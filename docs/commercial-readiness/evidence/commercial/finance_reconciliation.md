# Finance Reconciliation Evidence

**Status:** reconciliation CLI implemented and executed read-only against Paystack live account on 2026-12-22. Live settled revenue/subscription remains unverified (no settled transactions yet).

## Implemented capability

- Pure logic: `src/domain/financeReconciliation.ts` — reconciles successful (`status=success`) settlements only; flags missing ledger rows, missing Paystack rows, amount mismatches and currency mismatches.
- CLI: `scripts/reconcile-paystack.ts` (`npm run finance:reconcile -- --from=YYYY-MM-DD --to=YYYY-MM-DD`).
  - Reads production `paystack_transactions` for live, non-demo rows inside the window.
  - Paginates Paystack `GET /transaction` (live secret key), filters by `paid_at || created_at` within the window.
  - Outputs JSON summary/mismatches without customer PII; exits non-zero on mismatch.
  - Uses `SET ROLE platform_admin` when available to run under RLS with the least-privilege app role.
- Unit coverage: `src/domain/commercialOps.test.ts` (`finance reconciliation detects amount, currency, and missing ledger mismatches`).

## Execution evidence (2026-12-22T00:13:56Z)

Window: `2026-11-22T00:13:52Z` → `2026-12-22T00:13:52Z`

```json
{
  "localRows": 0,
  "remoteRows": 10,
  "localSettled": 0,
  "remoteSettled": 0,
  "matched": 0,
  "mismatches": [],
  "reconciled": true
}
```

Paystack live transaction list read-only summary: 10 transactions, all `abandoned`, 0 successful. No settled revenue exists to mismatch.

## Remaining finance operations gaps

- **Live paid transaction/subscription verification:** requires a real low-value paid checkout with a customer card and Paystack webhook; not performed (no customer data/funds fabricated).
- Refund/dispute ledger handling and tax configuration are not yet implemented; Paystack payout/settlement statement reconciliation is limited to transaction-status/amount/currency reconciliation.
- Monthly finance export to an accounting system remains manual via the JSON output.
