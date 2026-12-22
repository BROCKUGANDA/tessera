# Workspace API-key owner lifecycle authorization

**Date:** 2026-12-22
**Status:** Implemented and locally regression-tested; database/deployment verification remains open
**Scope:** Require an active key owner and active membership in the key's organization on each workspace API-key request.

## Finding and impact

Workspace API-key authentication previously trusted the `userId` stored when the key was issued without rechecking the owner's current account or organization membership. Since the owner reference is nullable and uses `ON DELETE SET NULL`, deleted/ownerless keys could be assigned a demo-user identity; deactivated owners and users removed or suspended from the key's organization could continue authenticating with existing keys. This exceeded the authorization lifetime of the owner and membership.

## Changes

- Added `src/server/services/apiKeyOwner.ts` as a persistence-independent, injectable policy gate. It rejects missing owner IDs, missing/mismatched owner records, any owner status other than `active`, and missing/mismatched memberships or membership status other than `active`. Persistence errors propagate to the existing authentication error path rather than authorizing access.
- Updated `src/server/middleware/auth.ts` to run live owner and membership lookups after scoping the request to the API key's issued organization. The checks run before `lastUsedAt` is written and before an authenticated actor is created.
- The actor remains read-only (`member`) and pinned to the key's organization. Its identity comes from the live owner record; the nullable-owner-to-demo-user fallback is removed. No platform-administrator exception bypasses workspace membership.
- No schema migration was required. Ownerless keys will no longer work and require authorized reissuance with a valid owner.
- Added `src/server/services/apiKeyOwner.test.ts` and registered it in `npm test`. The 13 regressions cover active owner/member, absent/deleted/deactivated/pending-deletion owners, missing/invited/suspended memberships, mismatched owner and membership identities, organization mismatch, platform-admin membership enforcement, repeated live lookup after revocation, and persistence lookup errors.

## Verification

- `npm test` — **116/116 passed**, including all 13 API-key owner policy cases.
- `npm run build` — passed; Vite transformed 2,322 modules. This is the client bundle build and does not replace server type checking.
- `npm run security:scan` — passed; 301 file contents scanned from 332 tracked/non-ignored untracked paths.
- `npm run lint` — **blocked** by the unrelated untracked `src/server/services/auth0.test.ts`, which imports missing `./auth0.ts` (`TS2307`). That untracked file was not modified; no `auth0.ts` source was present in the service path search.
- IDE rebuild and targeted IDE inspection — no result; the IDE MCP did not respond within its one-minute request window. Not counted as passes.

## Limitations and required follow-up

- Policy tests use injected lookup results; they do not prove that the deployed database role can read the owner and membership rows under tenant scoping or that production RLS policies behave as intended. Exercise key-owner deactivation, account deletion, membership removal, and membership suspension in authorized staging.
- Inventory existing ownerless workspace API keys before rollout. Reissue only through the approved owner-verification process; no production key inventory or mutation was performed here.
- No production credentials, customer records, external identity provider, live API-key request, or production deployment was used. CR-023 remains open for operational verification.
