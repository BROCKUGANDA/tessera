# R4 Full-Stack Audit — SSR/CSR, Billing, Auth, and Production Operations

**Date:** 2026-12-31  
**Baseline deployed:** `da7c93e`; final audit deploy `c608c98` (Render `tessera`, Frankfurt, deploy `dep-dcqrvgr7oqqc7398i55g`, `https://tessera.aiazimara.com`)  
**Audit scope:** public SSR/CSR surface, auth/session, RBAC/tenant isolation, billing, introductions/consent, discovery/matching, agents/A2A/MCP/webhooks, workspace/org/platform features, operations/deploy.

## Gate results

| Gate | Result | Evidence |
|---|---|---|
| `npm run lint` (`tsc --noEmit`) | PASS | 0 diagnostics |
| `npm run security:scan` | PASS | 388 files scanned |
| `npm test` (CI mode, no DB) | PASS | 155 pass, 12 skipped, 0 fail |
| `SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test` | PASS | 169 pass, 0 fail, 0 skipped |
| `npm run build` | PASS | `dist/client/index.html` + `dist/server/entry-server.js` |
| Local `verify-ssr` (port 3301) | PASS | 46 checks, 0 failures |
| Local `smoke-views --prod` | PASS | 1469 checks, 0 failures |
| Local `smoke-prod` | PASS | 7/7 checks |
| Local `verify-dsar-e2e` | PASS | 12/12 steps |
| Local `verify-commercial-e2e` | PASS | sandbox checkout/invoice reference returned |
| Local `verify-rls` (`tessera_app` runtime role, owner baseline) | PASS | 129 tables, 0 failures |
| Production `verify-ssr` | PASS | 47 checks, 0 failures |
| Production `smoke:prod` | PASS | health, status, OpenAPI, webhook/SCIM/platform auth, headers |
| Production `smoke-views --prod` | PASS | 1192 checks, 0 failures |
| Production `verify-rls` | PASS | 129 tables, 0 failures (admin baseline: table owner `portfolio`; runtime: `tessera_app`) |
| Final Render deploy `c608c98` | PASS | `dep-dcqrvgr7oqqc7398i55g`; pre-deploy migrations/RLS passed; production logs free of rate-limit/webhook SQL errors |

## Critical production findings fixed

1. **Render build used Bun with a stale `bun.lock`.** The service built with `bun install --frozen-lockfile && bun run build`, which failed on `@types/pdfkit` lock drift. Fixed by aligning the Render service with `render.yaml`: `npm ci --legacy-peer-deps --include=dev && npm run build`, `npm start`, and `preDeployCommand: node scripts/db-pre-deploy.mjs`. Added `scripts/build.mjs` to force `NODE_ENV=production` for both client and SSR builds (React automatic JSX runtime).
2. **Production database was missing migrations and RLS.** Live logs showed `consume_rate_limit_bucket(...) does not exist` and failing `webhook_retry_queue` queries because Render had no pre-deploy command. Enabled pre-deploy, applied all 18 migrations, and applied RLS to 79 tenant + 20 child + 14 public tables.
3. **Production `APP_DB_USER` was missing; admin and runtime credentials were the same role.** Added `APP_DB_USER`, created least-privilege `tessera_app` (`rolsuper=false`, `rolbypassrls=false`, `rolcreaterole=false`), moved runtime `SQL_USER`/`SQL_PASSWORD` to `tessera_app`, and kept `portfolio` as the pre-deploy admin baseline. Production `verify-rls` now passes.
4. **Dead self-hosted deploy workflow.** Removed `.github/workflows/deploy.yml` (targeted an unavailable runner and left Deploy runs queued). Production deploys through Render auto-deploy on `main`.
5. **SSR root route bypassed by static `index.html`.** Disabled `express.static` index serving so `/` reaches the SSR wildcard handler; production `/` now returns non-empty server-rendered markup.
6. **Promo exhaustion could roll back a paid settlement (`R3-C-13`).** `activateSubscriptionFromTransaction` now grants the paid entitlement, records the redemption, and logs over-redemption instead of throwing after capture.
7. **Salon/referral APIs were not consistently plan-gated (`R3-C-09`).** All salon event routes, referral list, and endorsement mutations now enforce `curatedSalonsReferrals` (Network+).
8. **CI DB coupling.** The MFA passkey step-up test now skips unless `TESSERA_DB_TESTS=1`; CI mode passes without Postgres.
9. **RLS verifier baseline assumption.** `scripts/verify-rls.mjs` now accepts a superuser, `BYPASSRLS`, or table-owner admin connection for baseline counts, matching Render's actual `portfolio` admin role while still testing the `tessera_app` runtime role.

