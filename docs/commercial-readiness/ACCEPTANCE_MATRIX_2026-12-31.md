# Tessera — Commercialisation acceptance matrix (2026-12-31)

**Scope:** every condition of the approved commercialisation plan (WP0 baseline → financial correctness → subscription/payment lifecycle → usage/credits/budgets/fulfilment → billing/admin surfaces + Revenue Intelligence → release gates), mapped to implementation evidence, automated verification, and an honest status. Companion to the [readiness scorecard](./COMMERCIAL_READINESS_SCORECARD.md) (2026-12-22; its scores and gate dispositions are **not** recalculated here).

**Master rule:** no fake billing, simulated purchases, hardcoded entitlements, or front-end-only entitlements. Every commercial action below is backed by validated business rules and persistent database records; demo/sandbox rows are isolated (`is_demo`) and never counted as revenue.

**Status key**

- **Verified (in-repo)** — implemented and covered by automated tests that pass in the local serialized suite.
- **Partial** — implemented in part, or verified only in sandbox/local conditions; remaining evidence is named.
- **External blocker** — cannot be completed in-repo (live provider certification, credentials, legal/accounting sign-off, independent assurance). Not claimed as done.

**Baseline evidence (2026-12-31):** HEAD `f260c22` (+ concurrent `460b666`); full serialized suite **275/275 pass, 0 skipped** on local PostgreSQL (direct host endpoint, `TESSERA_DB_TESTS=1`); `lint`, `build`, and `security:scan` pass; 41 migrations recorded, 139 public tables. Widget-level detail lives in `docs/audits/*2026-12-31.md`. External blockers are concentrated in rows F15 (accountant sign-off), S5 (live Paystack certification), and R4 (live statement reconciliation), plus the carried-forward Gate B/C items below — everything else is Verified or Partial with the remaining evidence named in-row.

## WP0 — Baseline and migration discipline

| # | Plan condition | Implementation evidence | Automated verification | Status |
|---|---|---|---|---|
| 0.1 | Forward-only migrations with checksum ledger; no editing applied migrations | `scripts/migrate.mjs`, `scripts/migrations/` (41 applied locally) | `scripts/migration-baseline.test.mjs` (schema↔migration coverage + checksum rules) | Verified (in-repo) |
| 0.2 | Tenant isolation via RLS; least-privilege runtime role; platform reads explicitly scoped | `scripts/apply-rls.mjs` (87 tenant tables locally), `src/db/tenant.ts`, platform-read table set | RLS tests in suite; **fresh-database re-proof 2026-12-31**: from-scratch migrations + HEAD apply-rls/verify-rls as a least-privilege role — 142 tables, 123 RLS-enabled, 124 policies, 87 tenant + 20 child checked, `passed:true` (see [RLS_REPROOF_LOCAL_2026-12-31.md](../audits/RLS_REPROOF_LOCAL_2026-12-31.md)); production proof dated 2026-12-22 in [scorecard](./COMMERCIAL_READINESS_SCORECARD.md) | Partial — local fresh-DB posture fully re-proven incl. post-2026-12-22 tables; production re-proof after migrations `20270121`–`20270125` remains an external operational step |
| 0.3 | Local quality gates (lint/build/tests/secret scan) | `package.json` scripts | All four pass at baseline above | Verified (in-repo) |

## Financial correctness

