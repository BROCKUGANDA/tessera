# Independent Review Requirements

| Review | Required before | Scope/evidence |
|---|---|---|
| Independent penetration test | Paid release/enterprise GA | Web/API, tenant isolation, consent protocol inference, webhooks, agent/A2A, rate limits; redacted report + remediation + retest |
| DAST/continuous security testing | Paid release | Scheduled dynamic scan against staging |
| Backup restore drill | Paid release/pilot | Isolated restore with row counts, RTO/RPO; evidence in backup_and_recovery |
| SOC 2 readiness (Security/Availability/Confidentiality/Privacy) | Enterprise GA | Control design, evidence collection period, independent auditor Type II if claiming SOC 2 |
| ISO/IEC 27001 readiness | Future enterprise | ISMS scope, risk treatment, internal audit, management review, certification audit |
| OWASP ASVS verification | Paired with pen test | ASVS 5.0 checklist with evidence per requirement; no claim until verified |
| NIST AI RMF assessment | Enterprise AI governance | GOVERN/MAP/MEASURE/MANAGE evidence, model/provider review, adversarial evaluation |
| Legal/privacy review | Before contracts/data processing | Qualified counsel per jurisdiction (Uganda PDPA, GDPR/UK, US state as applicable) |
| Access review | Ongoing quarterly | Platform admin, API keys, SCIM tokens, DB roles, support access approvals |
| Finance reconciliation check | Paid release | Paystack settlement/invoice/payout reconciliation, refunds/disputes, tax setup |
