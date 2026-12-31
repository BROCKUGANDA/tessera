# Commercial hardening audit — 2026-12-31 (later pass)

**Scope:** commercial billing, credits, partner accounting, marketplace, refunds, commercial administration, customer billing UX, migrations/RLS, and regression gates.  
**Baseline:** commit `764f0fd` ("Add commercial business modules and operations"), then commit `296cf9a` ("fix(commercial): harden billing, credits and partner settlement"), plus the working-tree follow-ups described below.  
**Method:** code review, local PostgreSQL (`127.0.0.1:55432`, runtime role `tessera_app`), production-mode local server, HTTP/TOTP checks, browser automation, and the full automated suite. No live Paystack calls, external emails, IdP calls, or production mutations were performed.

## Verdict

**Conditional PASS for a controlled paid pilot — not a certification and not yet a production deployment.**

The launch-blocking one-off payment escalation was confirmed, fixed, and regression-tested. The credit product now actually funds metered overage instead of being a dead feature, and the commercial-admin surface now requires MFA step-up and refuses sandbox writes. Migrations apply from an empty database and tenant RLS still passes as the runtime role. The remaining conditions are live payment/provider validation, operational policy decisions, and deployment of the fixes (see §5).

## 1. Launch-blocking issues found and fixed

| ID | Finding | Fix |
|---|---|---|
| **C-01 (P0)** | **One-off credit/marketplace payment could buy a Professional subscription.** `POST /billing/checkout/verify` routed every non-seat paid reference to `activateSubscriptionFromTransaction`, which treated an unknown `planKey` (`credit` / `marketplace`) as Professional. A cheap credit pack or marketplace listing could therefore unlock Professional entitlements and then be settled again by the webhook. | Verify now dispatches by `planKey` to dedicated, idempotent credit/marketplace settlement helpers; unknown/non-subscription keys return 409; generic sandbox completion rejects non-subscription transactions; `activateSubscriptionFromTransaction` fails closed on a plan whitelist. Shared verify/webhook helpers snapshot credit terms, honor an inactive package/retired listing after payment, and post one balanced ledger event. Regression tests drive the real Express verify route and a signed webhook. |
| **C-02 (P0)** | **Credit packages were sold but credits could never be spent.** `consumeCredits` had no callers and all seeded credit-costed meters had `allow_overage=false`; UI copy told customers to purchase credits when the allowance ran out. | New atomic credit-funded overage path: when a credit-costed metric exceeds a positive plan allowance, the required credits are debited in the **same transaction** as the usage event and aggregate; insufficient credits roll back everything with `402 INSUFFICIENT_CREDITS`. `usageGate` preflights usable (unexpired) credits before route work. Release refunds reservation debits exactly once. Migration enables overage for `discovery_runs`, `mutual_intros`, `a2a_requests`, and `ai_tasks`. 12 new DB tests. |
| **C-03 (P0)** | **Release blocker: editing the applied baseline migration broke migration checksums.** The baseline file was changed to add `add_ons`; existing ledgers record the original SHA-256, so `db:migrate` would abort before the new commercial migration ran. | Restored the baseline migration byte-for-byte, kept `add_ons` in forward migration `20270101_commercial_business_modules.sql`, and changed the migration runner to record LF-canonical checksums while accepting legacy LF/CRLF ledger entries without masking real content changes. Added checksum/LF tests and `.gitattributes` for SQL migrations. |
| **C-04 (P0)** | **A sandbox `platform_admin` could write global catalog tables**, because add-ons, credit packages, currency rates, pricing rules and lifecycle campaigns are RLS `public_access`. Most commercial-admin mutations also lacked MFA step-up, so a stolen admin session could set plan prices/tax/coupons/commissions. | Every platform commercial POST/PATCH/PUT now requires `x-mfa-step-up` (6–8 digit TOTP), except non-financial health recompute which is sandbox-blocked. Sandbox platform writes are rejected with `403 SANDBOX_READ_ONLY`. Admin UI sends the header on all mutations and has a persistent MFA control with actionable errors. |
| **C-05 (P0)** | **Partner commissions could be accrued repeatedly and payouts were arbitrary.** No uniqueness on `(partner_id, invoice_id)`; manual accrual had no check. | Forward migration `20270102_commercial_integrity.sql` collapses duplicates and adds unique indexes for commissions and partner signup attribution. Automatic and manual accrual are idempotent under advisory locks/`onConflictDoNothing`; manual accrual returns 409 with the existing record. Payouts run in a transaction under a partner row lock, dedupe references, and are capped at outstanding accrued commission. |
| **C-06 (P1)** | **Refunds could exceed the paid amount and ignored the request idempotency key.** | Refund requests now reserve capacity in a transaction under an advisory lock, cap cumulative provider refunds + pending reservations at the paid amount, persist the idempotency key, return the original adjustment for a replay, and reconcile the reservation from refund webhooks instead of inserting a second adjustment. The customer-facing refund route was already restricted to platform admin + MFA. |

