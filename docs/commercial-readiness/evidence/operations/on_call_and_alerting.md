# On-Call and Alerting Operations

**Updated:** 2026-12-22 (controlled pilot). Owner: Founder / Platform Admin (`PLATFORM_ADMIN_EMAIL=otemaach@gmail.com`); support/compliance/alerts routed to `SUPPORT_OPS_EMAIL=otemaach@gmail.com`.

## Active controls

- **Render health check:** service `srv-dciuum8u01pc73alddsg` (Tessera) has `healthCheckPath=/api/health`; lazy PostgreSQL `SELECT 1` probe returns 503 on failure.
- **Render notifications:** owner settings verified `emailEnabled=true`, `notificationsToSend=failure`; service override inherits owner defaults. Deployment/instance failures email owner.
- **In-process health monitor:** `src/server/services/healthMonitor.ts`, enabled with `ENABLE_HEALTH_ALERTS=true`. Polls every 60s, alerts after 3 consecutive failures, 30-minute cooldown, recovery email; unit-tested state machine.
- **Persisted SLO sampling:** `ENABLE_SLO_SAMPLES=true` inserts `(healthy, latency_ms)` into `service_health_samples` each probe. First samples stored `2026-12-22T00:34:11Z` and `00:35:01Z` (UTC): 2/2 healthy, avg/max latency 2ms. Baseline window ends **2027-01-21**; `npm run slo:report` emits UTC availability/latency and `baselineComplete`.
- **Public status:** `GET /api/public/status` reports components (PostgreSQL Render Frankfurt, Gemini `store=false`, Paystack live, A2A/SCIM) and DB probe latency.
- **Synthetic smoke:** `npm run smoke:prod` 7/7 passed `2026-12-22T00:34:37Z` on deploy `48be861`.
- **Lifecycle worker:** `ENABLE_LIFECYCLE_JOBS=true`, `LIFECYCLE_SCHEDULER_CONFIRMED=true`; production manual run returned `errors:[]`; samples retained 90 days by lifecycle.

## Escalation

| Severity | Trigger | First action | Owner |
|---|---|---|---|
| SEV1 | Data exposure, tenant-isolation failure, credential compromise, full outage | Page/email owner immediately; incident playbooks; contain/rotate/revoke | Founder / Security (`otemaach@gmail.com`) |
| SEV2 | Partial outage, DB probe failures, billing webhook failure, auth provider outage | Acknowledge within 1h; inspect Render logs/metrics; notify pilot customers | Platform admin |
| SEV3 | Support SLA risk, single endpoint degradation, integration issue | Triage next business day; record incident note if repeated | Support owner |

Support SLA targets: urgent 4h, high 12h, normal 48h, low 120h (`src/domain/supportSla.ts`).

## Known limitations

- Email alerts only: no independent pager/SMS or contracted 24×7 rota yet.
- 30-day SLO baseline just started (`2026-12-22` → `2027-01-21`); do not publish customer availability SLA before completion.
- Multi-instance shared rate-limit/challenge store remains P2; Render service currently single instance.
