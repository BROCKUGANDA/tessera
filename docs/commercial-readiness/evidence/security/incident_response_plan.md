# Incident Response Plan

## Severity
- **SEV1:** confirmed data leakage, tenant isolation failure, credential compromise, prolonged full outage.
- **SEV2:** partial outage, agent unauthorized action, billing/webhook integrity incident, security anomaly.
- **SEV3:** degraded feature, support/billing delay, non-sensitive control failure.

## Lifecycle
1. **Detect:** `/api/health`, external uptime, metrics 5xx/latency/security event counters, webhook failures, customer report.
2. **Triage & contain:** assign incident commander; if tenant/credential compromise, revoke API keys/SCIM tokens, disable account (`status=deactivated`/`pending_deletion` lock), block abusive tenant (`organizations.status='suspended'`), rotate secrets; avoid destructive DB changes.
3. **Investigate:** preserve logs/audit/security events, correlation IDs, deploy history, provider webhook logs; do not copy customer data into chat/tickets.
4. **Communicate:** status page/email to affected tenants only; do not disclose other tenants; legal/privacy notification if personal data breach.
5. **Recover:** rollback Render deploy or restore data using tested backup; verify health and critical journeys.
6. **Post-incident:** blameless review within 5 business days, root cause, remediation owner/date, update risk register/evidence.
7. **Privacy breach:** assess risk to data subjects, notify regulator/data subjects as required by applicable law (Uganda PDPA etc. per legal counsel).
