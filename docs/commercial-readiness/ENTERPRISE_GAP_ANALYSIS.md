# Tessera — Enterprise Gap Analysis

## Enterprise capabilities present

- Organization admin workspace with teams, members, invitations, seat usage, policies/retention, audit ledger and verification.
- SSO configuration surface (OIDC/SAML metadata, domain DNS TXT verification), SCIM 2.0 provisioning endpoints with hashed/JWT bearer tokens and seat gates.
- API keys (hashed, read-only GET), signed outbound webhooks with secret encryption when key configured, audit export.
- Compliance workbench, control evidence records, security questionnaire, DPA/security-pack public intake.
- Support cases with priority SLA, encrypted secrets, role-based access, `platform_admin` aggregate operations and Prometheus metrics endpoint.
- Billing with Paystack plans, checkout, recurring subscription lifecycle, invoices, receipts and plan entitlements (seats, standing intents, feature gates, retention caps).

## Enterprise procurement gaps

| ID | Severity | Area | Gap / required evidence |
|---|---|---|---|
| EG-01 | P0 | Assurance | Independent pen test report and remediation evidence absent |
| EG-02 | P0 | Infrastructure | Production least-privilege DB role and RLS proof absent |
| EG-03 | P1 | SSO/SCIM | Live WorkOS SSO/SCIM end-to-end verification with a real enterprise IdP not performed in this pass; SAML metadata/ACS callback completeness must be tested against a provider |
| EG-04 | P1 | Security operations | No 24×7 support/incident escalation rota or enterprise support SLA signed; support hours are best-effort |
| EG-05 | P1 | Contracts | MSA, DPA, SLA, AUP, security overview and subprocessor list are drafts requiring counsel review |
| EG-06 | P1 | Continuity | No tested restore/PITR, no documented cross-region or offsite backup evidence |
| EG-07 | P1 | Access governance | No formal quarterly access review, privileged support access approvals or break-glass log in product |
| EG-08 | P1 | Audit | No independent SOC 2 Type II / ISO 27001 certification or ISMS operation evidence |
| EG-09 | P2 | Data residency | Single Render region (`frankfurt`); customer-selectable residency and subprocessor data map not offered |
| EG-10 | P2 | Integrations | Live enterprise CRM/HRIS connectors are configuration/adaptor seams; customer-specific OAuth/credential validation and sync reconciliation evidence not present |
| EG-11 | P2 | Enterprise admin UI | Organization offboarding/export endpoints exist; enterprise UI depth for SSO/SCIM healthy-state, reconciliation logs and user lifecycle audit is limited |
| EG-12 | P2 | Procurement | Security questionnaire answers, architecture diagram and pen-test status should be maintained as versioned pack; current material is draft |

## Enterprise launch recommendation

Do not quote enterprise GA, 99.9% SLA or certification claims yet. Offer a **controlled paid pilot** with written pilot terms, named support contact, disclosed limitations, security overview, and data-processing annex, subject to closed CR-001/CR-006/CR-007/CR-009 and live SSO/SCIM verification.