## 2. Additional hardening and correctness fixes

- **Money/checkout:** amount *and* currency are checked at verify/webhook/refund boundaries; settlement-currency invoice lines, discounts, tax and minimum-charge lines reconcile; inclusive tax is restated net; credit terms and renewal pricing/tax/add-on snapshots are preserved; renewal quotes read the DB add-on catalog and minimum-charge rule.
- **Payments:** defaulting a removed payment method is rejected; deleting the default clears/replaces the subscription link; provider method references are tenant-scoped so a globally unique authorization reference cannot bind to another organization's method; marketplace listings require positive prices and supported currencies.
- **Partner attribution:** self-referral is rejected; first-touch attribution prevents a second partner claiming an already-attributed workspace; signup attribution and accrual are serialized per organization.
- **Lifecycle:** campaign notifications dedupe per lifecycle episode with deterministic IDs (no daily repeat for cancelled subscriptions); `cancellation_scheduled` no longer targets already-cancelled workspaces.
- **Administration:** procurement/licensing/contract references are validated for existence and ownership; spending approvals are pending-only and self-approval is refused; status machines reject re-opening terminal financial records (409 `INVALID_STATE_TRANSITION`/race `STATE_CHANGED`); contracts activate entitlement/subscription changes atomically; URL/domain/currency/int32 bounds are validated; raw database errors are not echoed.
- **Analytics:** mixed-currency invoice, acquisition, ledger, contract and commission totals are normalized to USD cents with explicit `*UsdMinor` fields; the admin console labels and formats USD values correctly. Credit-allocation wording was corrected to **planning earmarks** (informational, not reserved spending).
- **Tenant RLS:** migration/RLS application includes `add_ons` and child/tenant tables; runtime-role verification passes across 130 tables with 2 organizations tested locally (0 failures).
- **Test hygiene:** the DB-backed test runner is serialized (`--test-concurrency=1`) because trigger-disabling cleanup in one file deadlocked parallel writers in another. This is a harness fix, not a product regression.

## 3. Customer/admin UX polish

- Org billing: the commercial sections render in browser (Overview, Credits, Payment methods, Add-ons, Procurement, Marketplace, Cancellation); Plan, Usage, Invoices and Billing profile were not individually re-clicked in this pass but share the same guarded load path and existing smoke coverage. Optional section failures no longer masquerade as empty states; checkout redirects only after a provider URL is returned; destructive actions and purchases are confirmed; allocations, members/teams, approvals and licences are reachable; forms validate minor units/dates/recipients before sending.
- Checkout: quote race is sequence-guarded, stale totals cannot be paid, quote/profile failures set visible errors, the pay button is disabled while quoting/invalid, and retries reuse an idempotency key.
- Commercial admin: persistent MFA step-up, pending-only marketplace creation with a separate approval action, mirrored workflow guards, controlled refund dialog, currency/rule/tax editing, campaign activation, procurement/licence actions, and real loading/error/empty states; all 16 commercial sections loaded in browser with no console/page errors.
- Accessibility: billing and admin nav use real links with `aria-current`; inputs are labelled; plan/channel controls expose `aria-pressed`; long IDs wrap; dialogs still need focus-trap/restore work (shared component outside this pass).

## 4. Verification evidence (local, this pass)

