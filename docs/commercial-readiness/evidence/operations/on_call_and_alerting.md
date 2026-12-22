# On-Call and Alerting Operations

**Effective:** 2026-12-22 (controlled pilot). Owner: Founder / Platform Admin (`PLATFORM_ADMIN_EMAIL=otemaach@gmail.com`); support/compliance/alerts routed to `SUPPORT_OPS_EMAIL=otemaach@gmail.com`.

## Active controls

- **Render health check:** service `srv-dciuum8u01pc73alddsg` (Tessera) has `healthCheckPath=/api/health` configured through the Render CLI; `/api/health` performs a lazy PostgreSQL `SELECT 1` probe (503 on failure).
- **Render notifications:** owner notification settings verified via Render API: `emailEnabled=true`, `notificationsToSend=failure`; service override inherits owner default. Deployment/instance failures email the workspace owner.
- **In-process health alert monitor:** `src/server/services/healthMonitor.ts`, enabled with `ENABLE_HEALTH_ALERTS=true` on the Render service. Polls PostgreSQL every 60 seconds, alerts after 3 consecutive failures, suppresses repeats for 30 minutes, and sends a recovery email when healthy. Unit-tested state machine in `src/domain/healthAlert.ts` / `commercialOps.test.ts`.
- **Public status endpoint:** `GET /api/public/status` reports component health and database probe latency; `GET /api/health` is the probe endpoint.
- **Synthetic verification:** `npm run smoke:prod` (`scripts/smoke-prod.mjs`) checks health, public status, OpenAPI, unsigned webhook rejection (401), unauthenticated platform/SCIM rejection (401), and home security headers. Latest production run: **7/7 checks passed**, `checkedAt=2026-12-22T00:14:30.979Z`.
- **Lifecycle worker:** `ENABLE_LIFECYCLE_JOBS=true` and `LIFECYCLE_SCHEDULER_CONFIRMED=true` set on Render; manual production run with least-privilege app role returned `errors: []` (`2026-12-22T00:14:06Z`). Lifecycle handles scheduled account/org purge, retention deletion, dunning/cancellation transitions, expired proposals and expired consents.

## Escalation

| Severity | Trigger | First action | Escalation owner |
|---|---|---|---|
| SEV1 | Data exposure, tenant-isolation failure, credential compromise, full outage | Page/email platform admin immediately; follow `docs/commercial-readiness/evidence/operations/incident_playbooks.md`; contain/rotate/revoke | Founder / Security (`otemaach@gmail.com`) |
| SEV2 | Partial outage, DB probe failures, billing webhook failures, auth provider outage | Acknowledge within 1 hour; inspect Render logs/metrics; notify affected pilot customers | Platform admin |
| SEV3 | Support SLA risk, single endpoint degradation, non-urgent integration issue | Triage next business day; open incident note if repeated | Support owner |

Support case SLA targets are implemented in `src/domain/supportSla.ts` (urgent 4h, high 12h, normal 48h, low 120h) and surfaced in `GET /api/v1/org/support`.

## Known limitations

- Email-based alerting only; no independent pager/SMS rotation or 24×7 contracted on-call yet.
- 30-day SLO baseline started with the 2026-12-22T00:14:02Z deployment; it completes **2027-01-21**. Do not publish customer-facing availability SLA before measurement completes.
- Multi-instance shared rate-limit/challenge store remains a P2 gap (single Render instance currently).
