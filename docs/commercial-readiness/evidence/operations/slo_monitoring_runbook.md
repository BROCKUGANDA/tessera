# SLOs, Monitoring, Runbooks and Restore Test

## SLO proposals (internal only — not measured; no customer SLA yet)
API availability 99.5% monthly pilot (non-5xx / total); auth success 99.5%; consent approval p95 <800ms/99% success; discovery p95 <5s/99%; billing webhook processed <60s/99.5%; email provider accepted 99%; export 99%; lifecycle scheduled success 100% (alarm if missed >2 intervals). Alerts: 2% 5xx 15m/1% 1h, auth >5% 10m, webhook failure >5m, DB pool waiting/latency, dead letters, lifecycle missed. Measurement/alert routing not yet verified.

## Monitoring
`/api/health` (200/503), `/api/public/status`, protected `/api/v1/platform/metrics` (uptime, HTTP route counters, DB pool gauges, agent task status, security events last hour). External APM/tracing/status page history missing.

## Runbooks
Deploy via GitHub main/Render; verify health/status/auth; rollback to previous Render deploy; forward-only DB migration. Lifecycle run `npm run lifecycle:run` or confirm both flags before in-process worker; alert on errors/missed run. RLS: `APP_DB_USER=tessera_app npm run db:apply-rls` with admin creds; verify role/negative isolation. Billing incident: inspect billing overview + webhook events + Paystack dashboard; never fabricate settlement; use verify for own org; cancellation handled at `renewsAt`. Privacy request: export, request/cancel, monitor purge security events. Agent dead letter: inspect retries/tasks/audit, pause/revoke, notify owner.

## Restore test
**NOT RUN (CR-007).** Required isolated restore with table/row count verification, measured RTO/RPO, cleanup and evidence.
