# Tessera — Implementation Backlog

Prioritized by commercial risk. Owner column is a required role, not a named individual.

## Phase 0/1 — Critical remediation (this pass)

| Item | Status | Owner | Evidence |
|---|---|---|---|
| Transactional idempotent Paystack settlement | Done | Backend | `server/services/paystack.ts`, local signed webhook test |
| Paystack recurring plans + subscription linking + renewal ledger | Done (code/local) | Backend | `billing.ts`, `paystack.ts`, local webhook test |
| Webhook deduplication + signature-before-parse + currency checks | Done | Backend/Security | local duplicate/rejection test |
| Privacy deletion write lock, cancel, purge worker, org offboarding/export | Done (local) | Backend/Privacy | `agents.ts`, `admin.ts`, `lifecycle.ts`, purge test |
| Support SLA + taxonomy + email/audit | Done (local) | Product/Ops | `supportSla.ts`, `admin.ts`, smoke test |
| RLS deployment script + app-role grants | Done (local staging) | Platform | `scripts/apply-rls.mjs` |
| Production config fail-closed | Done | Platform | `server.ts` |
| Secret scan + high-severity audit gate + SBOM | Done | Security/CI | CI workflow, SBOM file |
| Privacy Center deletion/cancel UI + support priority UI | Done | Frontend | build/lint |

## Phase 2 — Reliability & security operations (before paid release)

| Item | Priority | Owner | Acceptance |
|---|---|---|---|
| Verify production DB role non-superuser + rotate credentials | P0 | Platform | Query `pg_roles`; RLS isolation proof; no app errors |
| Perform encrypted backup restore drill | P0 | SRE | Isolated restore, row counts match, time recorded |
| Independent web/API/tenant-isolation penetration test | P0 | Security | Redacted report, critical/high fixed and retested |
| Configure alerting/paging/status-page history | P1 | SRE | Synthetic alert reaches on-call; dashboard screenshots |
| Implement WorkOS webhook user/membership/session reconciliation | P1 | Backend | Provider fixture tests and live verification |
| Generate baseline SQL migration history + deploy migration gate | P1 | Backend | Migration files, dry-run/restore plan, CI check |
| Live Paystack low-value transaction + recurring schedule verification | P1 | Finance/Backend | Paystack dashboard, invoice, webhook log, cancellation test |
| Move lifecycle to external scheduler/worker with failure alert | P2 | Platform | Cron run logs + dead-man alarm |
| Email/webhook outbox + retries | P2 | Backend | Delivery statuses, retry/DLQ metrics |
| Shared rate-limit/challenge store | P2 | Platform | Multi-instance test |

## Phase 3 — Privacy, AI and enterprise assurance

| Item | Priority | Owner | Acceptance |
|---|---|---|---|
| Non-member import attestation + minimization controls | P1 | Product/Privacy | Import flow requires attestation; fields minimized; suppression honored |
| Legal review of ToS/Privacy/DPA/MSA/SLA/AUP and jurisdiction matrix | P1 | Legal | Signed review record and final customer-facing docs |
| DSAR tracking workflow and identity verification | P1 | Privacy/Ops | Tracked request lifecycle, SLA and response evidence |
| Model/prompt registry operation + provider retention verification | P1 | AI Governance | Evaluation dataset, version logs, signed provider terms |
| Child-table RLS policies + adversarial tenant test | P2 | Security/Backend | Negative isolation matrix passes |
| Enterprise SSO/SCIM live IdP test | P1 | Enterprise Eng | Test tenant login/provisioning/deactivation |
| Support attachments + threaded replies + purpose-bound internal access | P2 | Product/Support | Encrypted storage, virus scan, access approvals |
| Finance reconciliation export + refunds/disputes ledger handling | P2 | Finance/Backend | Monthly reconciliation with Paystack settlement |

## Phase 4 — Go-to-market and design partner pilot

| Item | Priority | Owner | Acceptance |
|---|---|---|---|
| Select initial ICP (investment / founder / partnership network) | P1 | GTM | Written segment & hypothesis, no market-validation claim until evidence |
| Pilot agreement + onboarding checklist + training pack | P1 | GTM/legal | Signed pilot customer, documented success metrics |
| Sales collateral + demo script + security overview pack | P2 | GTM/Product | Versioned collateral in evidence room |
| Customer pilot operations (feedback, incidents, adoption metrics) | P1 | Customer Success | Evidence of successful workflows and support responsiveness |
| Conversion pricing validation with real customers | P2 | Finance/GTM | Paid or written design-partner evidence |
