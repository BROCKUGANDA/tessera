# TECHNICAL_GAP_ANALYSIS.md
Basis: CURRENT_STATE_AUDIT.md classifications @ b19b2ca; prior AUDIT_*.md hardening passes already applied.

Open technical gaps (non-security) prioritized for Phase 2:
1. Deletion execution engine (P0) — see RISK-P0-01.
2. Background expiry sweep for proposals/approvals (P1-03).
3. tenantGate wiring coverage (P1-04).
4. MFA/passkey challenge stores -> shared store (P1-02).
5. Passkey browser UI + prod RP/origin env (P1-06).
6. Referral signups attribution (P1-05).
7. Compliance request workflow emails (P0-02).
8. Silent `.catch(()=>{})` remediation (P1-01).
9. API lifecycle policy: versioning exists (/api/v1) but deprecation/backward-compat policy doc missing; error structures centralized JSON error handler exists (AUDIT_COMMERCIAL_READINESS §2) — normalize remaining handlers with bare catch->500 (grep `catch {` patterns).
10. Migration safety: drizzle push drops RLS policies (AUDIT_COMMERCIAL_READINESS §4.2) — apply-rls seam + CI migration check missing (scripts absent after revert; note prior pass created scripts/apply-rls.mjs untracked then reverted — rebuild deliberately in Phase 2).
11. Queue reliability: retry consumer DB-poll exists (agentTaskRetry); no broker; Temporal absent (AUDIT_INFRA) — acceptable for pilot; document.
12. Connection pooling: per-request pg.Client checkout serialized (AUDIT_COMMERCIAL_READINESS §2 concurrency) — verify pool sizing prod; PgBouncer seam unverified.
13. Object storage missing (support attachments) P1-09.
14. Enterprise onboarding 17-step checklist UI (P1-10).
