# Commercial Readiness Evidence Room

Baseline documents live one directory up (`CURRENT_STATE_AUDIT`, `COMMERCIAL_READINESS_SCORECARD`, `COMMERCIAL_READINESS_REPORT`, `CRITICAL_RISK_REGISTER`, gap analyses, `IMPLEMENTATION_BACKLOG`, `LAUNCH_DEPENDENCIES`).

## Engineering
- Architecture/runtime: modular monolith React/Vite + Express TS + PostgreSQL/Drizzle; 80 schema tables; 174 route registrations; Render Frankfurt service `srv-dciuum8u01pc73alddsg`; live health verified.
- Deployment/CI: `.github/workflows/ci.yml` (lint/test/build, secret scan, high audit, SBOM); `render.yaml` env lifecycle; rollback via Render.
- Database: per-request tenant client + RLS script `scripts/apply-rls.mjs`; migration history/restore drill gap.
- API: `/api/v1/openapi.json`; new endpoints documented in `CURRENT_STATE_AUDIT`.

## Security
- `docs/SECURITY_THREAT_MODEL.md` (existing threat model) plus baseline `SECURITY_GAP_ANALYSIS.md`.
- Automated test evidence: `npm test` 50 pass, secret scan pass, local signed webhook and purge tests (see `CURRENT_STATE_AUDIT.md`).
- Open: independent pen test/DAST, production least-privilege DB role proof, WorkOS deprovision reconciliation, encryption-key production verification, backup restore drill, alerting/on-call, CSP/signed releases.

## Privacy & AI
- Data inventory/DPIA/retention/consent/agent permission summaries in `PRIVACY_GAP_ANALYSIS.md`, `docs/DATA_MODEL.md`, `docs/CONSENT_PROTOCOL.md`, `docs/AGENT_ARCHITECTURE.md`.
- Implemented: export, consent revoke, blocks/suppression, deletion/cancel/purge, org offboarding/export, visibility tiers, human-only identity release.
- Open: legal jurisdiction/controller mapping, non-member import attestation, backup/provider retention confirmation, DSAR tracking, provider DPA/retention and model evaluation dataset.

## Operations
- Runbooks: `docs/OPERATIONS_RUNBOOK.md`; health `/api/health`, status `/api/public/status`, metrics `/api/v1/platform/metrics`; lifecycle worker (`ENABLE_LIFECYCLE_JOBS=true`, `npm run lifecycle:run`).
- Open: restore test evidence, external alerts/paging/status history, multi-instance state store, load tests.

## Commercial & legal
- Pricing/entitlements: `src/domain/billingAndTools.ts`, `entitlements.ts`, `AUDIT_ENTITLEMENTS.md`.
- Legal drafts: `docs/commercial-readiness/legal/` (Terms, Privacy, DPA, MSA, SLA, pilot and policy annexes) — **qualified legal review required**.
- Open: live Paystack transaction/cycle verification, finance settlement/refund/dispute reconciliation, tax setup, support ownership, design-partner evidence.

## Assurance
- Gate disposition: A CONDITIONAL PASS; B CONDITIONAL PASS/BLOCKED ON EVIDENCE; C BLOCKED (see `COMMERCIAL_READINESS_SCORECARD.md`).
- Independent requirements: pen test, restore drill, SOC2/ISO programme/examination, ASVS verification, NIST AI RMF assessment, access review.
- Outstanding dependencies: `LAUNCH_DEPENDENCIES.md` and `CRITICAL_RISK_REGISTER.md`.
