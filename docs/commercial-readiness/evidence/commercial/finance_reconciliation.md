# Finance Reconciliation Evidence

**Updated:** 2026-12-22. Live settled revenue remains zero because there are no successful payments; capability is implemented and read-only production runs pass.

## Implemented capability

- `src/domain/financeReconciliation.ts`: reconciles successful settlements; flags missing ledger/Paystack rows and amount/currency mismatches.
- `scripts/reconcile-paystack.ts` (`npm run finance:reconcile`): queries live non-demo `paystack_transactions`, paginates Paystack `GET /transaction`, compares settlements, and reports `billing_adjustments` counts by kind/status.
- `scripts/finance-export.ts` (`npm run finance:export -- --from=YYYY-MM-DD --to=YYYY-MM-DD` or `--summary`): exports invoices, live payments, and refund/dispute adjustments with billing `tax_id` / `billing_country` columns for finance/tax processing. Tax rates/filings remain finance/legal configuration.
- Webhook handling:
  - Supports Paystack current timestamped `Paystack-Signature` (HMAC-SHA512 over `${t}.${rawBody}` with the `whsec_` webhook signing secret, 300s replay window) and legacy `X-Paystack-Signature` (HMAC-SHA512 over the raw body with the `sk_` secret key), selected by header scheme in `verifyPaystackWebhookRequest()`; `Paystack-Signature` is authoritative when present.
  - `refund.pending|processed|failed` → `billing_adjustments` ledger; processed refund marks transaction `refunded` and invoice `void`.
  - `charge.dispute.create|remind|resolve` → dispute adjustment/audit/security event; adverse resolution marks transaction `refunded` and invoice `void`.
- Idempotency via deterministic webhook event deduplication and adjustment lookup by `paystack_event_id`.
- Unit tests: reconciliation mismatches + timestamped signature freshness/replay/tamper + scheme-correct `verifyPaystackWebhookRequest` (`74/74` tests pass as of 2026-12-22).

## Production read-only evidence

- **Reconciliation `2026-12-22T00:32:11Z`** (window 2026-11-22 → 2026-12-22):
  - `localRows: 0`, `remoteRows: 10`, `localSettled: 0`, `remoteSettled: 0`, `matched: 0`, `adjustments: []`, `mismatches: []`, `reconciled: true`.
  - Paystack live transactions: 10, all `abandoned`; no settled revenue.
- **Finance export summary `2026-12-22T00:32:24Z`**: rows 0 (demo data excluded), byType `{}`, adjustmentsByKind `{}`; tax identity/country columns present in export definition.

## Still open

- **Live paid checkout/subscription verification** requires a real approved customer payment method (not fabricated). Until then no `charge.success`/renewal/refund/dispute webhook can be exercised live.
- Provider payout/settlement statement import and tax filing/rate configuration remain finance/accounting decisions.
