# Commercial Readiness Evidence Room

Baseline documents one directory up: `CURRENT_STATE_AUDIT`, `COMMERCIAL_READINESS_SCORECARD`, `COMMERCIAL_READINESS_REPORT`, `CRITICAL_RISK_REGISTER`, gap analyses, `IMPLEMENTATION_BACKLOG`, `LAUNCH_DEPENDENCIES`.

## Production verification (2026-12-22)
- `operations/production_verification_2026-12-22.md` — live deploy `dep-dcks19m7bikc73af6hqg` commit `67591a3`, health/status/smoke 7/7, RLS proof, provider smoke, CI external status.
- `operations/restore_test_results.md` / `security/backup_and_recovery_evidence.md` — executed logical restore drill (80/80 tables, SHA-256 row-count match, 425s) + remaining provider PITR/offsite gap.
- `operations/on_call_and_alerting.md` — Render health check/notifications, in-process DB health monitor, smoke script, on-call owner.
- `commercial/finance_reconciliation.md` — Paystack settlement reconciliation CLI + live read-only run.
- `security/security_architecture_and_testing_report.md` — updated controls, production RLS proof, crypto keys, smoke results, open gaps.

## Engineering
- Architecture/runtime: modular React/Vite + Express TS + PostgreSQL/Drizzle; 80 tables; Render Frankfurt web service `srv-dciuum8u01pc73alddsg`; Render Postgres `tessera-db` (17.12); live health verified.
- Deployment: Render auto-deploy from `main`; health check `/api/health`; `.github/workflows/ci.yml` local-equivalent checks pass but GitHub-hosted runs blocked by billing lock; `render.yaml` blueprint updated; self-hosted Deploy workflow queued external.
- Database: per-request tenant GUC + RLS (55 tables/policies); `tessera_app` least-privilege production role; `platform_admin` NOLOGIN policy role; CR-013 25 child/global tables open.
- API: `/api/v1/openapi.json` (OpenAPI 3.1.0, 44 paths); `/api/health`, `/api/public/status`, `/api/v1/platform/metrics`.

## Security
- Threat model, controls matrix, access policy, incident response, testing report.
- Automated evidence: `npm test` 52/52; lint/build/secret scan pass; production RLS verify pass; restore drill pass; smoke 7/7; headers include CSP/HSTS/nosniff/referrer/permissions.
- Open: independent pen test/DAST (CR-006), WorkOS webhook reconciliation (CR-005), child-table RLS (CR-013), shared rate-limit/challenge store (CR-012), hosted CI billing (CR-018).

## Privacy & AI
- Data inventory/DPIA/retention/consent/agent permission summaries and legal drafts.
- Implemented: export, consent revoke, blocks/suppression, deletion/cancel/purge, org offboarding/export, visibility tiers, human-only identity release, compliance request confirmation/audit; production lifecycle run clean.
- Open: legal jurisdiction/controller mapping, non-member import attestation, provider DPA/retention confirmation, model evaluation dataset, live DSAR fulfillment.

## Operations
- Runbooks: `docs/OPERATIONS_RUNBOOK.md`; monitoring/alerting docs; restore results; health/status/metrics endpoints.
- Open: provider backup/PITR/offsite drill, 30-day SLO baseline (ends 2027-01-21), external pager/24×7 on-call, multi-instance state, load tests.

## Commercial & legal
- Pricing/entitlements code + `entitlement_matrix.md`; Paystack live configured; finance reconciliation script/evidence; support SLA + owner `otemaach@gmail.com`.
- Legal drafts in `legal/` require qualified review. Open: live paid transaction/subscription, final legal contracts, design-partner pilot evidence, refund/dispute/tax ledger.

## Assurance
- Scorecard overall **3.0/5**; Gate A CONDITIONAL PASS; Gate B BLOCKED ON EVIDENCE; Gate C BLOCKED.
- Independent requirements: pen test, SOC2/ISO examination, provider DR evidence, live SSO/SCIM, legal/privacy approvals.
- Outstanding dependencies: `LAUNCH_DEPENDENCIES.md`, `CRITICAL_RISK_REGISTER.md`.
