# SLOs, Monitoring, Runbooks and Restore Test

**Updated:** 2026-12-22.

## SLO proposals (internal only — measurement started, not yet a customer SLA)
API availability 99.5% monthly pilot (non-5xx / total); auth success 99.5%; consent approval p95 <800ms/99% success; discovery p95 <5s/99%; billing webhook processed <60s/99.5%; email provider accepted 99%; export 99%; lifecycle scheduled success 100% (alarm if missed >2 intervals).

**Baseline window:** started with deploy `dep-dcks19m7bikc73af6hqg` at `2026-12-22T00:14:02Z`; completes **2027-01-21**. Do not publish customer SLA before then.

## Active monitoring
- `/api/health` (200/503) with Render health check path configured.
- `/api/public/status` live component status.
- Protected `/api/v1/platform/metrics` (uptime, HTTP counters, DB pool gauges, agent task status, security events last hour).
- In-process DB health monitor (`ENABLE_HEALTH_ALERTS=true`): 60s interval, 3 consecutive failures, 30-minute cooldown, ops email alert/recovery to `SUPPORT_OPS_EMAIL`.
- Persisted SLO sampling (`ENABLE_SLO_SAMPLES=true`): writes `service_health_samples`; `npm run slo:report` reports UTC availability/latency; first samples 2026-12-22T00:34:11Z/00:35:01Z (2/2 healthy, 2ms). Baseline remains incomplete until 2027-01-21.
- Render owner failure notifications verified (`emailEnabled=true`, `failure`).
- `npm run smoke:prod` synthetic check script (7/7 pass on 2026-12-22).
- External APM/tracing, hosted status history, pager/SMS and 24×7 on-call rota remain open (CR-008).

## Runbooks
Deploy via GitHub `main` → Render auto-deploy; verify `/api/health`, `/api/public/status`, log cleanliness and smoke script; rollback to previous Render deploy if needed. RLS: production verified with `scripts/verify-rls.mjs`; re-apply via `APP_DB_USER=tessera_app npm run db:apply-rls` with DB owner credentials. Lifecycle: in-process worker enabled; also `npm run lifecycle:run` for manual runs; failures appear in `errors` array/logs. Billing incident: inspect billing overview + webhook events + Paystack dashboard; never fabricate settlement; verify own org; cancellation at `renewsAt`. Privacy request: export, request/cancel, monitor purge security events. Agent dead letter: inspect retries/tasks/audit, pause/revoke, notify owner.

## Restore test
**Logical restore drill executed 2026-12-22** (details: `restore_test_results.md`): 80/80 tables, exact per-table row-count SHA-256 match, 425s restore, isolated DB dropped, temporary dump destroyed. Provider backup/PITR retention and offsite/cross-instance restore remain open (CR-007).
