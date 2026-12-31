# Straight-line subscription revenue recognition — 2026-12-31

**Scope:** first in-repo accounting implementation for subscription service revenue. It defers paid subscription revenue and releases the earned portion straight-line over the paid service period.

## Implemented

1. **Recognition schedule per paid subscription invoice.** `revenue_recognition_schedules` stores organisation, invoice, subscription, currency, total deferred, recognized amount, service start/end, and active/completed/cancelled status. One schedule per invoice is enforced by a unique index; migration `20270117_revenue_recognition.sql` creates the table and indexes.
2. **Payment now credits deferred revenue.** Successful subscription activation still debits cash and records tax/discount entries as before, but credits `deferred_revenue` rather than `subscription_revenue` for the service amount. The schedule is created in the same transaction as the invoice and subscription change. Demo/sandbox checkouts create no schedule and no revenue journal.
3. **Straight-line release over elapsed service time.** `processDueRevenueRecognition(now)` calculates each active schedule's cumulative earned target from elapsed milliseconds / total service period. Only the positive delta from previously recognized amount is posted: debit `deferred_revenue`, credit `subscription_revenue`. At period end the full deferral is recognized and the schedule becomes completed.
4. **Idempotent and concurrency-safe.** Each schedule is locked with `SELECT ... FOR UPDATE`, and the ledger event uses a cumulative idempotency key `revenue-recognition:<scheduleId>:<target>`. Re-running at the same time posts nothing new; concurrent workers cannot post the same cumulative target twice.
5. **Lifecycle worker integration.** `runLifecycleJobs` calls recognition with the same clock used for other commercial jobs and reports `revenueRecognizedMinor`. Only schedules whose service start is at or before the run time are considered, capped at 1,000 per run.
6. **Full recovery stops future recognition.** Refund/dispute-driven full-recovery revocation marks active schedules for that organisation as cancelled so no more revenue is released after service is revoked.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (458 files scanned) |
| Subscription recognition/fee DB test | PASS: activation posts cash → deferred revenue + fee journal and creates a schedule; midpoint recognition is near half with exact replay safety; end-of-period recognition reaches 10,000 cents and completes the schedule; recognition journal is deferred debit / subscription revenue credit; fee journal remains intact |
| RLS metadata for `revenue_recognition_schedules` | row security enabled; one `tenant_isolation` ALL policy |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **251 tests, 251 pass, 0 fail, 0 skipped** (327.2s) |

Migration count is now 37; public tables 137. No live provider calls were made. The test pads the end timestamp by one day to avoid local timestamp-without-timezone skew between raw-pool reads and Drizzle schedule reads.

## Important accounting limits

This is a working straight-line subscription deferral engine, not a complete accounting standard implementation or a statement of compliance with IFRS 15 / ASC 606.

- **Superseded by the recognition-settlement slice:** credit notes now allocate tax, unearned deferred revenue, and earned revenue against schedules and clear those balances in the credit-note transaction; see [RECOGNITION_SETTLEMENT_2026-12-31.md](./RECOGNITION_SETTLEMENT_2026-12-31.md). Remaining limits there include goodwill-refund allocation policy (since decided: persisted `standard`/`goodwill` policies, standard default unearned-first — see RECOGNITION_SETTLEMENT audit), manual-invoice deferred balances without schedules (since closed — see MANUAL_INVOICE_RECOGNITION audit), and credit-pack consumption recognition (since closed — see CREDIT_RECOGNITION audit).
- **Superseded for purchased credits:** credit-pack and automatic top-up lots now carry credit recognition schedules and recognize on consumption/expiry, with reversal on usage refunds; see [CREDIT_RECOGNITION_2026-12-31.md](./CREDIT_RECOGNITION_2026-12-31.md). Legacy lots without schedules remain unrecognized.
- Extra-seat purchases, marketplace sales and professional services currently recognize immediately; no separate service-period schedule is created for them.
- Discount treatment keeps the existing gross-discount posting model; recognition releases the gross service deferral while the discount contra account is recorded at payment. Tax is excluded from the recognition schedule.
- **Superseded for manual invoices:** `issueInvoice` now creates a recognition schedule from the invoice's explicit service period (with label/cycle fallbacks for legacy drafts), so manual deferred balances release straight-line and clear on credit notes; see [MANUAL_INVOICE_RECOGNITION_2026-12-31.md](./MANUAL_INVOICE_RECOGNITION_2026-12-31.md). Pre-existing manual invoices without schedules were not backfilled.
- A deferred-revenue roll-forward now exists in analytics/admin; there is still no auditor-approved policy configuration or jurisdiction-specific tax policy.
