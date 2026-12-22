# Platform administrator bootstrap hardening

**Date:** 2026-12-22
**Status:** Implemented locally; existing production administrator assignments require operator review
**Scope:** Firebase and WorkOS administrator bootstrap and persisted-role enforcement.

## Finding and impact

Firebase authentication, WorkOS SSO session validation, and WorkOS MFA completion derived platform-administrator authority from a verified email address. That runtime override could defeat a persisted demotion, and the application contained a hardcoded default bootstrap email when configuration was absent.

## Changes

- Added `src/server/services/adminBootstrap.ts` as the shared policy: only an explicitly configured, nonblank email matching a verified identity may bootstrap a newly created account to `platform_admin`.
- Firebase and WorkOS apply that policy only in their new-account insertion branches. Existing accounts retain their database `platformRole`; request-time SSO and MFA authorization no longer promotes by email.
- Removed the hardcoded Render bootstrap identity. `PLATFORM_ADMIN_EMAIL` is now an operator-supplied setting, and `.env.example` documents its creation-only behavior.
- Added focused policy regressions in `src/server/services/adminBootstrap.test.ts` and registered them with `npm test`.
- Added CR-021 to the critical risk register. Existing production role assignments remain unreviewed and must be inventoried; this change does not modify production users or persisted administrator roles.

## Verification

- `npm test` — **93/93 passed**, including three bootstrap-policy regression tests.
- `npm run lint` — passed (`tsc --noEmit`).
- `npm run build` — passed; Vite transformed 2,322 modules.
- `npm run security:scan` — passed; 295 file contents scanned from 326 tracked/non-ignored untracked paths.
- `git diff --check` — passed.
- IDE project rebuild — timed out without returning a result; not counted as a pass. TypeScript checking passed independently.

## Remaining risks and dependencies

- A configured bootstrap address is an identity assignment, not a substitute for MFA or operator-approved provisioning. Configure it only through the protected deployment setting.
- Any existing `platform_admin` database records remain authoritative after this change. Operators must review and adjust them through approved administrative access; no production account changes were made.
- No production deployment, live authentication provider, customer account, or production database was accessed for this change.
