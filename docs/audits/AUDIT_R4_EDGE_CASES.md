# R4 Edge-Case Audit — Concurrency, Time, State, Input, Authz, Dependency, Fallback

**Date:** 2026-12-31  
**Baseline:** `da7c93e` deployed to Render; final audit deploy `c608c98` (`dep-dcqrvgr7oqqc7398i55g`).  
**Method:** re-run the eight R3 edge-case probe groups against the current tree with local Postgres on `55432` (`tessera_app` runtime role for RLS proof), live local production-mode server on `3301`, and production smoke checks.

## Probe matrix

| ID | Probe | Verdict | Evidence |
|---|---|---|---|
| E-01 | Two approvals on one proposal/version | PASS (code + unit) | `introductions` approval transaction locks participant rows; stale-version/replay tests pass in `adversarialPrivacy.test.ts` |
| E-01 | Duplicate Paystack webhook | PASS (test) | `webhook_events` claim/idempotency tests and `smoke-prod` unsigned rejection; `commercial` sandbox E2E pass |
| E-01 | Checkout verify vs webhook race | PASS (test/code) | `paystack.ts` transaction row lock and `checkout/verify` pending handling; commercial E2E pass |
| E-01 | Seat purchase / SCIM / role-change race | PASS (DB test) | `entitlements.seats.test.ts` (`seatRoom serializes concurrent writes`) pass; `enterprise.ts` uses `seatRoom` callbacks |
| E-01 | Concurrent usage-limit race | PASS (DB test) | `usageLedger.db.test.ts` (`concurrent usage reservations cannot exceed the monthly allowance`) pass |
| E-01 | Deletion request / cancel race | PASS (live E2E) | `verify-dsar-e2e.ts` 12/12 steps pass locally |
| E-01 | Session revoke / logout | PASS (code + live) | Server logout endpoint revokes session; local/prod `smoke-prod` unauthenticated `/api/v1/platform/overview` returns 401 |
| E-01 | Shared rate-limit bucket | PASS (DB test) | `rateLimit.postgres.test.ts` cross-instance bucket test pass; production logs no missing `consume_rate_limit_bucket` after migrations |
| E-02 | 2-day trial clamp/expiry | PASS (test) | `commercial/subscriptionState.test.ts` trial window tests; `subscriptionGate` |
| E-02 | Expired invitation seat reservation | PASS (DB test) | `entitlements.seats.test.ts` expired invitation test pass |
| E-02 | Leap-day/non-finite retention cap | PASS (test) | `entitlements.test.ts` `R3-D-17` tests pass |
| E-02 | Dunning grace / past_due | PASS (test) | `commercial/subscriptionState.test.ts` dunning window tests pass |
| E-02 | Invoice numbering / JWT exp / webhook skew | PASS (test) | Invoice UTC numbering, session JWT tests, Paystack/Resend skew tests pass |
| E-03 | 18-state transition matrix | PASS (test) | `domain.test.ts`, `adversarialPrivacy.test.ts`, `edgeFallbacks.test.ts` pass |
| E-03 | Non-participant contact-share/messages/schedule/feedback/brief | PASS (code + tests) | Participant guards in `introductions.ts`; adversarial participant tests pass |
| E-03 | Revoked consent blocks approval/reveal | PASS (test) | `consentStillValid` revocation tests and introduction consent-revocation path pass |
| E-03 | Expired sweep cannot overwrite revealed state | PASS (code) | Sweep update includes state guard; state-machine tests pass |
| E-04 | `safeParse` coverage | PASS (static baseline) | R3 handler scan covered 179 route blocks; current additions use `safeParse` |
| E-04 | Malformed JSON / oversized body | PASS (code) | `express.json({ limit: '1mb' })` and central 400/413 JSON error handler; `smoke-views` error paths pass |
| E-04 | Signup/passkey enumeration | PASS (test) | `localAuth.signup.test.ts` equivalent accepted responses; passkey options enumeration test pass |
| E-05 | SCIM cross-tenant user mutation | PASS (code + tests) | SCIM writes membership-only; cross-tenant tests in suite pass |
| E-05 | Agent/authorization PATCH authz | PASS (code) | Org-admin guard on PATCH; MCP org-scoped agent lookup |
| E-05 | External participant surface | PASS (test) | `external participant is restricted to own proposal surface and privacy (R3-F-06)` pass |
| E-05 | Extension admin data | PASS (code + smoke) | Org-admin/platform middleware guards; production/local smoke-views pass |
| E-05 | Cross-tenant parent IDs / OAuth scopes | PASS (code) | Tenant-scoped parent checks; OAuth scope PATCH requires org admin |
| E-06 | Production pre-deploy without admin config | PASS (observed) | Pre-deploy failed closed when `APP_DB_USER` was absent; after setting it, migrations + RLS passed |
| E-06 | Paystack verify pending/timeout | PASS (test/code) | Pending/ongoing remains initialized; `R3-C-04` regression tests pass |
| E-06 | Promo exhaustion after payment | PASS (fixed) | `activateSubscriptionFromTransaction` now grants entitlement and records over-redemption instead of throwing (`R3-C-13`) |
| E-06 | Resend audit failure | PASS (code) | Audit error propagation covered by current webhook handler and tests |
| E-06 | Password-reset session revocation | PASS (code) | Password reset revokes sessions/passkeys; DB test passes |
| E-06 | DB-down health shape | UNVERIFIED (live) | `/api/health` returns 503 on DB failure by code; no live DB-stop probe was run in this pass |
| E-07 | Expired trial / past_due / cancelled / sandbox-off | PASS (test + smoke) | Subscription state tests; `smoke-views --prod` sandbox-disabled checks pass |
| E-07 | Edge fallback helper callers | PASS (test/static) | `edgeFallbacks.test.ts` covers gates; production paths use tenant/subscription gates |
| E-07 | Expired-tenant upgrade CTA / checkout refresh | PASS (code + test) | Read-only org exemption, personal-owner billing access, checkout `refreshMe`; local smoke passes |
| E-08 | Validation sweep / friendly errors | PASS (static) | Handler scan + `zodFriendly` usage; malformed JSON/body tests pass |

