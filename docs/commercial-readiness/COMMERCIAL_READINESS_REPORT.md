# Tessera — Commercial Readiness Executive Report

**Date:** 2026-12-22. **Latest code deploy:** `a8a0804291…` (`dep-dcksmvp42hec739117ng`, live `2026-12-22T01:00:33Z`; supersedes `dep-dcksd7c9v7es739kht9g` at `46ec540`). **Status:** production hardened; governed external and commercial evidence gates remain. No certification, independent pen-test pass, or unrestricted enterprise GA claim.

## Verified in this pass

- **Production RLS full child-table closure:** migrations applied. RLS now enabled/policies on **74 tables**: 51 tenant tables + **18 parent-join child tables** + 5 public tables. Production verify with `tessera_app` at `2026-12-22T00:57:17Z` (after the `webauthn_challenges` migration): `passed:true`, `superuser:false`, `bypassRls:false`, `createRole:false`, 84 tables, 74 RLS enabled / 74 policies, 51 tenant + 18 child tables checked across 2 organizations, failures `[]`.
  - Documented non-tenant exceptions: `organizations`, `users`, `user_profiles`, `notification_preferences`, `expertise_records`, `skills`, `a2a_nonces`, `service_health_samples` (root/identity/user-global/static/global-ops), plus `webauthn_challenges` (global pre-auth challenge store) and the migration ledger `schema_migrations`; all application-filtered and never exposed through a tenant API.
- **Passkey challenge store fix + forward-only migration runner (2026-12-22, commit `a8a0804`):** production logs showed `Passkey challenge store write failed: Failed query: insert into "webauthn_challenges"` because the deployed passkey code required `webauthn_challenges` but the table did not exist in production. Added `scripts/migrations/20261222_webauthn_challenges.sql`, an idempotent `scripts/migrate.mjs` runner with a `schema_migrations` ledger, wired it into `scripts/db-pre-deploy.mjs` ahead of RLS (`npm run db:migrate` also available), applied it to production under a temporary audited IP allowlist entry that was cleared afterwards (`ipAllowList=[]`), verified `POST /api/v1/auth/passkeys/options` → 200 and the challenge row persisted, and confirmed local/production schemas now match exactly (84 tables, zero column drift). Stray tracked files `tb.txt`/`tp.json` removed.
- **Provider PITR restore verified:** Render recovery status `AVAILABLE` (`startsAt 2026-12-19T05:03:58Z`); restored `restoreTime 2026-12-22T00:12:30Z` into isolated DB `dpg-dcks5rm1egvs73bk2l10-a` at `00:23:10Z`, observed available `00:26:38Z` (~3m28s). 80/80 tables (pre-migration) and key counts matched; only post-snapshot `webhook_events` smoke inserts differed (prod 9 vs snapshot 4). Pending migration/child-RLS verification passed on the isolated instance at `00:28:40Z`; recovery DB deleted (`HTTP 204`) and temporary production DB IP allowlist cleared (`ipAllowList=[]`). Cross-region/offsite copy remains unverified.
- **Paystack/refunds/disputes/tax support:** webhook verifier now accepts current timestamped `Paystack-Signature` (HMAC-SHA512 over `${t}.${rawBody}`, 300s replay window) and legacy `X-Paystack-Signature`. Refund and dispute events populate new `billing_adjustments` ledger; processed refunds/adverse dispute resolutions mark transactions refunded and invoices void with audit/security events. `finance:export` outputs invoices/payments/adjustments plus tax ID/country for finance.
- **Finance production runs:** reconciliation `2026-12-22T00:32:11Z`: localRows 0, remoteRows 10 (all `abandoned`), localSettled 0, remoteSettled 0, matched 0, adjustments `[]`, mismatches `[]`, `reconciled:true`. Export summary `00:32:24Z`: 0 live rows (demo excluded). No settled revenue exists yet.
- **SLO baseline instrumentation:** `ENABLE_SLO_SAMPLES=true`; health monitor persists healthy/latency samples; first samples `2026-12-22T00:34:11Z`, `00:35:01Z` (2/2 healthy, 2ms). `npm run slo:report` reports UTC availability and `baselineComplete`; 30-day window completes **2027-01-21**.
- **Auth/provider finding:** WorkOS API reachable (200), authorize endpoint returns live Google OAuth URL, invalid password 401. Live Magic Auth attempt for owner `otemaach@gmail.com` failed HTTP 400: `authentication_method_not_allowed — Magic Auth is disabled`. WorkOS has 0 users / 1 test organization; no fake user was created. Owner must enable Magic Auth or password sign-up/email verification in WorkOS and complete first sign-in.
- **Deployment smoke:** post-deploy `/api/health` 200/connected; `smoke:prod` 7/7 at `2026-12-22T00:34:37Z`; Render logs clean; health check path `/api/health`.
- **Local quality:** `npm run lint` PASS; `npm test` **74/74 PASS** (incl. `adversarialPrivacy.test.ts` 17 tests, `secretRotation.test.ts` 3 tests, Paystack scheme-aware webhook test); `npm run build` PASS; `npm run security:scan` PASS.
- **Additional independent verification 2026-12-22 (02:12–03:10 UTC, deploy `d97215a` live 01:32:54Z):**
  - `verify-rls.mjs` re-run as in-network Render job `job-dcktq2ifngtc739bfe1g` at `02:14:52Z`: `tessera_app`, `superuser:false`, `bypassRls:false`, `createRole:false`, 84 tables, 74 RLS/74 policies, 51 tenant + 18 child × 2 orgs, `passed:true`, `failures:[]`.
  - **Paystack webhook verification defect fixed:** single-secret verification could not validate both signature schemes; new `verifyPaystackWebhookRequest()` uses `whsec_` for `Paystack-Signature` and `sk_` for legacy `X-Paystack-Signature` (new header authoritative). Local signed-webhook E2E 15/15 PASS. Live account still has 0 settled transactions (10 abandoned) — CR-003/CR-020 remain open.
  - **DSAR E2E verified:** `scripts/verify-dsar-e2e.ts` 12/12 PASS (`03:09:42Z`), output in `evidence/operations/dsar_e2e_verification_2026-12-22.json`.
  - **Secret-rotation seams + runbook:** `*_PREVIOUS` key overlap for MFA/webhook encryption and session JWTs, `scripts/reencrypt-secrets.ts`, `evidence/operations/secret_rotation_runbook.md`; production rotation not executed (owner approval required).
  - **Jurisdiction applicability matrix:** `evidence/privacy-ai/jurisdiction_applicability_matrix.md` (Uganda PDPO/DPPA Cap. 97 registration & breach, EU/UK GDPR, EU AI Act timeline, US state laws, controller/processor roles per activity; counsel review required).