| # | Plan condition | Implementation evidence | Automated verification | Status |
|---|---|---|---|---|
| F1 | Atomic, balanced ledger posting; no partial money writes | `postLedgerEvent` with caller transactions + advisory locking (`ledger.ts`) | `financialCorrections.db.test.ts` | Verified (in-repo) |
| F2 | Issued invoices/credit notes immutable; corrections via credit notes only | DB immutability triggers; `invoicing.ts` | `financialCorrections.db.test.ts` (source-idempotent, cumulative-capped) | Verified (in-repo) |
| F3 | Customers can see issued credit notes | Customer billing surface (`8005dba`) | `financialCorrections.db.test.ts` | Verified (in-repo) |
| F4 | Partial refund/dispute credits proportionally and preserves service; full recovery revokes access | `billingCorrections.ts` paths (`5cb2d20`, `94b5cff`) | `financialCorrections.db.test.ts` (partial vs full convergence on replay) | Verified (in-repo) |
| F5 | Admin refund retries are idempotent (explicit keys, single provider call) | Admin refund path (`4255c31`) | `businessModules.db.test.ts` (refund idempotency + concurrency reservation) | Verified (in-repo) |
| F6 | Unknown provider refund outcomes resolve via two-person MFA finance queue; requester ≠ approver | `financeResolutionRequests` flow (`84ce9fb`) | `financialCorrections.db.test.ts` (approver separation) | Verified (in-repo) |
| F7 | Provider fees captured from verified evidence at settlement; unknown fees stay unknown (never zero) | `providerFees.ts`; capture at subscription checkout, credit packs, marketplace, seats, auto top-ups (`cb84188`…`787b225`) | `subscriptionFees.db.test.ts`, `autoTopup.db.test.ts`, `businessModules.db.test.ts`; test-mode fee-field presence recorded by harness cell S5-13 (`scripts/paystack-certify.mjs`) | Verified (in-repo); live `fees` field semantics across verify/webhook/charge_authorization still to confirm in WP2 |
| F8 | DB-level uniqueness for PO numbers, custom domains, referral codes | Migration + constraints (`cff1600`) | `commercialUniqueKeys.db.test.ts` | Verified (in-repo) |
| F9 | Straight-line subscription revenue recognition over the paid service period | `revenueRecognition.ts`, lifecycle release (`cb3eb4a`) | `recognitionSettlement.db.test.ts` | Verified (in-repo) |
| F10 | Credit notes settle tax → unearned deferred → earned revenue; schedule adjusted atomically; replay-safe | Allocation columns + settlement (`f1c9524`, migrations `20270118/19`) | `recognitionSettlement.db.test.ts` | Verified (in-repo) |
| F11 | Purchased-credit revenue recognized on consumption/expiry, reversed on usage refund, re-recognized on reuse | `creditRecognition.ts`, per-lot schedules (`89c0836`, migration `20270120`) | `creditRecognition.db.test.ts` | Verified (in-repo) |
| F12 | Deferred-revenue roll-forward (headline, by currency raw, by workspace USD-normalized) | `analytics.ts`, admin surface (`1174a2f`) | `recognitionSettlement.db.test.ts` (roll-forward + breakdown assertions) | Verified (in-repo) |
| F13 | Manual invoices without recognition schedules clear deferred revenue | Explicit `service_period_start/end` on invoices + schedule created at `issueInvoice` (nullable `subscription_id`), period resolution with legacy fallbacks (`20270122`) | `recognitionSettlement.db.test.ts` manual-invoice test (issue → release → unearned-first credit-note clearing; annual fallback) | Verified (in-repo) — pre-F13 manual invoices without schedules are not backfilled (documented limit) |
| F14 | Goodwill-refund allocation policy | Persisted `credit_notes.allocation_policy` (`standard` default = unearned-first cash-refund settlement; `goodwill` = service portion to refunds contra, schedule untouched; tax allocation identical) — migration `20270123`; operator endpoint `POST /platform/commercial/invoices/:id/credit-notes` (MFA step-up + sandbox-write guard + mandatory idempotency key) with admin dialog (Invoices → Credit note…) mirroring the refund flow | `recognitionSettlement.db.test.ts` goodwill test (contra posting, schedule unchanged, standard note afterwards still unearned-first; invalid policy rejected); `commercialAdmin.creditNotes.db.test.ts` (403 without step-up, 201 goodwill issuance, idempotent replay) | Verified (in-repo) |
| F15 | Accountant/auditor sign-off on tax + recognition treatment | — | — | External blocker — no IFRS/GAAP compliance is claimed |

## Subscription / payment lifecycle (WP2)