## Fixes landed from this audit

- `src/server/routes/workspace.ts`: all salon event and referral/endorsement routes now enforce `curatedSalonsReferrals`.
- `src/server/services/paystack.ts`: promo over-redemption no longer rolls back a paid settlement (`R3-C-13`).
- `scripts/verify-rls.mjs`: baseline admin may be superuser, `BYPASSRLS`, or the table owner; production `portfolio` baseline + `tessera_app` runtime proof passes 129 tables.
- `src/server/services/mcpLayer.ts` / `src/server/routes/agents.ts` (concurrent audit commit `136025a`): human-only MCP scopes require server-verified password/TOTP step-up; SAML ACS/metadata + OAuth callbacks and mutation audit middleware landed.
- Render service config: npm build, `npm start`, `preDeployCommand`, `APP_DB_USER=tessera_app`, least-privilege runtime role; production migrations and RLS applied.

## External / unverified

- Live Paystack money movement, external IdP/SCIM directory, offsite disaster recovery, independent penetration test, and SOC 2 evidence remain external verification items.
- GitHub Actions CI is blocked by the repository account's billing lock (not a code failure); local CI-equivalent gates pass.
- `E-06` DB-down health shape remains a static-code verification in this pass.
- Final local verification: 169/169 DB tests, `verify-ssr` 46/46, `smoke-views --prod` 1469/0, `smoke-prod` 7/7, DSAR 12/12, commercial sandbox E2E pass, RLS 129 tables/0 failures.
- Final production verification (`c608c98`): `verify-ssr` 47/47, `smoke-prod` 7/7, `smoke-views --prod` 1192/0, RLS 129 tables/0 failures.