| Gate | Result |
|---|---|
| `npm run lint` (`tsc --noEmit`) | PASS |
| `npm run build` | PASS (client + SSR bundles) |
| `npm test` (CI mode, DB tests skipped) | **235 tests, 202 pass, 33 skipped, 0 fail** |
| Full suite with `SQL_PORT=55432 TESSERA_DB_TESTS=1` (serialized) | **235 tests, 235 pass, 0 fail, 0 skipped** (199.9s) after test-harness serialization and the refund race/timeout cases |
| Commercial DB suites (`businessModules`, `creditsConsumption`, `usageLedger`) | 20/20 PASS |
| Refund reservation race and unknown provider outcome | **2/2 PASS** (concurrent partial requests reserve capacity once; timeout stays pending and is never re-sent) |
| One-off verify tests (real Express route + signed webhook, stubbed provider verify) | PASS |
| Credit-funded overage/rollback/idempotency/concurrency/preflight tests | 12 PASS |
| Fresh DB: all 21 migrations (incl. 20270101, 20270102) + RLS apply | PASS (21 applied; 130 tables; 128 schema tables present, 0 missing; both new unique indexes present; 114 tables RLS-enabled) |
| RLS verifier as `tessera_app` | PASS, 130 tables, 79 tenant + 20 child tables checked, 0 failures |
| Local production-mode `verify-ssr --base=http://127.0.0.1:3301` | PASS, 58 checks, 0 failures |
| Local `smoke:prod` | PASS, 7/7 |
| Local `smoke-views --prod` | PASS, 1469 checks, 0 failures (after restoring the synthetic demo tenant between suites) |
| `verify:commercial` sandbox E2E | PASS (sandbox checkout → invoice reference → cancel/resume) |
| Real HTTP admin checks (seeded MFA platform admin, server on 3303) | PASS 5/5: overview 200; no step-up 403 `MFA_STEP_UP_REQUIRED`; valid TOTP 201; sandbox write 403 `SANDBOX_READ_ONLY`; self-approval 403 `SELF_APPROVAL_FORBIDDEN`; temporary rows cleaned up |
| Browser (agent-browser, local production server, runtime DB role) | Org billing sections, checkout, all 16 commercial admin sections rendered; MFA step-up control present; no page/console errors |
| Independent security re-verification (read-only) | **No remaining confirmed launch blocker** in reviewed code; addendum in [SECURITY_REVIEW_2026-12-31.md](./SECURITY_REVIEW_2026-12-31.md). 34/35 non-GET `/platform/commercial/*` handlers use step-up; only non-financial health recompute does not, and it is sandbox-blocked. 0 handlers lack a sandbox guard. SEC-01 fix and P0 tests inspected; refund cap logic reviewed with low residuals noted. |
| `npm audit --audit-level=high` | 0 high/critical findings (also 0 production-only) |
| `npm run security:scan` | PASS (419 files; includes new test/doc files) |

## 5. Residual risks and launch conditions

These are **not** all fixed; they are either external verification or explicit product/operational decisions:

