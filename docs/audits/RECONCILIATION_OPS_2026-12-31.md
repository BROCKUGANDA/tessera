# Reconciliation operationalisation — 2026-12-31

**Scope:** turn persisted provider reconciliation runs into an operated control: retention purge, an env-gated daily scheduled run, mismatch alerting, and CSV export of mismatches. No live provider calls are enabled by default.

## Implemented

1. **Shared reconciliation core.** `paystackReconciliation.ts` now owns the Paystack settlement/transfer fetches, local settlement + provider-fee loading (cross-tenant via the system connection), comparison via the existing domain reconciler, run persistence, and mismatch alerting. `scripts/reconcile-paystack.ts` is a thin wrapper with unchanged arguments, output shape, and exit-code behavior (exit 1 on mismatches or persist failure). One operational consequence: the CLI now uses the system connection, so operator machines need `SQL_ADMIN_USER`/`SQL_ADMIN_PASSWORD` (fail-closed error otherwise) — the same requirement as other system jobs.
2. **Retention purge.** `purgeOldReconciliationRuns(now, retentionDays)` deletes runs older than `RECONCILIATION_RUN_RETENTION_DAYS` (default 365, clamped to [30, 3650]) but always keeps the most recent run per provider, so the newest evidence can never age out. Wired into the lifecycle worker (`reconciliationRunsPurged` result field).
3. **Scheduled runs (off by default).** `runScheduledReconciliation` runs only when `RECONCILIATION_SCHEDULED_ENABLED=true` and a Paystack secret is configured; at most one persisted run per UTC day over a trailing 30-day window (the CLI default). Outcomes are reported on the lifecycle result (`reconciliationScheduledRun`); failures are returned, not thrown into the scheduler tick.
4. **Mismatch alerting.** Every persisted run that finishes with mismatches — from the CLI or the scheduler — records exactly one deduped high-severity `provider_reconciliation_mismatch` security event naming the run, provider, window, and mismatch count. Alerting failures are logged and never fail the run.
5. **CSV export.** `buildReconciliationMismatchCsv` (domain, spreadsheet-safe via the shared serializer) renders a run's mismatches; the admin Reconciliation tab gained an *Export mismatches CSV* button per run that downloads it client-side from the already-loaded run data.
6. **Configuration.** `.env.example` documents `RECONCILIATION_SCHEDULED_ENABLED=false` and `RECONCILIATION_RUN_RETENTION_DAYS=365`.

## Verification

- Unit tests: retention env parsing/clamping, once-per-UTC-day schedule gate, disabled-by-default scheduling, and CSV escaping including formula-prefix neutralization.
- DB tests: purge removes aged runs while keeping the recent run and a provider's sole (ancient) run; alerting records one event and dedupes the second call; the existing persisted-run test still passes against the refactored core path.
- CLI smoke tests: unknown arguments and missing system credentials exit 1 with the expected messages and no provider call.
- Lint, build, and secret scan pass; the full serialized suite passes (see commit message for the count at the time of recording).

## Limits

- Scheduling remains off until an operator sets `RECONCILIATION_SCHEDULED_ENABLED=true` with real Paystack credentials; live provider behaviour (including transfer-list availability and fee fields) still needs test-mode certification under WP2.
- Alerting is in-band only (security event visible to operators); no email/pager integration was added.
- Purge is by `reconciledAt` age with latest-per-provider protection; there is no per-provider retention differentiation or legal-hold flag.
