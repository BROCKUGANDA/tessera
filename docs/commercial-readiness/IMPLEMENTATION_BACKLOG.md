# Tessera — Implementation Backlog

Updated 2026-12-22. Prioritized by commercial risk. Owner is a role, not a person.

## Done / verified

| Item | Status | Owner | Evidence |
|---|---|---|---|
| Transactional idempotent Paystack settlement | Done (code/local); live paid evidence pending | Backend/Finance | `paystack.ts`, local signed webhook test, CR-003 |
| Paystack recurring plans, renewal ledger, dunning/cancel | Done (code/local) | Backend | `billing.ts`, `paystack.ts` |
| Webhook dedupe/signature-before-parse/currency checks | Done | Backend/Security | local duplicate/rejection tests |
| Privacy deletion write lock, cancel, purge worker, org offboarding/export | Done + production lifecycle run clean | Backend/Privacy | `lifecycle.ts`, production `errors: []` |
| Support SLA/taxonomy/email/audit + assigned owner | Done; attachments/threads remain P2 | Product/Ops | `supportSla.ts`, `admin.ts`, Render `SUPPORT_OPS_EMAIL` |
| RLS deployment + production least-privilege role proof | **Done (50 tenant + 5 public tables; production `tessera_app` passed)** | Platform/Security | `apply-rls.mjs`, `verify-rls.mjs`, `production_verification_2026-12-22.md` |
| Production encryption keys / WebAuthn config / fail-closed startup | Done | Platform/Security | Render env presence + live deploy green |
| Logical backup restore drill | Done; provider PITR/offsite pending | SRE | 80/80 tables, SHA-256 match, 425s |
| In-process DB health alert monitor + Render health check + owner failure alerts | Done (email only) | SRE/Ops | `healthMonitor.ts`, Render settings, smoke 7/7 |
| Secret scan + high audit gate + SBOM | Done locally; GitHub hosted CI blocked by billing | Security/CI | local checks; CR-018 |
| Privacy Center deletion/cancel + support priority UI | Done | Frontend | build/lint |
| Paystack finance reconciliation CLI + tests | Done (read-only production run; 0 settled) | Finance/Backend | `financeReconciliation.ts`, `reconcile-paystack.ts`, evidence |

## Open before paid release

| Item | Priority | Owner | Acceptance |
|---|---|---|---|
| Verify provider backup/PITR/offsite restore and RPO | P0 | SRE | Render console/API evidence + separate-instance restore timed |
| Live low-value Paystack paid checkout + subscription + renewal + cancel | P1 | Finance/Backend | Paystack dashboard, webhook row, subscription, invoice, receipt; no fabricated payment |
| Legal review of ToS/Privacy/DPA/MSA/SLA/AUP/pilot + jurisdiction matrix | P1 | Legal | Signed review record and final customer docs |
| Live owner/customer auth smoke (sign-up, verify, sign-in, passkey, TOTP) + SSO/SCIM IdP test | P1 | Auth/Enterprise Eng | Real account evidence + test tenant; 0 fake users |
| WorkOS webhook user/session reconciliation | P1 | Backend | Provider fixture tests + live event verification |
| Complete 30-day SLO baseline (started 2026-12-22; ends 2027-01-21) and decide paging/on-call coverage | P1 | SRE | Measured availability/latency/error data; alert routing evidence |
| Non-member import attestation + minimization controls | P1 | Product/Privacy | Import requires attestation; suppression honored; legal review |
| Model/prompt registry operation + provider retention verification | P1 | AI Governance | Evaluation dataset, version logs, provider terms |
| Child-table RLS policies + adversarial tenant tests | P2 | Security/Backend | Parent-join policies for 25 tables; negative matrix passes |
| Support attachments/threaded replies + purpose-bound access | P2 | Product/Support | Storage controls, access approvals |
| Refund/dispute ledger handling + tax/settlement payout export | P2 | Finance/Backend | Reconciled monthly with Paystack settlement; tests |
| Shared rate-limit/challenge store for multi-instance | P2 | Platform | Multi-instance test |
| External cron/monitor + dead-man alert for lifecycle | P2 | Platform | Cron run logs + alarm; in-process worker currently enabled |
| Email/webhook outbox + retries | P2 | Backend | Delivery statuses, retry/DLQ metrics |
| Fix GitHub Actions billing/runner and get hosted CI green | P1 ext. | Repo owner | CI run passes on main |
| Independent penetration test + critical/high retest | P0 GA | Security | Redacted external report + retest |
| SOC 2/ISO 27001 readiness/examination | P0 GA | Compliance | Evidence programme + independent assessment |

## Commercial / GTM

- Select initial ICP (investment/founder/partnership network), written segment hypothesis; no market-validation claim until paid/design-partner evidence.
- Signed pilot agreement + onboarding checklist + training pack.
- Sales collateral + demo script + security overview pack.
- Customer pilot operations, feedback, adoption metrics, paid conversion evidence.
