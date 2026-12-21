# Release Gate Status

**Assessed:** 2026-12-21

| Gate | Status | Supporting evidence | Outstanding conditions |
|---|---|---|---|
| **A — Controlled commercial pilot** | **CONDITIONAL PASS** | Live health; auth/MFA/passkey code+tests; consent protocol tests; deletion/cancel/purge local test; support SLA/API smoke; billing signed webhook test; RLS script local staging; `render.yaml` lifecycle env | Production DB least-privilege verification (CR-001); backup/restore evidence (CR-007); signed pilot/legal docs (CR-009); live WorkOS/Firebase/email smoke; alerting/on-call assignment; disclose limitations |
| **B — Paid commercial release** | **CONDITIONAL PASS / BLOCKED ON EVIDENCE** | Paystack recurring checkout/webhook/settlement/dunning/cancel code + local integration; entitlement gates; invoices/receipts; support/offboarding; legal templates drafted | Live low-value Paystack transaction + subscription cycle verification; final legal contract review; support ownership; 30-day SLO baseline; finance reconciliation; DSAR workflow; backup restore |
| **C — Enterprise general availability** | **BLOCKED** | Architecture, controls matrix, drafts, SBOM, CI hardening | Independent penetration test + remediation/retest; SOC 2/ISO readiness/examination; production RLS proof; live SSO/SCIM; DR/restore evidence; procurement/security pack; legal/privacy approvals; access review |

Gate status is based on implementation evidence, not document presence alone. A passing build/deploy does not waive any P0 risk.


## Outstanding conditions — owners (assigned this pass)

| Condition | Owner | Evidence required |
|---|---|---|
| Live Paystack transaction + subscription cycle verification | Platform operator (founder/DevOps) with Paystack dashboard access; test-mode keys preferred, never live-card charges without customer approval | Transaction ref, webhook `charge.success` row, subscription row status, receipt email capture |
| Production secret rotation (SESSION_SECRET/JWT/HMAC/MFA key, WEBAUTHN_RP_ID/ORIGIN) | Platform operator — approval + coordinated invalidation notice; rollback = redeploy prior env (runbook in LAUNCH_DEPENDENCIES.md) | Rotation log, passkey registration round-trip against prod origin in staging |
| Production least-privilege DB role proof (CR-001) | DevOps/DBA against live Cloud SQL | `SET ROLE` least-priv role smoke, RLS probe rows, apply-rls idempotent re-run |
| Legal contract review + Uganda PDPO matrix | Qualified counsel (external) | Signed-off drafts; applicability matrix with review stamps |
| DSAR workflow live verification | Platform operator after rotation | DSAR request → confirmation email → status workflow → fulfillment evidence |
| Support SLA ownership | Assigned: platform ops owner (org_admin console + SUPPORT_OPS_EMAIL routing); on-call rota owner still to be named before Gate B SLA publication | SLA breach/escalation test evidence |
