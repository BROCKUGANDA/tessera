# Commercial Readiness Evidence Room

Baseline documents one directory up: `CURRENT_STATE_AUDIT`, `COMMERCIAL_READINESS_SCORECARD`, `COMMERCIAL_READINESS_REPORT`, `CRITICAL_RISK_REGISTER`, gap analyses, `IMPLEMENTATION_BACKLOG`, `LAUNCH_DEPENDENCIES`.

## Production verification (2026-12-22 latest pass)
- `operations/production_verification_2026-12-22.md` — code deploy verification at `48be861` (`dep-dcksakqjnfac73bhfjog`, live 00:34:04Z), health/smoke 7/7, RLS proof, provider PITR drill, finance runs, WorkOS Magic Auth finding, SLO baseline samples. Latest deploy `dep-dcksmvp42hec739117ng` at `a8a0804` live `01:00:33Z`: adds `webauthn_challenges` migration + `scripts/migrate.mjs` runner; production verify re-run `00:57:17Z` passed with 84 tables / 74 RLS.
- `operations/restore_test_results.md` / `security/backup_and_recovery_evidence.md` — logical restore (80/80 tables, exact hash, 425s) + Render provider PITR restore (~3m28s, key counts match, migration+RLS verified, isolated DB deleted); offsite/cross-region gap remains.
- `operations/on_call_and_alerting.md` — Render health check/owner alerts, in-process DB monitor, persisted SLO sampling (`ENABLE_SLO_SAMPLES=true`), smoke script, on-call owner.
- `commercial/finance_reconciliation.md` — settlement reconciliation + `billing_adjustments` refund/dispute ledger + finance export/tax fields; live run 0 settled/10 abandoned, `reconciled:true`.
- `security/security_architecture_and_testing_report.md` — updated RLS/child policies, PITR, Paystack signature upgrade, crypto config, smoke results, open gaps.

## Engineering
- Architecture/runtime: modular React/Vite + Express TS + PostgreSQL/Drizzle; 84 tables in production (83 schema tables + `schema_migrations` ledger); Render Frankfurt web service `srv-dciuum8u01pc73alddsg`; Render Postgres `tessera-db` (17.12).
- Deployment: Render auto-deploy from `main`; health check `/api/health`; `.github/workflows/ci.yml` local-equivalent checks pass, hosted CI blocked by GitHub billing lock (CR-018); self-hosted Deploy workflow queued.
- Database: per-request tenant GUC + RLS on 74 tables (51 tenant + 18 parent-join child + 5 public); `tessera_app` least-privilege role; `platform_admin` NOLOGIN policy role; 8 global/identity/ops exceptions documented (CR-013 note); migration SQL tracked under `scripts/migrations/`.
- API: `/api/v1/openapi.json` (OpenAPI 3.1.0, 44 paths); `/api/health`, `/api/public/status`, `/api/v1/platform/metrics`.

## Security
- Threat model, controls matrix, access policy, incident response, testing report.
- Automated evidence: `npm test` **74/74** (incl. 17 adversarial/privacy tests, 3 secret-rotation tests, 1 Paystack scheme-aware webhook test); lint/build/secret scan pass; production RLS verify pass (84 tables, 74 RLS/policies, 51+18 tables, 2 orgs, `2026-12-22T02:14:52Z`); logical+PITR restore pass; smoke 7/7; headers include CSP/HSTS/nosniff/referrer/permissions; DSAR E2E 12/12 (`operations/dsar_e2e_verification_2026-12-22.json`).
- Added 2026-12-22: `operations/secret_rotation_runbook.md`, `privacy-ai/jurisdiction_applicability_matrix.md`, `operations/dsar_e2e_verification_2026-12-22.json`.
- Open: independent pen test/DAST (CR-006), WorkOS webhook reconciliation (CR-005), 8 global/identity table access-governance review, shared state store (CR-012), hosted CI billing (CR-018), live auth (CR-019).

## Privacy & AI
- Data inventory/DPIA/retention/consent/agent permission summaries and legal drafts.
- Implemented: export, consent revoke, blocks/suppression, deletion/cancel/purge, org offboarding/export, visibility tiers, human-only identity release, compliance request confirmation/audit; production lifecycle run clean.
- Open: legal jurisdiction/controller mapping, non-member import attestation, provider DPA/retention confirmation, model evaluation dataset, live DSAR fulfillment.

## Operations
- Runbooks: `docs/OPERATIONS_RUNBOOK.md`; monitoring/alerting docs; restore results; health/status/metrics endpoints; SLO baseline started 2026-12-22 ends 2027-01-21.
- Open: offsite/cross-region restore, provider retention contract, external pager/24×7 on-call, multi-instance state, load tests.

## Commercial & legal
- Pricing/entitlements code; Paystack live configured; reconciliation/adjustments/export; support SLA + owner `otemaach@gmail.com`.
- Legal drafts require qualified review. Open: approved live paid transaction/subscription/renewal/cancel/refund/dispute evidence, final legal contracts, design-partner pilot evidence, tax rates/filings and payout statements.

## Assurance
- Scorecard overall **3.1/5**; Gate A CONDITIONAL PASS; Gate B BLOCKED ON EVIDENCE; Gate C BLOCKED.
- Independent requirements: pen test, SOC2/ISO examination, offsite DR, live SSO/SCIM, legal/privacy approvals.
- Outstanding dependencies: `LAUNCH_DEPENDENCIES.md`, `CRITICAL_RISK_REGISTER.md`.