## Feature matrix re-baseline

The 80-item V2 feature matrix in `.sisyphus/audit/r3-feature-matrix.md` was re-baselined against the current tree and gates. No core feature FAIL remains in the current gate set. Module status:

| Module | Items | Current status |
|---|---|---|
| A — Paystack billing & checkout | 14 | PASS; C-09/C-13 fixed in this audit |
| B — Authentication, invitations, account flows | 10 | Functional PASS; B1/B2/B4/B5/B7 are stale Firebase labels/docs, not runtime failures |
| C — Connector workflows, imports & exports | 9 | PASS |
| D — SSO, domain verification & SCIM | 7 | PASS for SAML ACS/metadata, OAuth callback, domain TXT verification, SCIM; `enforceForDomain` remains config-only for password login |
| E — Compliance, governance & trust | 7 | PASS |
| F — Developer platform | 6 | PASS; mutation audit middleware added for F-12 |
| G — Productivity, command palette & collaboration | 10 | PASS; WebAuthn passkey client added for G-03 |
| H — Network, salons, referrals & AI concierge | 10 | PASS; salons/referrals now plan-gated |
| I — Public site, status & platform ops | 7 | PASS; SSR/CSR verified |

## Stream notes

- **Public SSR/CSR:** all 19 `PUBLIC_ROUTES` server-render; `/auth/*`, `/app/*`, `/org/*`, `/platform/*`, `/checkout` remain CSR shells. Security headers and cache policy verified by `smoke-views` and `verify-ssr`.
- **Auth/session:** Guest/Connector/Host signup provisioning verified by `localAuth.signup.test.ts`; email verification gates sign-in; MFA/passkey step-up tests pass; logout revokes sessions; external participants are confined.
- **RBAC/tenant isolation:** `/api/v1/org` and `/api/v1/platform` middleware; guarded extension admin endpoints; billing access limited to org admins, platform admins, and personal-workspace owners; RLS proof passes locally and in production.
- **Billing/money:** quote/proration, checkout, webhook idempotency, renewal/cancel/resume, credits, invoices, reconciliation tests pass; commercial sandbox E2E passes.
- **Introductions/consent:** 18-state machine, participant-only actions, consent revocation, version-lock, and concurrency tests pass.
- **Discovery/matching:** block/suppression queries are actor-scoped; adversarial privacy tests pass.
- **Agents/A2A/MCP/webhooks:** monthly budget atomic gate, org-scoped agent lookup, server-verified human step-up (E-08), SAML/OAuth callback routes (F-11), mutation audit middleware (F-12), outbox/retry tests pass.
- **Workspace/org/platform:** `smoke-views` covers all app/org/platform views and APIs; local 1469 checks and production 1192 checks pass.
- **Operations/deploy:** production health/status/OpenAPI/security headers pass; Render pre-deploy migrations/RLS pass; production logs show no rate-limit or webhook retry SQL errors after deploy.

## Residual / external items

- **GitHub Actions billing lock:** CI workflow runs fail at startup with "account is locked due to a billing issue" on GitHub; this is an external account condition, not a code failure. Local CI-equivalent gates pass.
- **B1/B2/B4/B5/B7 and WorkOS/Firebase documentation drift:** code is first-party email/password + passkey + SAML/OAuth; stale labels remain documentation-only.
- **External-only verification:** live Paystack money movement, external IdP/SCIM directory, offsite DR restore, independent penetration test, and SOC 2 evidence are not claimed by this audit.
- **Password login `enforceForDomain`:** SAML ACS enforces IdP config/JIT/default role; domain-enforced password-login routing is not implemented.
