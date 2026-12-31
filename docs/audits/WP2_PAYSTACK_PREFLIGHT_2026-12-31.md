# WP2 Paystack preflight (read-only) — 2026-12-31

**Scope:** establish exactly what live-provider certification is blocked on, without making any charge. Maintained probe: `scripts/paystack-probe.mjs` (GET list endpoints only; prints aggregates — never references, emails, or secrets).

## Evidence (2026-12-31)

- Configured secret key is a **live** key (`sk_live…`, 48 chars); public key likewise live; webhook secret configured. No test-mode key exists in `.env` or `.env.local` (the latter does not exist).
- `GET /transaction` (live): HTTP 200, **21 transactions, all `abandoned`, 0 settled** (USD ×20, KES ×1). `GET /transfer`: HTTP 200, **0 transfers**.
- This matches the 2026-12-22 scorecard note (10 abandoned / 0 settled then) — more checkout attempts have been abandoned since, still zero settled revenue. No settled transaction exists from which to verify the `fees` field semantics (verify vs webhook vs charge_authorization), settlement timing, or payout behaviour (matrix F7/S5).

## What remains blocked, and the exact unblock steps

1. **Test-mode route (preferred, no real money):** an owner adds a Paystack **test** secret/public key pair for a staging environment. With `sk_test…` configured, the sandbox-grade lifecycle can be exercised against real Paystack test-mode checkout (test cards), including duplicate/out-of-order webhook delivery to a reachable endpoint, renewal failure/recovery, cancel/resume, refund/dispute webhooks, and fee-field inspection on settled test transactions.
2. **Live route (needs explicit owner approval):** one approved low-value live checkout completed by a human through the hosted checkout, then the same event matrix observed live. No automated agent should enter real card data or initiate live charges.
3. Until one of those happens, WP2 stays **External blocker** (Gate B). Everything certifiable without a live settled transaction is already covered in-repo: sandbox settlement idempotency, webhook signature schemes, fee-evidence handling (unknown ≠ zero), refund/dispute corrections, reconciliation, and the scripted dunning lifecycle.

## Certification harness (in-repo, ready for test-mode keys)

`scripts/paystack-certify.mjs` (matrix and prerequisites in [wp2_provider_lifecycle_certification.md](../commercial-readiness/evidence/commercial/wp2_provider_lifecycle_certification.md)) automates the test-mode cells S5-01…S5-14: checkout initialize, verify settlement, real webhook ingestion, duplicate/stale replay, renewal via `charge_authorization`, cancel/resume, provider-originated refund and fee-field presence. It refuses live keys by construction (exit 2, no requests, no evidence file), reports dashboard-assisted cells as `manual-required`, and writes redacted evidence only from a real test-mode run.

```bash
npm run certify:paystack -- --plan     # list cells; no requests
npm run certify:paystack               # phase 1: prints test checkout URL + reference
npm run certify:paystack -- --reference <reference>   # phase 2: full matrix
```

Required once keys exist: test-mode key pair + webhook secret on a staging Tessera deployment reachable by Paystack, its `/api/webhooks/paystack` URL registered in the Paystack test dashboard, a non-sandbox staging org_admin token, and optionally a read-only staging DB URL for row assertions. Until such a run exists, S5 remains an External blocker and no evidence file is committed.

## Re-running the probe

```bash
node scripts/paystack-probe.mjs   # read-only; safe against live keys
```

Expected post-certification signal: `settled >= 1` with `settledWithFeesField >= 1` once a real (or test-mode) payment completes.