## Outstanding blockers

| ID | Status | Remaining evidence |
|---|---|---|
| CR-001 production least-privilege / RLS | **Closed with evidence** | 74 RLS tables (51 tenant + 18 child + 5 public) verified; 8 non-tenant/global tables documented exception (CR-013 note) |
| CR-003 live Paystack money flow | **Mitigated in code; live evidence open** | Real paid checkout + webhook `charge.success` + subscription/renewal/cancel; live account has only 10 abandoned attempts, 0 settled |
| CR-005 WorkOS webhook reconciliation | Open P1 | Reconcile user/session lifecycle events; live event fixture |
| CR-006 independent pen test | **Open P0 for enterprise GA** | External scoped test, critical/high remediation, retest |
| CR-007 backup/DR | **Partially closed** | Logical restore + provider PITR verified (~3m28s); offsite/cross-region restore and provider retention contract evidence pending |
| CR-008 SLO/alerting | **Partially closed** | Health checks, owner failure alerts, health monitor, smoke 7/7, persisted samples active; 30-day baseline ends 2027-01-21; email-only on-call, no pager/24×7 |
| CR-009 legal review | Open | Qualified counsel review of ToS/Privacy/DPA/MSA/SLA/AUP/pilot + jurisdiction matrix |
| CR-010 non-member import attestation | Open | Productized attestation/minimization + legal review |
| CR-011 AI governance | Open | Provider DPA/retention verification, evaluation dataset/release log |
| CR-013 child-table RLS | **Closed for 18 parent-scoped child tables** | 8 global/identity/ops tables remain application-filtered with documented rationale |
| CR-014 refunds/disputes/tax | **Partial** | Ledger/webhook/export implemented + tested; live paid flow + tax rates/filings and payout statement import remain finance/legal |
| CR-018 GitHub Actions billing lock | Open external | Hosted CI jobs fail before steps; local checks pass; Render auto-deploy working |
| CR-019 live auth verification | Open evidence | **Magic Auth disabled in WorkOS**; enable auth methods and complete real owner/customer sign-up/verification/passkey/MFA/SSO/SCIM |

## Gate summary

- **Gate A — Controlled commercial pilot: CONDITIONAL PASS.** Production RLS/child policies, provider PITR restore, cryptography config, monitoring/email alerts, support ownership and live smoke are in place. Remaining: WorkOS auth method enablement + real owner verification, signed pilot/legal docs, offsite/cross-region backup, final on-call sign-off and limitation disclosure.
- **Gate B — Paid commercial release: BLOCKED ON EVIDENCE.** Requires live paid Paystack transaction + recurring/renewal/cancel + refund/dispute flow, final legal contracts, support/on-call sign-off, completed 30-day SLO baseline (ends 2027-01-21), and confirmed tax/payout processes.
- **Gate C — Enterprise general availability: BLOCKED.** Requires independent pen test/retest, SOC 2/ISO examination, offsite/cross-region DR, live SSO/SCIM with customer IdP, remainder identity/global RLS review, procurement/security pack, legal/privacy approvals and repaired hosted CI.

**Do not claim paid GA or enterprise readiness until external evidence above is actually obtained.**
