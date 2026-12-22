# SLO Definitions (Draft — internal only)

| SLI | Measurement | Target | Window | Exclusions | Alert threshold | Owner |
|---|---|---|---|---|---|---|
| API availability | non-5xx / total `/api` requests | 99.5% pilot | 30d | planned maintenance | 2% 5xx over 15m or 1% over 1h | SRE |
| Auth success | successful sign-in excluding invalid input | 99.5% | 30d | provider outage labeled | >5% failure 10m | Auth/SRE |
| Consent approval | p95 latency + 5xx | <800ms, 99% success | 7d | expired/invalid 409/403 expected | p95 >1.5s 10m | Backend |
| Discovery run | p95 completion + success | <5s, 99% | 7d | user-cancelled | >2% failures 15m | Backend |
| Billing webhook | processed within 60s | 99.5% | 30d | invalid signature rejected | any failed webhook >5m | Finance/SRE |
| Email delivery | provider accepted / attempted | 99% | 7d | invalid recipient | >5% rejected 1h | Ops |
| Data export | success <60s | 99% | 30d | oversized archive | any 5xx | Backend |
| Lifecycle job | daily/hourly run success | 100% scheduled runs | 30d | none | missed run >2 intervals | Platform |

**Baseline started 2026-12-22T00:14:02Z** (live deploy `dep-dcks19m7bikc73af6hqg`). Measurement completes **2027-01-21**; do not publish a customer SLA before 30 days of data and confirmed alert/escalation ownership. Current pilot controls: Render health check `/api/health`, owner failure email notifications, in-process DB health monitor, `smoke:prod` 7/7, on-call owner assigned (email only; no external pager/24×7 rota yet).
