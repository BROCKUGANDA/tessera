# Authentication revocation check and secret-scan coverage

**Date:** 2026-12-22
**Status:** Implemented locally; provider-backed production behavior and release gates remain unverified
**Scope:** Firebase ID-token revocation checking and repository secret-scan coverage.

## Changes and rationale

- Firebase ID tokens are now verified with Firebase Admin's revocation check enabled in `src/server/middleware/auth.ts`. This rejects tokens belonging to disabled users and tokens revoked by Firebase, in addition to validating signature and expiry. Verification/provider errors continue through the existing fail-closed `401` path.
- The Render service manifest now exposes `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` as unsynchronized secret settings; operators must provision valid values in the deployment environment. This avoids implying that a project ID alone is enough for revoked-token lookup, while keeping credentials out of source control.
- `scripts/check-secrets.mjs` now enumerates tracked and non-ignored untracked paths using NUL-delimited Git output, checks JSON files (except the explicitly allowlisted public `firebase-applet-config.json`), and reports only matched pattern names and file paths, never matched secret values. Tracked or non-ignored untracked environment files are rejected, with `.env.example` retained as the documented exception. Git-ignored files (including local ignored secrets) remain out of scan scope.
- `scripts/check-secrets.test.mjs` uses disposable synthetic Git repositories under the project root and removes them after each case. It covers tracked and untracked code/JSON findings, environment-file rejection, ignored files, the public Firebase client-config exception, benign examples, and diagnostic redaction. These tests are included in `npm test`.

## Verification

- `npm test` — **86/86 passed**, including all six scanner regression cases.
- `npm run lint` — passed (`tsc --noEmit`).
- `npm run build` — passed; Vite transformed 2,322 modules.
- `npm run security:scan` — passed; 289 file contents scanned from 320 tracked/non-ignored untracked paths.
- IDE project rebuild — tool call timed out without returning a result; not counted as a pass. TypeScript checking passed independently.
- Firebase revocation behavior has not been exercised against an authorized Firebase project in this environment. Production must provide working Firebase Admin credentials through the declared secret settings; with revocation checking enabled, absent credentials or provider failures deny Firebase-token authentication rather than bypassing revocation.

## Remaining commercial blockers

- No customer-facing deployment, payment, real customer record, external Firebase account, or production secret was used.
- Independent penetration testing and remediation/retest, verified backup restoration and RPO/RTO, operational monitoring/alerting evidence, and legal/privacy review remain release dependencies. The release gates are not promoted by this code change.
- The provider check adds a Firebase Admin user lookup to Firebase ID-token verification; its latency, availability, and configured service-account permissions must be confirmed in the authorized deployment environment before launch.