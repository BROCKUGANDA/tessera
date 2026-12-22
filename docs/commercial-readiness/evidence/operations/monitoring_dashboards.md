# Monitoring Dashboards

**Updated:** 2026-12-22.

## Active production monitoring
- `GET /api/health` — lazy PostgreSQL `SELECT 1`; returns 200/503; configured as Render health check path and service liveness probe.
- `GET /api/public/status` — public component view (Core API, PostgreSQL Render Frankfurt, Gemini, Paystack, A2A/SCIM); verified live 200 operational.
- Render owner notifications — `emailEnabled=true`, `notificationsToSend=failure` (verified via API); deploy/instance failures email owner.
- In-process DB health monitor (`ENABLE_HEALTH_ALERTS=true`) — 60s probe, 3-failure threshold, 30-minute cooldown, email alert + recovery to `SUPPORT_OPS_EMAIL`; unit tests in `commercialOps.test.ts`. Persisted SLO samples enabled (`ENABLE_SLO_SAMPLES=true`) writing `service_health_samples`; `npm run slo:report` reports UTC availability/latency and baseline completeness (first samples 2026-12-22T00:34Z).
- `npm run smoke:prod` — synthetic 7-check verification (health, status, OpenAPI, unsigned webhook 401, platform/SCIM auth 401, root security headers); latest run 7/7 passed.
- Lifecycle worker flags enabled; manual production run clean; Render logs checked after deploy for role/key errors (none).

## Protected metrics endpoint
`GET /api/v1/platform/metrics` (platform_admin only, Prometheus text): process uptime, in-process HTTP route counters, DB pool total/active/idle/waiting, agent task status counts, security events last hour.

## Not yet built / external
- External APM/Sentry/tracing and hosted status history (Sentry DSN currently empty).
- External pager/SMS/24×7 on-call; email alerting only for pilot.
- Long-term persisted dashboards for error rate/latency, webhook processed/failed/duplicate, lifecycle last success, billing past_due, support SLA breaches, MRR/ARR/churn.
- 30-day SLO baseline started at deployment `2026-12-22T00:14:02Z`; completes `2027-01-21`.
