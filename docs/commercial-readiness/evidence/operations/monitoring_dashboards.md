# Monitoring Dashboards (Targets)

## Platform operations
- Endpoint: `GET /api/health` (200/503) and `GET /api/public/status` (component view).
- Metrics endpoint: `GET /api/v1/platform/metrics` (platform_admin only, Prometheus text): process uptime, HTTP route counters, DB pool total/active/idle/waiting, agent task statuses, security events last hour.
- Dashboards to build in external observability (not yet verified): availability/error rate/latency by route, DB pool/latency, agent queue/dead letters, webhook processed/failed/duplicate, lifecycle job last success, billing past_due count, support SLA breaches.
## Security dashboard
- Security events by severity/type, auth failure spikes, cross-tenant denied, billing mismatch, MFA/passkey failures, permission denials, audit chain verification failures, secret rotation/age.
## Commercial dashboard
- Active/paid organizations, plan mix, MRR/ARR (from subscriptions), trials, cancel-at-period-end, past_due, failed payments, invoices, churn (not yet built as dedicated dashboard).
## Product quality dashboard
- Active standing intents, discovery runs, qualified matches, mutual approvals/reveal completion, feedback ratings, agent success/dead-letter, support case volume/SLA compliance. Optimize for welcome/relevant introductions, not introduction volume.
