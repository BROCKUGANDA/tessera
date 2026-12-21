# Incident Playbooks

| Scenario | Immediate actions | Escalation | Customer communication |
|---|---|---|---|
| Suspected data leakage/tenant isolation | Freeze writes via tenant lock/feature flag; preserve logs/audit; rotate credentials/API keys; verify scope with queries; do not delete evidence | SEV1 commander + security/privacy/legal | Direct email to affected tenants; status page generic; legal breach assessment |
| Compromised admin/credentials | Revoke sessions/keys/SCIM tokens, reset secrets, force re-auth; audit actor actions; verify no data export | Security + founder | Affected tenant notification, forced session expiry |
| Agent unauthorized action | Pause/disable agent; revoke authorization; inspect task/tool logs and approvals; notify affected users | SEV2 Backend/Product | In-app notification + email if external action |
| Database outage | Check Render/DB health; stop background workers if needed; fail health 503; wait provider recovery; prepare restore | SEV1 SRE | Status page and email update cadence every 30-60m |
| Queue/worker failure | Inspect retry consumer/lifecycle logs; check DB lease/nonce tables; restart; inspect dead letters | SEV2 Backend | Only if customer-facing email/webhooks delayed |
| Model provider outage | AI endpoints return 502/503/manual fallback; verify no partial side effects; monitor retry | SEV3 Product | In-app banner if prolonged |
| Billing outage | Check Paystack status; payment webhook 5xx log; preserve entitlements; do not fabricate invoices | SEV2 Finance | Billing banner/email to past_due affected |
| Integration provider outage | Mark integration degraded; pause sync; queue/retry policy; preserve local data | SEV3 Integrations | Customer admin notice |
| Malicious user/abuse | Rate-limit/block account; tenant lock; preserve audit; report/consider law enforcement | SEV2 Security | Only to affected parties |
| Status page | Publish incidents (no other tenant details), timestamps, impacted components, next update, resolution; postmortem within 5 business days | Comms/SRE | Public status + email |