1. **Live Paystack verification is still required** before taking real money: initialize/verify/webhook/refund timing, partial refunds, disputes, and provider-side dashboard settings. Tests stub provider verification; no live charge was made.
2. **MFA enrolment is mandatory for platform commercial writes.** All platform admins must enrol an authenticator; the console surfaces `MFA_REQUIRED`/`MFA_STEP_UP_REQUIRED`. Org-side procurement approvals still use org-admin auth without a second factor (the org UI has no MFA field); decide whether to require step-up there.
3. **Credit allocations are planning earmarks, not enforced budgets.** Credits are debited from the shared workspace wallet; per-user/team allocations are informational and labelled as such. If enforced allocations are a sold promise, a separate implementation is required. **Superseded 2026-12-31:** allocations are now enforced as member/team budgets; see [CREDIT_BUDGET_ENFORCEMENT_2026-12-31.md](./CREDIT_BUDGET_ENFORCEMENT_2026-12-31.md) and migration `20270108_credit_allocation_enforcement.sql`.
4. **Marketplace fulfilment is not automated.** Orders/purchases and statuses are recorded; no licence/entitlement provisioning consumer exists. Document manual fulfilment or add a fulfillment integration before selling marketplace items as instantly delivered. **Superseded 2026-12-31:** listings now choose manual fulfilment or automatic grant of a known plan feature at verified settlement; see [MARKETPLACE_FULFILMENT_2026-12-31.md](./MARKETPLACE_FULFILMENT_2026-12-31.md). Third-party connector delivery without an adapter remains manual.
5. **Refund/commerce policy decisions remain:** a partial provider refund still voids the invoice and can revoke the subscription; lost disputes need a credit-note/reconciliation workflow; legacy subscriptions without a billing snapshot validate renewals against current tax/country configuration; provider-outcome-unknown refund reservations need finance reconciliation.
6. **Audit scoping:** tenant-targeted admin events now log to the customer organization, but global catalog/config events and the `auditMutationMiddleware` backstop still log under the operator's organization. Add a platform audit scope if required for enterprise evidence.
7. **Concurrency/constraint residuals:** referral-code, PO-number and custom-domain uniqueness are application-level pre-checks only (no DB unique indexes); external https `actionUrl` links remain permitted (admin-controlled phishing hardening); health recompute is sandbox-blocked but does not require step-up; the shared `Dialog` lacks focus trap/restore. **Partially superseded 2026-12-31:** normalized unique indexes now enforce PO numbers per organisation, non-empty custom domains and referral codes at the database boundary; see [COMMERCIAL_BUSINESS_KEYS_2026-12-31.md](./COMMERCIAL_BUSINESS_KEYS_2026-12-31.md). Route-level 409 mapping, external-link UX, health step-up and dialog focus handling remain open.
8. **Operational/deployment:** the fixes are in the working tree/commit `296cf9a` (some follow-ups uncommitted at report time). Deploy only after committing, letting Render pre-deploy apply `20270102`, confirming the migration ledger is clean, and re-running live smoke/RLS. GitHub Actions was previously blocked by the repository account billing lock; local CI-equivalent gates pass.
9. **Secrets:** ignored local `.env`/`.env.render` files contain provider credentials; they are not tracked, and the secret scan passes. Keep them out of commits/backups/screenshares and rotate any credential that may have been shared. No provider calls were made during this pass.
10. **External assurance:** independent penetration test, SOC 2 evidence, offsite DR restore, live IdP/SCIM directory and external webhook deliveries remain external validation items.

## 6. Final gate outputs

- **Final DB-backed suite** (after the refund race/timeout cases; `SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`, serialized): **235 tests — 235 pass, 0 fail, 0 skipped** (199.9s).
- **Final CI-mode suite** (after the same cases; `npm test`, DB tests skipped): **235 tests — 202 pass, 33 skipped, 0 fail** (61.1s); the DB-gated suites skip cleanly without Postgres. TypeScript lint and the client/SSR build also pass on this tree.
- **Final tree state at report time:** HEAD `296cf9a` (also `origin/main`), plus follow-ups: refund/invoicing cap+idempotency (`billing.ts`, `invoicing.ts`, `businessModules.db.test.ts`) including concurrent-refund and provider-timeout regression cases, analytics label/formatting fix (`CommercialAdminPage.tsx`), test-runner serialization (`package.json`), and documentation updates (`README.md`, audit notes/report). The new migration/checksum/test files and previous commercial fixes are in `296cf9a`.
- **Production deployment:** not performed by this pass. Confirm the Render deploy includes `296cf9a` plus the follow-ups and that pre-deploy applies `20270102` before announcing paid availability.

## 7. Recommended release sequence

1. Review and commit the remaining working-tree changes, including `scripts/migrations/20270102_commercial_integrity.sql`, `scripts/migration-checksum.mjs`, `.gitattributes`, tests, and this report.
2. Apply migration `20270102` to staging; confirm duplicate-cleanup output and unique indexes; run `db:verify-rls` as `tessera_app`.
3. In staging, enrol a real platform-admin authenticator and run the HTTP MFA/sandbox checks; run the live Paystack sandbox/test-mode checkout, webhook, refund and replay paths.
4. Run `verify:ssr`, `smoke:prod`, `smoke-views --prod`, `verify:commercial` against staging; inspect logs for 5xx/SQL errors.
5. Deploy to production with a backup/snapshot; confirm `/api/health`, public status, admin MFA enforcement, and a low-risk catalogue mutation with step-up.
6. Only then open self-serve paid checkout broadly. Until live money movement is verified, keep paid acquisition behind a controlled pilot/manual finance reconciliation.