| # | Plan condition | Implementation evidence | Automated verification | Status |
|---|---|---|---|---|
| S1 | Checkout verify and webhook settle exactly once (subscription, credits, marketplace) | Idempotent settlement paths keyed by reference (`billing.ts`, `paystack.ts`) | `businessModules.db.test.ts` (verify-then-webhook, plan never upgraded by credit purchase) | Verified (in-repo, sandbox/local) |
| S2 | Subscription state machine: transitions, scheduled downgrades, cancel-at-period-end, past_due → unpaid via dunning | `subscriptionEngine.ts`, lifecycle worker, `dunning.ts` | `subscriptionState.test.ts`, `subscriptionMovements.db.test.ts`, lifecycle coverage in suite | Verified (in-repo) |
| S3 | Provider enable/disable webhook events recorded as MRR movements | Movement ledger paths (`48206c3`) | `subscriptionMovements.db.test.ts` | Verified (in-repo) |
| S4 | Renewal success/failure and recovery flows | Lifecycle transitions + dunning cadence scheduled on period-end past_due; recovery resolves pending attempts (engine hook + worker guard) | `lifecycleDunning.db.test.ts` scripted E2E through the real `runLifecycleJobs` (failure → reminder → recovery silent; grace expiry → unpaid, attempts resolved, zero reminders); domain/state tests | Verified (in-repo) — live renewal evidence through a real Paystack subscription remains S5/Gate B |
| S5 | **Live provider lifecycle certification** (test-mode/live low-value: checkout, verify, duplicate/out-of-order webhooks, renewal, cancel/resume, refund, dispute, settlement/fee fields) | Read-only preflight probe `scripts/paystack-probe.mjs` (2026-12-31): configured key is **live**, API reachable, 21 transactions all `abandoned`, **0 settled**, 0 transfers — no settled transaction exists to verify fee fields against. Test-mode certification harness `scripts/paystack-certify.mjs` + cells S5-01…S5-14 in [wp2_provider_lifecycle_certification.md](./evidence/commercial/wp2_provider_lifecycle_certification.md); refuses live keys, writes redacted evidence only from a real test-mode run | Probe re-runnable (`node scripts/paystack-probe.mjs`); `scripts/paystack-certify.test.mjs` covers key-mode guard, redaction, matrix reducer and replay signing; no test-mode evidence file exists yet | **External blocker** — Gate B; unblock by (a) configuring a Paystack test-mode key pair on a webhook-reachable staging deployment and running the certification harness, or (b) one owner-approved low-value live checkout by a human. No live claim made |
| S6 | Automatic top-up: explicit consent mandate, saved card, threshold + monthly attempt/spend limits, worker off by default | `autoTopup.ts` (`7202a76`, `fba832f`, `787b225`) | `autoTopup.db.test.ts` | Verified (in-repo); live stored-card/3DS behaviour is External blocker |
| S7 | Unknown auto-top-up charge grants nothing, blocks further attempts, resolves only via MFA operator confirmation with provider evidence | `resolveAutoTopupAttempt` (`fba832f`) | `autoTopup.db.test.ts` | Verified (in-repo) |

## Usage, credits, budgets, fulfilment (WP3)

| # | Plan condition | Implementation evidence | Automated verification | Status |
|---|---|---|---|---|
| U1 | Atomic usage metering; credit-funded overage rolls back entirely on insufficient credits | `usageLedger.ts` + `consumeCreditsInTransaction` | `usageLedger.db.test.ts`, `creditsConsumption.db.test.ts` | Verified (in-repo) |
| U2 | Consumption order promotional → granted → purchased; expiry-aware lots | `credits.ts` lot selection | `creditsConsumption.db.test.ts`, `creditRecognition.db.test.ts` | Verified (in-repo) |
| U3 | Member and team credit budgets enforced atomically; refunds release budget | `creditBudgets` enforcement (`8bae733`) | `creditBudgets.db.test.ts` | Verified (in-repo) |
| U4 | Credit expiry releases unconsumed purchased value (breakage) | `expireCredits` + recognition (`89c0836`) | `creditRecognition.db.test.ts` (expiry case) | Verified (in-repo) |
| U5 | Marketplace: one-time listings; manual or automatic entitlement fulfilment exactly once on verified settlement; revocation on refund; monthly listings rejected via one-off checkout | `marketplaceFulfilment.ts` (`dd05615`, `f33ec6b`) | `marketplaceFulfilment.db.test.ts` (incl. sandbox HTTP completion + replay) | Verified (in-repo) |
| U6 | Third-party connector fulfilment adapters | `connector` listing mode + adapter registry/worker (`marketplaceConnector.ts`, migration `20270125`): claim-and-count before external call, stable purchase-id idempotency key, attempt/error persistence, unregistered keys fall back to manual delivery; admin listing form offers connector mode with adapter-key field + validation | `marketplaceConnector.test.ts`, `marketplaceConnector.db.test.ts` (fail→retry, skip-unregistered, no redelivery); existing `marketplaceFulfilment.db.test.ts` unchanged; UI compiles (lint/build) | Verified (in-repo) as an interface + lifecycle — no concrete external adapter ships in-repo; deployments register their own |
| U7 | Provider adapters beyond Paystack | Paystack only, by entity/settlement decision | — | Partial — deliberate scope limit, not a launch claim |

