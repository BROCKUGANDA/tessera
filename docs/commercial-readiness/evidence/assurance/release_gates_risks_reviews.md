# Release Gate Status, Open Risk Register, Independent Review Requirements and External Dependencies
## Gates (2026-12-21)
- **A Controlled commercial pilot — CONDITIONAL PASS:** code/local evidence and live health; must verify production least-privilege DB role, restore drill, signed pilot/legal docs, live auth/email smoke, alerting/on-call, disclose limitations.
- **B Paid release — CONDITIONAL PASS / BLOCKED ON EVIDENCE:** plus live low-value Paystack transaction/subscription cycle, final legal review, support ownership, 30-day SLO baseline, finance reconciliation, DSAR tracking.
- **C Enterprise GA — BLOCKED:** independent pen test + remediation/retest, SOC2/ISO programme/examination, production RLS proof, live SSO/SCIM, DR restore, procurement/security pack, legal/privacy approvals, access review.

## Open risks (canonical: ../../CRITICAL_RISK_REGISTER.md)
P0: production DB role/RLS proof (CR-001), independent pen test (CR-006). P1: restore drill (CR-007), measured SLO/alerting (CR-008), legal review (CR-009), non-member import attestation (CR-010), AI provider/evaluation (CR-011), WorkOS deprovisioning (CR-005). P2/P3: multi-instance stores, child-table RLS, finance reconciliation, email outbox, commercial dashboard.

## Independent review requirements
Penetration test/DAST; restore drill; SOC 2 readiness/Type II if claimed; ISO/IEC 27001 ISMS/certification if claimed; OWASP ASVS 5 verification; NIST AI RMF assessment; qualified Uganda/target-market legal/privacy review; quarterly access review; finance reconciliation check.

## Outstanding external dependencies
Production least-privilege DB credentials/rotation; backups/PITR/restore; live Paystack/WorkOS/Firebase/Resend/Gemini verification; encryption keys in production secret store; alerting/on-call/status history; external lifecycle scheduler; legal contracts/subprocessor terms; pen test; certifications; design-partner signed pilot and real customer evidence. See ../../LAUNCH_DEPENDENCIES.md.
