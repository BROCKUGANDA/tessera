# Tessera — Reliability Gap Analysis

## Existing reliability controls

- `/api/health` lazy database probe returning 200/503; `/api/public/status` component status without private data.
- Graceful SIGTERM/SIGINT shutdown with 10s force timer and pool close.
- Central JSON error handler; `X-Correlation-Id`; structured error logging without stack/PII to clients.
- Bounded agent task retry/dead-letter consumer with leases, max attempts and optional email; lifecycle worker for privacy purge/retention/billing maintenance.
- Per-request PostgreSQL client serialization and release/reset on response finish/close.
- Rate limiting with per-IP/route token buckets and idle pruning; retry-after headers.
- Prometheus-text protected metrics endpoint: uptime, HTTP counters, DB pool gauges, agent task statuses, security events last hour.

## Initial SLO proposals (internal only until measured)

| Service | SLI | Measurement | Proposed internal SLO | Window |
|---|---|---|---|---|
| API availability | successful non-5xx / all requests | Reverse proxy/access logs + metrics | 99.5% monthly (pilot), 99.9% target after measurement | 30 days |
| Auth/session | login success excluding invalid credentials | API metrics/logs | 99.5% monthly | 30 days |
| Consent approval | p95 transactional approval latency | request latency instrumentation | < 800ms p95 | 7 days |
| Discovery run | p95 completion / success | agent task/discovery logs | < 5s p95, 99% success | 7 days |
| Notification email | accepted by provider / attempted | Resend delivery log | 99% accepted (best effort)</br> | 7 days |
| Billing webhook | processed within 60s / received | webhook_events timestamps | 99.5% | 30 days |
| Data export | success within 60s | API logs | 99% | 30 days |

**Do not publish these as customer SLAs yet.** They require 30-day measured baseline and alert routing.

## Resilience and recovery gaps

| ID | Severity | Gap | Required action |
|---|---|---|---|
| RG-01 | P1 | No evidenced backup configuration/PITR/restore drill | Enable encrypted managed backups/PITR, perform restore into isolated environment, record RPO/RTO and row-count evidence |
| RG-02 | P1 | No external alerting/paging/APM verified | Configure uptime alerts, 5xx rate/latency alerts, security-event alerts and on-call rota; test one synthetic alert |
| RG-03 | P1 | No incident severity/on-call ownership record signed | Publish incident response policy and test tabletop for tenant-isolation/data-leak scenario |
| RG-04 | P2 | Rate limits/challenges process-local; single Render instance | Shared store and multi-instance health/queue strategy before horizontal scaling |
| RG-05 | P2 | Email sends detached; no outbox/retry | Persist outbox with retry/dead-letter metrics |
| RG-06 | P2 | Lifecycle worker in-process when enabled; no dead-man monitoring of cron | External cron/monitor alarm if job fails or last-success exceeds threshold |
| RG-07 | P2 | No load/performance test data | Run k6/artillery synthetic load for auth, discovery, approvals, webhooks; record throughput/latency/cost |
| RG-08 | P2 | No documented rollback test for Render deploy + DB migrations | Define release/rollback procedure with tested previous-version deploy and forward-only migration policy |
| RG-09 | P3 | Single region (frankfurt) | Multi-region only when customer demand justifies cost; document current residency |

## Backup/DR target (proposal, to confirm)

- RPO: ≤ 24h (pending provider PITR confirmation; if PITR available target ≤ 5m).
- RTO: ≤ 4h for single-region pilot; document manual restore runbook.
- Backups encrypted at rest/provider key managed; restore access restricted to platform admins with audit.