## Billing surfaces and Revenue Intelligence (WP4)

| # | Plan condition | Implementation evidence | Automated verification | Status |
|---|---|---|---|---|
| B1 | Customer billing surfaces backed by real records (invoices, credit notes, wallets, budgets, payment methods) | Billing routes/UI (`8005dba` visibility) | `businessModules.db.test.ts`, `financialCorrections.db.test.ts` | Verified (in-repo) |
| B2 | Admin Commercial Control Centre: overview, analytics, reconciliation tabs; MFA step-up on financial actions | `CommercialAdminPage.tsx`, `commercialAdmin.ts` | `commercialAdmin.test.ts`; build passes | Verified (in-repo) |
| B3 | Analytics honesty: demo tenants excluded; feature usage and AI cost share one 30-day window; adoption + unit costs; ARPA | `analytics.ts` (`53ebd1a`) | `analyticsWindow.db.test.ts` | Verified (in-repo) |
| B4 | MRR movement ledger + month-to-date waterfall with partial-coverage disclosure | `subscriptionMovements.ts` (`8a55faa`, `48206c3`) | `subscriptionMovements.db.test.ts` | Verified (in-repo) |
| B5 | Cohort baselines: monthly per-workspace MRR snapshots, first-capture-wins; NRR/GRR only from consecutive **closed** months | `cohortSnapshots.ts` (`bdfd7f2`, migration `20270121`) | `cohortSnapshots.test.ts`, `cohortSnapshots.db.test.ts` | Verified (in-repo); live percentages remain Partial until two closed months exist in production |
| B6 | LTV | Gross-margin-adjusted LTV = ARPA × margin × (1/monthly logo churn), computed only with `ANALYTICS_GROSS_MARGIN_PERCENT` configured **and** ≥90 days of consecutive closed cohorts with observed churn; otherwise null with the missing ingredient named. `ltvBasis` exposes every input | `cohortSnapshots.test.ts` (churn estimator, margin parser), `cohortSnapshots.db.test.ts` (null without margin; exact ARPA×80%×10mo with margin at 90-day span) | Verified (in-repo) as a gated computation — production value remains null until margin configured + 90d history exists |
| B7 | Feature revenue attribution | Null unless separately invoiced (stated in-row) | `analyticsWindow.db.test.ts` | Verified (in-repo) as an honest non-claim |

## Reconciliation operations

| # | Plan condition | Implementation evidence | Automated verification | Status |
|---|---|---|---|---|
| R1 | Settlement comparison incl. verified fee evidence (unknown ≠ zero) | `financeReconciliation.ts` domain + `paystackReconciliation.ts` core (`85c41aa`, `f260c22`) | `commercialOps.test.ts` (domain comparison), `reconciliationRuns.db.test.ts` | Verified (in-repo) |
| R2 | Persisted runs visible to finance in admin UI | `provider_reconciliation_runs`, Reconciliation tab (`e70e7f2`) | `reconciliationRuns.db.test.ts` | Verified (in-repo) |
| R3 | Retention purge (latest per provider always kept), env-gated daily scheduling, deduped mismatch alerting, CSV export | `reconciliationOps.ts` (`f260c22`) | `reconciliationOps.test.ts`, `reconciliationOps.db.test.ts`; CLI guard smoke tests | Verified (in-repo); scheduling is off by default and alerting is in-band only (no pager/email) |
| R4 | Reconciliation against live provider statements / payout import | — | — | External blocker — depends on S5 live evidence |

