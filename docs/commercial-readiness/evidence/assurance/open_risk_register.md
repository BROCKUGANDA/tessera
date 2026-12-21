# Open Risk Register (Assurance View)

Canonical detail: `../../CRITICAL_RISK_REGISTER.md`. Vulnerability register: `../security/vulnerability_register.md`. Summary of open P0/P1:

| ID | Severity | Risk | Status |
|---|---|---|---|
| CR-001 | P0 | Production runtime DB role may be superuser / RLS bypassed | Open operational verification |
| CR-002 | P0 | Privacy deletion purge/cancel/write lock (code fixed) | Mitigated in code; local purge test passed; monitor production worker |
| CR-003 | P0 | Billing race/renewals/currency (code fixed) | Mitigated in code; local signed webhook integration passed; live money verification pending |
| CR-006 | P0 | Independent pen test absent | Open |
| CR-007 | P1 | Restore/backup drill absent | Open |
| CR-008 | P1 | Alerting/SLO measurement absent | Open |
| CR-009 | P1 | Legal review not completed | Open |
| CR-010 | P1 | Non-member import attestation partial | Open |
| CR-011 | P1 | AI provider terms/evaluation formalization | Open |
| CR-004 | P1 | Support comment threads/attachments | Partially mitigated (SLA/taxonomy done) |
| CR-005 | P1 | WorkOS deprovision webhook reconciliation | Open |
| CR-012–16 | P2/P3 | Multi-instance stores, child RLS, finance recon, email outbox, commercial dashboard | Open scheduled |

No risk closed solely because code was generated; closure requires the verification listed in the register.
