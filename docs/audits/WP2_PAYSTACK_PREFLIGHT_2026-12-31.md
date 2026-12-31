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

## Re-running the probe

```bash
node scripts/paystack-probe.mjs   # read-only; safe against live keys
```

Expected post-certification signal: `settled >= 1` with `settledWithFeesField >= 1` once a real (or test-mode) payment completes.