## Platform, security, operations

| # | Plan condition | Implementation evidence | Automated verification | Status |
|---|---|---|---|---|
| P1 | Auth hardening: MFA TOTP, passkeys, lockout, rate limiting | Domain/service implementations; **CR-005 superseded** — WorkOS fully replaced by first-party/Better Auth (0 `workos` references in code), deprovisioning via SCIM/local session revocation (see risk register refresh 2026-12-31) | `mfaTotp.test.ts`, `passkeyEnrollment.test.ts`, `lockout.test.ts`, `rateLimit*.test.ts`, `mfaChallenge.store.test.ts` | Verified (in-repo); live WorkOS sign-up/SSO/SCIM evidence remains an external Gate A/B item |
| P2 | Multi-instance safety: single background-jobs leader, bounded pool + request slots | `backgroundLeader.ts`, `requestSlots.ts` (`460b666`, `c80fc3f`) | `backgroundLeader.test.ts`, `rateLimit.store.test.ts`; **measured load runs**: staging benchmark (UpCloud, 24–800 clients, 1 vs 2 instances) in [CONCURRENCY_AND_CAPACITY.md](../CONCURRENCY_AND_CAPACITY.md), plus HEAD re-verification 2026-12-31 (24/96/384 clients: 0 client errors, `pool.waiting` never >0, clean 503 shedding at overload, single leader throughout) | Verified (in-repo) + measured locally/staging — production-scale throughput claims still rest on the staging benchmark, not production traffic |
| P3 | Tenant-scope correctness under concurrency (no body-consumption false positives) | `tenant.ts` guard fix (`b1d26be`) | `marketplaceFulfilment.db.test.ts` sandbox HTTP flow (hung 300s before fix, ~0.2s after) | Verified (in-repo) |
| P4 | Hosted CI green on GitHub Actions | Self-hosted runner workflow (`.github/workflows/ci.yml`): fast non-DB job + `commercial-db` job running the full DB-gated suite against a throwaway `initdb` cluster in `RUNNER_TEMP` (migrate → RLS → `scripts/ensure-roles.ts` → `npm test`) | **First real hosted run green**: GitHub Actions run `53038044357` on `main` push `b00f09a` — security-scan ✓, lint-and-test ✓, commercial-db ✓ (18m10s); preceded by clean-environment local simulation (290/290) | Verified — self-hosted GitHub Actions runs are green end-to-end incl. the DB gate; GitHub-hosted runners remain unused (billing lock no longer blocks self-hosted runs empirically) |

## Release gates (WP5) — carried forward, not recalculated

Gates remain exactly as dispositioned on 2026-12-22 in the [scorecard](./COMMERCIAL_READINESS_SCORECARD.md); this matrix changes no gate:

- **Gate A (controlled pilot): CONDITIONAL PASS** — remaining: WorkOS auth enablement + real owner verification, signed pilot/legal docs, offsite backup, on-call sign-off.
- **Gate B (paid release): BLOCKED ON EVIDENCE** — remaining: live paid Paystack lifecycle (S5), final legal contracts, 30-day SLO baseline (ends 2027-01-21), tax/payout process, accountant sign-off (F15).
- **Gate C (enterprise GA): BLOCKED** — remaining: independent pen test/retest, SOC 2/ISO, offsite/cross-region DR, live customer IdP SSO/SCIM, procurement pack, hosted CI.

## How to reproduce the in-repo verification

```bash
# Local PostgreSQL (direct host endpoint preferred; loopback :55432 is
# intermittently intercepted by a WSL relay on this workstation)
npm run db:migrate
npm run db:apply-rls
SQL_HOST=<db-host> SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test   # serialized suite
npm run lint && npm run build && npm run security:scan
```

DB-backed tests are skipped unless `TESSERA_DB_TESTS=1`; the counts above are from a full run with DB tests enabled.
