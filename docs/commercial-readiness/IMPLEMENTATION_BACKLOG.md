# Tessera — Implementation Backlog

Updated 2026-12-22 (post child-RLS/PITR/refund hardening). Owner is a role, not a person.

## Done / verified

| Item | Status | Owner | Evidence |
|---|---|---|---|
| Production least-privilege role + RLS | Done with evidence | Platform/Security | `tessera_app` verify `2026-12-22T00:57:17Z`: 84 tables, 74 RLS/policies, 51 tenant + 18 child, failures `[]` |
| Forward-only migration runner + `webauthn_challenges` migration | Done | Backend/Platform | `scripts/migrate.mjs`, `scripts/migrations/20261222_webauthn_challenges.sql`, wired into `scripts/db-pre-deploy.mjs`; production applied + verified |
| Parent-join child-table RLS | Done for 18 tables; 8 global/identity/ops documented exceptions | Security/Backend | `apply-rls.mjs`, `verify-rls.mjs`, migration |
| Provider PITR restore drill | Done; offsite/cross-region + retention contract pending | SRE | `restore_test_results.md`, `backup_and_recovery_evidence.md` |
| Logical restore drill | Done | SRE | 80/80 tables exact hash, 425s |
| Production encryption/WebAuthn config + fail-closed startup | Done | Platform/Security | Render env + live deploy |
| Health check `/api/health`, owner failure alerts, DB health monitor, persisted SLO samples | Done (email only) | SRE/Ops | `on_call_and_alerting.md`, `slo:report` first samples 00:34Z |
| Support ownership + SLA API/UI | Done; attachments/threads + 24×7 rota open | Product/Ops | `SUPPORT_OPS_EMAIL=otemaach@gmail.com` |
| Paystack settlement reconciliation + adjustments ledger + finance export + current/legacy signature support | Done; live paid evidence pending | Finance/Backend | `financeReconciliation.ts`, `billing_adjustments` migration, `finance-export.ts`, tests |
| Signed webhook idempotency/amount checks | Done local; live paid pending | Backend | local tests; live list 10 abandoned/0 settled |
| Privacy deletion/cancel/purge/offboarding/export + lifecycle worker | Done + production run clean | Backend/Privacy | production lifecycle `errors:[]` |
| Secret scan + high audit gate + SBOM | Local pass; hosted CI blocked external | Security/CI | CR-018 |

## Open before paid release

| Item | Priority | Owner | Acceptance |
|---|---|---|---|
| Approve/live low-value Paystack paid checkout + subscription + renewal + cancel + refund/dispute evidence | P0 | Finance/Backend | Paystack dashboard, webhook rows, `billing_adjustments`, invoice/receipt, finance reconciliation; no fabricated payment |
| Enable WorkOS Magic Auth/password sign-up; real owner/customer sign-up + email verification + passkey/MFA/SSO/SCIM IdP test | P0 | Auth/Enterprise Eng | Real account + IdP evidence; 0 fake users |
| Legal review of ToS/Privacy/DPA/MSA/SLA/AUP/pilot + jurisdiction matrix + tax config/sign-off | P1 | Legal/Finance | Signed counsel record, final customer docs, tax rates/filings |
| Offsite/cross-region backup + provider retention/encryption contract evidence + measured RPO | P1 | SRE | Provider evidence + separate-region restore |
| Complete 30-day SLO baseline (2026-12-22 → 2027-01-21); add pager/SMS/24×7 rota if contracting SLA | P1 | SRE/Ops | `slo:report baselineComplete=true`; alert escalation evidence |
| Non-member import attestation + minimization controls | P1 | Product/Privacy | Attestation required, suppression honored, legal review |
| Model/prompt registry + provider DPA/retention verification | P1 | AI Governance | Evaluation dataset, version logs, provider terms |
| Child/global RLS exception review (8 tables) | P2 | Security | Access-control matrix approval; parent/identity policy plan |
| Support attachments/threads + purpose-bound access approvals | P2 | Product/Support | Storage controls, approvals |
| Payout statement import + refund/dispute reconciliation vs Paystack statements | P2 | Finance/Backend | Reconciled monthly |
| Fix GitHub Actions billing/runner + hosted CI green | P1 ext. | Repo owner | CI passes on main |
| Independent penetration test + critical/high retest | P0 GA | Security | Redacted external report + retest |
| SOC 2/ISO 27001 readiness/examination | P0 GA | Compliance | Independent assessment |

## Closed since 2026-12-22 (superseded by later work)

| Item | Status | Owner | Evidence |
|---|---|---|---|
| WorkOS webhook lifecycle reconciliation (CR-005) | **Closed — superseded:** WorkOS removed (`a772407`), Better Auth primary (`dfecfe1`); deprovisioning is first-party via SCIM/local auth | Auth/Backend | 0 `workos` references in code (2026-12-31 audit); SCIM suspend + seat sync + audit in `enterprise.ts` |
| Shared rate-limit/MFA/passkey stores (CR-012) | **Closed:** PostgreSQL-backed stores are the production default | Platform | `createPostgresRateLimitStore`, DB TOTP-step consumption, `webauthn_challenges`; store tests in suite |
| Email outbox + webhook retries (CR-015) | **Closed:** persisted email outbox (claim-once, backoff retry, dead-letter) drained by the leader poller; webhook deliveries retry with backoff in the dispatcher | Backend | `emailOutbox.db.test.ts` failure-injection test; `webhookDispatcher.ts` retry queue |
| Product metrics dashboard (CR-016) | **Closed:** MRR/ARR/ARPA/CAC/LTV/churn analytics in admin Revenue Analytics | Backend | `analytics.ts` + analytics test suites |
| Hosted CI database gate (CR-018, in-repo half) | **Workflow complete:** `commercial-db` job runs the full DB-gated suite on the self-hosted runner with a throwaway PG cluster; proven by clean-env simulation (290/290) | Platform | `.github/workflows/ci.yml`, `scripts/ensure-roles.ts`; first real hosted run still waits on the external billing lock |

## Commercial / GTM

- Select initial ICP and written segment hypothesis; no market-validation claim until paid/design-partner evidence.
- Signed pilot agreement + onboarding checklist + training pack.
- Sales collateral + demo script + security overview pack.
- Customer pilot operations, feedback, adoption metrics, paid conversion evidence.
