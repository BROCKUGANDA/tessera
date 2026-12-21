# Incident Response Plan and Backup/Recovery Evidence

## Incident Response
SEV1 (data leak/tenant isolation/credential compromise/full outage), SEV2 (partial outage/unauthorized agent/billing integrity/security anomaly), SEV3 degraded feature/support. Lifecycle: detect (health/status/metrics/security events/reports) → triage/contain (tenant lock, account deactivation, revoke keys/tokens, rotate secrets, disable worker/feature) → preserve audit/logs/correlation IDs/provider logs → notify affected tenants only + legal privacy breach assessment → recover/rollback/restore → blameless postmortem/remediation tracking.

## Backup / Recovery
STATUS NOT VERIFIED (CR-007). Required: confirm managed DB backup encryption/retention/PITR; restore to isolated DB; verify table/row counts and key records; measure RTO/RPO; destroy restore credentials; store evidence here. Proposed targets RPO ≤24h (PITR if available), RTO ≤4h.

## Penetration Test Status
NOT PERFORMED (CR-006). Scope required: web/API auth/tenant isolation/IDOR, consent inference/replay/races, billing webhooks, agent/A2A/MCP, abuse/rate limits, headers/CORS. Remediate critical/high and retest; publish redacted report/attestation.

## Supply Chain
SBOM at `../engineering/sbom.cdx.json` (production graph; `npm run sbom --omit=dev` workaround for dev override validation issue). CI: secret scan, blocking high audit, lint/test/build. No signed artifacts/container/IaC scan/formal vendor DPA review yet; tsx nested esbuild override mismatch should be reconciled before release.
