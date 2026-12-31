# Persisted provider reconciliation reports and admin finance view — 2026-12-31

**Scope:** retain settlement/fee reconciliation runs for finance review and expose the latest runs in the commercial administration console.

## Implemented

1. **Global finance report table.** `provider_reconciliation_runs` stores provider, reconciliation window, reconciled timestamp, overall reconciled result, local/remote settled counts, matched count, fee-comparable/fee-unknown counts, full JSON summary (mismatch details, transfers, adjustments), creator label and creation time. Migration `20270116_provider_reconciliation_runs.sql` creates the table and lookup index.
2. **Platform-only data access.** These reports span organisations and have no tenant owner. RLS is enabled with a single policy allowing `app.platform_scope=on` (used by the CLI's narrow `app_bypass` operational path and the admin console's explicit `platformQuery`) or the `platform_admin` database role. Tenant requests have neither and cannot read the reports.
3. **CLI persists by default.** `reconcile-paystack.ts` writes each completed comparison after receiving provider data, including runs with mismatches, then prints the JSON plus `persisted: true` and `runId`. `--no-persist` retains the old read-only behavior and marks `persistSkipped`. Persistence failure is not hidden: the output records `persisted: false` and `persistError`, and the process exits non-zero.
4. **Admin finance view.** Commercial administration loads the latest 20 reconciliation runs with the overview and exposes a dedicated **Reconciliation** tab. Each run shows provider/window/timestamp, reconciled status, local/remote/matched counts, fee evidence coverage, transfer totals, and every recorded mismatch with references, amount/currency differences, or fee differences.
5. **Fee evidence coverage is visible.** Runs display `feeComparable` versus `feeUnknown`, so finance can distinguish a clean fee comparison from absent fee evidence rather than reading “reconciled” as proof of complete fee economics.
6. **Existing reconciliation semantics remain.** Amount/currency checks, refunded-row handling, fee mismatch, missing fee evidence, provider transfer totals and adjustment summaries are unchanged; persistence is an additional record of the computed result.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (455 files scanned) |
| Persisted-run DB test | PASS: a run with a fee-evidence mismatch and transfer totals round-trips with IDs, counts, window timestamps and nested summary intact |
| RLS metadata for `provider_reconciliation_runs` | row security enabled; one `platform_finance_reconciliation_access` policy, platform-scope only |
| CLI load/argument check | PASS — script imports and accepts `--no-persist` / `--persist`; unknown arguments still fail with usage |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **251 tests, 251 pass, 0 fail, 0 skipped** (380.4s) |

Migration count is now 36; public tables 136. No live Paystack API call or provider statement import was performed, so no real CLI run was persisted through provider data. Persistence SQL and schema round-trip are covered; the complete provider fetch → insert path and the new admin tab were not exercised against live provider credentials or in a browser this pass. A local `secret-scan-test-*` warning appeared during the gate but the scan itself passed.

## Remaining

- Live provider validation remains required before relying on persisted runs operationally: Paystack credentials, actual `fees` and settlement API fields, pagination/rate limits, and running with the production runtime DB role that has narrow `app_bypass` membership.
- Reports have no retention/purge policy, scheduling, alerting on mismatches, or export from the admin view.
- Provider settlement/payout reference and net-settled-amount matching remain less complete than amount/fee comparison.
- Revenue recognition policy/knowledge, live subscription lifecycle certification and external launch evidence remain open.
