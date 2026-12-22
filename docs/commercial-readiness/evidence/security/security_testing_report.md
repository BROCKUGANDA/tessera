# Security Testing Report

**Date:** 2026-12-22  
**Scope:** Automated tests, static checks, local API/webhook probes, production RLS verification, DSAR E2E; does not replace independent penetration testing.

## Update 2026-12-22 (this pass)

- **New test files added to `npm test` (now 74/74 PASS):**
  - `src/domain/adversarialPrivacy.test.ts` (17 tests) — privacy attack simulations: rejection/expiry/withdrawal non-leak across all non-revealed states, separate contact-share consent, stale-version/terminal replay rejection, non-participant role approval refusal, withdrawal pre/post reveal, revoked/expired/agent-revoked consent invalidation, no direct jump to revealed states, cross-tenant denial for every role/action, block/suppression/never_match overrides, private agent memory inaccessible to admins, human-only scopes/budgets/autonomy caps, MCP tool allowlist, prompt-injection neutralization, forged/replayed/stale/unsigned A2A messages, SSRF/non-HTTPS endpoints, blocked counterparty re-proposal, never_match/exclusions in matching.
  - `src/domain/secretRotation.test.ts` (3 tests) — previous-key decryption, re-encryption detection, `SESSION_SECRET` overlap for session JWTs and MFA challenges.
  - `src/domain/domain.test.ts` — new test for scheme-correct Paystack webhook verification (`verifyPaystackWebhookRequest`).
- **Real defect fixed:** Paystack webhook verification used one secret for both signature schemes. Fixed in `verifyPaystackWebhookRequest` (whsec for `Paystack-Signature`, sk for legacy `X-Paystack-Signature`, new header authoritative). Local signed-webhook E2E 15/15 PASS after fix.
- **Production least-privilege re-proof (in-network Render job):** `verify-rls.mjs` at `2026-12-22T02:14:52Z` — `tessera_app`, non-superuser, 84 tables, 74 RLS/74 policies, 51 tenant + 18 child checked × 2 orgs, `failures: []`.
- **DSAR E2E verification:** `npm run verify:dsar-e2e -- --base=http://127.0.0.1:3300` 12/12 PASS at `2026-12-22T03:09:42Z` (`evidence/operations/dsar_e2e_verification_2026-12-22.json`).
- **Secret rotation seams:** `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`, `WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS`, `SESSION_SECRET_PREVIOUS`; `scripts/reencrypt-secrets.ts` (dry-run/apply, idempotent); runbook `evidence/operations/secret_rotation_runbook.md`. Production rotation **not executed** (needs owner approval).
- **Supply-chain/secret scan:** `npm run security:scan` PASS (307 tracked files).

## Executed (earlier pass)

1. `npm run lint` (`tsc --noEmit`) — PASS.
2. `npm test` — 53/53 PASS in the earlier pass; **74/74 PASS** after this pass (see update above).
9. `npm run db:migrate` — forward-only idempotent migrations (`schema_migrations` ledger); applied `20261222_webauthn_challenges.sql` to production and verified passkey challenge persistence.
10. Production `scripts/verify-rls.mjs` after migration (`2026-12-22T00:57:17Z`): `passed:true`, 84 tables, 74 RLS/policies, 51 tenant + 18 child tables × 2 orgs, failures `[]`.
3. `npm run build` — PASS (Vite production bundle).
4. `npm run security:scan` — PASS (194 tracked files checked; public Firebase web config narrowly allowlisted; no environment files tracked, no credential patterns).
5. `npm run db:apply-rls` — PASS on local staging: 50 tenant tables + 5 public tables policies applied idempotently; no data mutations.
6. Local lifecycle purge integration — PASS: synthetic 45-day-old pending-deletion user purged with organization cascade; remaining user/org rows 0.
7. Local API smoke (port 3101, sandbox org_admin): support create 201 with SLA, list 200, sandbox deletion blocked 403, sandbox org deletion blocked 403, org export 200, privacy export 200, billing overview 200.
8. Local signed Paystack webhook integration (port 3102, controlled local secret): checkout init 201; `charge.success` settled 200; duplicate replay returned `{duplicate:true}`; `subscription.create` linked `SUB_local_test|tok_local`; renewal accepted; wrong-amount renewal rejected with `rejected:true`; billing overview active Professional with 4 invoices/transactions.
9. Live probes (pre-deploy): `/api/health` 200 DB connected/AI configured; `/api/public/status` Paystack live configured; no private data returned.

## Not executed / gaps

- Independent penetration test and DAST (CR-006).
- Production least-privilege role query/proof (CR-001).
- Load/adversarial privacy inference tests (CR-010, A2A adversarial).
- Cross-browser/authenticated E2E on live WorkOS accounts this pass.
- Backup restore drill (CR-007).

See `vulnerability_register.md` for open findings and severity deadlines.
