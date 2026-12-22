# Startup configuration validation — local evidence

**Date:** 2026-12-22
**Status:** Implemented and locally verified; not production deployed
**Scope:** Production startup configuration validation and audit-document organization only.

## Finding and change

Before this change, `server.ts` had two production validators. The first checked database and session settings at the beginning of `start()`, while the second checked WebAuthn and encryption settings only after the retry, lifecycle, and health workers had started. Production CORS could fall back to the development localhost origin, and WebAuthn origins were not checked against the relying-party domain.

`src/server/config.ts` now provides a pure validator called at the beginning of server startup. Production requires `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SESSION_SECRET`, `APP_URL`, `CORS_ORIGIN`, `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGIN`, `MFA_SECRET_ENCRYPTION_KEY`, and `WEBHOOK_SECRET_ENCRYPTION_KEY`. It requires a 32-character minimum session secret, canonical HTTPS origins without path/wildcard/localhost/IP values, a DNS-style RP ID, WebAuthn origins under that RP ID, and inclusion of `APP_URL` in the expected WebAuthn origins. Configuration errors identify setting names and constraints, not configured values. Non-production development defaults remain accepted.

`render.yaml` now declares the app URL and browser CORS origin explicitly. `.env.example` documents that its localhost values are development-only and lists the production origin requirements.

## Local readiness delta register

| ID | Area / severity | Finding and impact | Remediation / owner / status | Evidence and acceptance |
|---|---|---|---|---|
| CFG-001 | Production configuration / P1 | Split, late validation and permissive origin fallbacks could allow unsafe or mismatched production settings; could block customer authentication or expose unintended browser origins. | Consolidated early validation and explicit deployment origins / Platform Engineering / Implemented locally; deployment verification remains open. | `src/server/config.test.ts` validates valid, missing, insecure, mismatched RP and app-origin cases. Acceptance: fail closed for absent/unsafe production config while retaining local development behavior; all covered tests pass. |
| DOC-001 | Documentation hygiene / P3 | Historical audit reports were scattered at repository root and links referred to their former paths. | Moved the 17 reports, repaired in-file links where needed, added `docs/audits/README.md`, and updated references / Platform Engineering / Complete locally. | Audit index contains all 17 report links; README and readiness/evidence references use the new locations. Acceptance: root audit files are absent and indexed report files are present. |

## Verification performed

- `npm test`: **80/80 passed**, including six startup-configuration tests.
- `npm run lint`: passed (`tsc --noEmit`).
- `npm run build`: passed; Vite transformed 2,322 modules.
- IDE project rebuild: timed out without a result; not counted as a pass. TypeScript checking passed independently.
- `npm run security:scan`: passed for 314 tracked files. The scan does not include newly added untracked files until they are tracked.
- No production deployment, real customer data, production secrets, database migration, real payment, or external provider authentication was used.

## Remaining dependencies and gate effect

- Verify the actual production secret values and host/origin set using the approved deployment environment, then deploy through the normal change process with rollback available. The Render manifest supplies `APP_URL` and `CORS_ORIGIN`; operators must configure the remaining `sync: false` secrets in the deployment console.
- No release gate is promoted by this local evidence. The latest documented baseline remains Gate A **CONDITIONAL PASS**, Gate B **BLOCKED ON EVIDENCE**, and Gate C **BLOCKED** pending the external conditions in `docs/commercial-readiness/LAUNCH_DEPENDENCIES.md`.
- This record is a narrow implementation delta, not a new whole-platform audit, penetration test, legal review, production smoke run, or certification assessment. Historical audit reports in `docs/audits/` remain historical evidence.
