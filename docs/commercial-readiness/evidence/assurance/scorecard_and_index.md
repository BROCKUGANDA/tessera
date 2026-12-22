# Assurance Scorecard and Evidence Index

Canonical scorecard/report: `../../COMMERCIAL_READINESS_SCORECARD.md`, `../../COMMERCIAL_READINESS_REPORT.md`. Overall **3.1/5**, production hardening and verified tenant isolation, material external gates open; never average P0 security failures into a passing score.

## Evidence index
- Baseline: CURRENT_STATE_AUDIT, COMMERCIAL_READINESS_SCORECARD, COMMERCIAL_READINESS_REPORT, CRITICAL_RISK_REGISTER, TECHNICAL/SECURITY/PRIVACY/ENTERPRISE/RELIABILITY_GAP_ANALYSIS, IMPLEMENTATION_BACKLOG, LAUNCH_DEPENDENCIES.
- Engineering: `../engineering/*` (architecture, prod env, database, API, integrations/deployment/infra inventory, SBOM).
- Security: `../security/*` (threat model, architecture/testing report, vulnerability register, access/privileged policy, incident/backup/pen-test/supply-chain).
- Privacy/AI: `../privacy-ai/*` (inventory/flows, PIA, retention, deletion, consent, model inventory, AI risk/evaluation, agent permissions).
- Operations: `../operations/*` (SLO, monitoring, runbooks, restore, support/escalation/playbooks/templates).
- Commercial: `../commercial/*` (pricing, billing architecture, entitlements, onboarding, sales collateral, training).
- Legal drafts: `../../legal/README_AND_DRAFTS.md`.
- SBOM: `../engineering/sbom.cdx.json`.
