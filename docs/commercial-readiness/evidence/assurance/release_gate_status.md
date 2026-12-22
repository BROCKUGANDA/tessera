# Release Gate Status

**Assessed:** 2026-12-22 (after live deploy `dep-dcks19m7bikc73af6hqg`, commit `67591a3`).

| Gate | Status | Supporting evidence | Outstanding conditions |
|---|---|---|---|
| **A — Controlled commercial pilot** | **CONDITIONAL PASS** | Production RLS proof (`tessera_app`, 50 tenant/5 public tables, 0 failures); encryption/WebAuthn keys set; Render health check + owner alerts + in-process DB health monitor; logical restore drill (80/80, SHA-256 match); lifecycle production run clean; support owner assigned; smoke 7/7; Resend smoke accepted | Provider backup/PITR/offsite confirmation; signed pilot/legal docs; first real owner/customer auth+email verification (WorkOS currently 0 users); child-table RLS (CR-013); disclose limitations |
| **B — Paid commercial release** | **BLOCKED ON EVIDENCE** | Paystack code/local webhook tests; reconciliation CLI + read-only live run (0 settled/0 mismatches); live status shows Paystack live configured; support/SLA/offboarding implemented | Live low-value paid Paystack transaction + subscription/renewal/cancel + refund/dispute/tax; final legal review; support/on-call sign-off; complete 30-day SLO baseline (2026-12-22 → 2027-01-21); restoration provider evidence |
| **C — Enterprise general availability** | **BLOCKED** | Architecture/controls drafts, SBOM, production RLS/tenant proof, live smoke, security headers incl. CSP | Independent pen test + critical/high retest; SOC 2/ISO examination; full child-table RLS + offsite DR; live SSO/SCIM with customer IdP; procurement pack; legal/privacy approvals; hosted CI repaired |

Gate status is evidence-based; a successful deploy does not waive P0/P1 risks.
