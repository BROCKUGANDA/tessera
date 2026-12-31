# Refund/credit-note recognition settlement and deferred roll-forward — 2026-12-31

**Scope:** settle issued credit notes against subscription recognition schedules, clear the relevant tax/deferred/earned balances, and expose a month-to-date deferred-revenue roll-forward in commercial analytics.

## Implemented

1. **Credit-note allocation is persisted.** `credit_notes` now records `tax_reversed_minor`, `deferred_reversed_minor`, and `revenue_reversed_minor`. Their sum equals the credit-note amount; migration `20270118_credit_note_recognition_allocation.sql` backfills legacy notes as revenue reversals and enforces non-negative, sum-to-amount allocation. The migration temporarily disables the credit-note immutability trigger only for that backfill inside its transaction and re-enables it.
2. **Tax clears cumulatively and proportionally.** For a gross refund, tax reversed is the change in `floor(invoiceTax × cumulativeCreditedAfter / invoicePaidBasis)`, capped by both the current amount and remaining invoice tax. Partial notes therefore sum to the full invoice tax at full credit without clearing tax twice.
3. **Service value settles unearned first, then earned.** The tax-excluded refund service component first clears remaining schedule deferred revenue (`totalDeferred − recognized`), then reverses already-recognized revenue. Any service amount beyond the schedule pool falls back to the existing `refunds` contra account. Invoices without a schedule retain the prior refunds posting after the tax split.
4. **Schedule state is adjusted in the credit-note transaction.** The locked schedule row reduces total deferred by deferred + earned reversals and reduces recognized by the earned reversal. Its remaining deferred therefore drops by exactly the unearned amount cleared. A schedule with no remaining deferred becomes `completed`; otherwise its active/cancelled state is preserved.
5. **Balanced journal replaces the one-account refund debit for scheduled invoices.** A scheduled credit note posts debits to `tax_payable`, `deferred_revenue`, and/or `subscription_revenue` (plus `refunds` only for residual service beyond the pool) and credits `cash` for the full refund. Unscheduled notes post tax (when applicable) plus `refunds`, preserving prior behavior for zero-tax fixtures.
6. **Replay safety.** Source-ref replay returns the existing credit note before settlement, so schedule amounts and ledger entries are not applied twice. Finance-confirmed refunds use the same in-transaction credit-note function.
7. **Fully refunded schedules may reach zero.** Migration `20270119_schedule_zero_after_full_refund.sql` relaxes the schedule total check from `> 0` to `>= 0`, while retaining `recognized <= total`.
8. **Deferred-revenue roll-forward.** Commercial analytics now returns `deferredRevenueRollForward` for the current UTC month in USD-normalized minor units:
   - opening deferred ledger balance before the month;
   - additions from `payment`/`invoice` deferred credits;
   - revenue recognized from `revenue_recognition` deferred debits;
   - refund clearing from `credit_note` deferred debits;
   - other deferred adjustments;
   - closing deferred ledger balance;
   - active schedule remaining and ledger-less-active-schedules difference, with active/completed/cancelled schedule counts.
9. **Admin visibility.** Revenue Analytics shows the roll-forward with opening, additions, other adjustments, recognized, refund clearing, closing, active schedule remaining, and the ledger difference. It is labeled as a ledger roll-forward, not a schedule-only balance.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (462 files scanned) |
| Recognition settlement DB tests | 2/2 PASS: 11,500 gross with 1,500 tax and 10,000 schedule settles 300/2,000/0, then 900/3,000/3,000, then 300/0/2,000 (tax/deferred/earned), ending total/recognized 0/0 completed; roll-forward deltas prove opening 10,000, additions 20,000, recognized 5,000, refund clearing 3,000, other −1,000, closing delta 21,000, active schedule remaining delta 6,000 |
| Adjacent finance tests | 9/9 PASS in the combined run, including existing credit-note immutability/replay, partial/full refund policy, finance resolution, subscription fees, and analytics-window behavior |
| Full serialized DB suite | **253 tests, 253 pass, 0 fail, 0 skipped** (400.8s) on a direct host DB endpoint after a WSL loopback relay intermittently intercepted localhost connections and caused unrelated authentication failures. The temporary direct-host HBA entry used for that rerun was removed and PostgreSQL reloaded afterward |

Migration count is now 39; public tables 137. No live provider calls were made.

## Accounting limits

- Allocation order is **unearned deferred first**. A goodwill refund while service continues will therefore reduce future recognition rather than immediately reversing earned revenue; finance may need a policy choice by reason code for material goodwill credits.
- Schedule totals are adjusted in place, so the row no longer preserves the original gross deferral independently of credit-note allocation fields and ledger history. Audit reconstruction should use ledger entries plus credit-note allocations.
- The recognition worker still computes cumulative straight-line targets from the adjusted schedule total. Endpoint recognition is correct, but interim timing after a partial unearned refund can catch up later in the period rather than spreading the remaining balance evenly over the remaining days.
- **Superseded:** manual `issueInvoice` now creates a recognition schedule (explicit service period, nullable subscription link), so manual deferred balances release and clear unearned-first like subscription schedules; see [MANUAL_INVOICE_RECOGNITION_2026-12-31.md](./MANUAL_INVOICE_RECOGNITION_2026-12-31.md). Credit-pack/auto-top-up consumption recognition was likewise added in [CREDIT_RECOGNITION_2026-12-31.md](./CREDIT_RECOGNITION_2026-12-31.md).
- **Update:** purchased credit-pack/auto-top-up lots now have consumption/expiry recognition schedules; see [CREDIT_RECOGNITION_2026-12-31.md](./CREDIT_RECOGNITION_2026-12-31.md). The roll-forward now also breaks down by currency and workspace; see [DEFERRED_ROLLFORWARD_BREAKDOWN_2026-12-31.md](./DEFERRED_ROLLFORWARD_BREAKDOWN_2026-12-31.md).
- **Goodwill policy decided (superseded limit):** credit notes now carry a persisted `allocation_policy` — `standard` (default, unearned-first, schedule reduced) for cash refunds/disputes, and `goodwill` for ex-gratia credits where service continues (service portion to the `refunds` contra, schedule untouched, tax allocated identically). Operators issue them via `POST /platform/commercial/invoices/:id/credit-notes` (platform-admin + MFA step-up + mandatory idempotency key); see the goodwill tests in `recognitionSettlement.db.test.ts` and `commercialAdmin.creditNotes.db.test.ts`.
- Tax allocation assumes provider/manual refund amounts are gross cash amounts including their proportional tax component. Jurisdiction-specific tax treatment and auditor policy sign-off remain external requirements.
