# Manual-invoice revenue recognition — 2026-12-31

**Scope:** close the last deferred-revenue gap for manually issued invoices (acceptance-matrix row F13): their subtotal was deferred at issue but never released to revenue, and credit notes could not clear the deferred balance.

## Implemented

1. **Explicit service period on invoices.** Migration `20270122_manual_invoice_service_periods.sql` adds `invoices.service_period_start/end`; `createInvoice` now persists the period it already receives instead of only encoding it in `period_label`.
2. **Schedule at issue.** `issueInvoice` creates a straight-line recognition schedule in the same transaction as the deferred-revenue journal (subtotal, one schedule per invoice, demo invoices excluded exactly like subscription demos). `revenue_recognition_schedules.subscription_id` is now nullable — a manual schedule has no subscription — while subscription-checkout schedules are unchanged.
3. **Period resolution with fallbacks.** `resolveManualInvoiceServicePeriod` prefers the explicit columns, then parses the legacy `YYYY-MM-DD to YYYY-MM-DD` label, then derives one calendar month (`monthly`) or twelve (`annual`, the column default) from the issue date. The lifecycle release worker and credit-note settlement needed no changes: both already operate purely on schedule fields, so manual schedules release straight-line and clear unearned-first on credit notes exactly like subscription schedules.

## Verification

- New DB test in `recognitionSettlement.db.test.ts`: explicit period persists on the invoice; issuing creates a schedule with `subscription_id IS NULL` over the explicit span; payment + lifecycle release posts `subscription_revenue` for the elapsed share; a partial credit note clears unearned deferred first (earned untouched); a legacy annual draft without period columns falls back to a ~12-month schedule.
- Adjacent suites pass (`financialCorrections`, `subscriptionMovements`, `subscriptionFees`, `businessModules`, migration-baseline); their cleanups were taught to delete schedules before invoices (FK restrict). Lint/build/secret scan pass; full serialized suite results are recorded in the commit history.

## Limits

- Manual-invoice service periods are operator-supplied at draft creation; the billing-cycle fallback is an inference for legacy drafts, documented in code. Invoices issued before this change have no schedule and are not backfilled — their deferred balances remain where they were until finance adjusts them.
- Extra-seat/marketplace/professional-services revenue still recognizes immediately at settlement (unchanged), and auditor sign-off remains an external requirement (matrix F15).
