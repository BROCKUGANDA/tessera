# WP2 provider-lifecycle certification — Paystack test-mode matrix

**Status: External blocker (Gate B, row S5).** No real test-mode run has produced evidence yet. The 2026-12-31 preflight (see `docs/audits/WP2_PAYSTACK_PREFLIGHT_2026-12-31.md`) found the only configured key is live (`sk_live…`) with 21 transactions all `abandoned` and 0 settled. This document and `scripts/paystack-certify.mjs` make certification a single reproducible run as soon as a test-mode key pair exists on a webhook-reachable staging deployment. Nothing here is claimed as passed until a real run writes the evidence JSON.

## What the harness guarantees

- **Test mode only.** `scripts/paystack-certify.mjs` refuses to run unless `PAYSTACK_SECRET_KEY` starts with `sk_test`. A live, missing or unrecognised key exits with code 2 before any network request and writes no evidence file.
- **No fabricated passes.** Cells are `passed`, `failed`, `manual-required` or `not-run`. Dashboard-assisted steps stay `manual-required`; they are never reported as passed by the script.
- **Redacted evidence.** References and emails are stored only as 12-character SHA-256 prefixes; detail text is scrubbed of `sk_*`, `whsec_*`, bearer tokens and email addresses. The script refuses to write evidence that still contains a secret-shaped value.
- **Provider-originated refunds.** Tessera's refund initiation is disabled by policy (`REFUNDS_ALLOWED=false`), so refund cells exercise a refund issued from Paystack test mode/dashboard and verify the `refund.pending`/`refund.processed` webhook, `billing_adjustments` row and ledger correction.

## Prerequisites (external)

1. A staging Tessera deployment (HTTPS-reachable by Paystack) running with **test-mode** Paystack keys: `PAYSTACK_SECRET_KEY=sk_test…`, matching `PAYSTACK_PUBLIC_KEY`, and `PAYSTACK_WEBHOOK_SECRET=whsec_…` (or the legacy secret-key signature).
2. That deployment's `POST /api/webhooks/paystack` URL registered as the webhook URL in the Paystack **test** dashboard.
3. A **non-sandbox** staging workspace and an `org_admin` bearer token (`TESSERA_STAGING_TOKEN`). Sandbox orgs intentionally bypass Paystack and cannot exercise the provider path.
4. Optional but recommended: a read-only Postgres connection string to the staging database (`TESSERA_CERTIFY_DB_URL`) so row-level assertions (`webhook_events`, `paystack_transactions`, `subscriptions`, `billing_adjustments`) run automatically. Without it, those cells are marked `manual-required`.

## Running

```bash
# Show the cells; makes no requests and needs no key
npm run certify:paystack -- --plan

# Phase 1: initialize a test-mode checkout.
# Prints the Paystack hosted test checkout URL and the reference.
PAYSTACK_SECRET_KEY=sk_test_… \
PAYSTACK_WEBHOOK_SECRET=whsec_… \
TESSERA_STAGING_URL=https://staging.example.com \
TESSERA_STAGING_TOKEN=<org_admin bearer token> \
TESSERA_CERTIFY_DB_URL=postgres://readonly@…/tessera_staging \
node scripts/paystack-certify.mjs

# Complete the printed checkout with a Paystack test card, then:
# Phase 2: verify settlement, webhook ingestion, replay, renewal, cancel/resume, refund, fees.
PAYSTACK_SECRET_KEY=sk_test_… \
PAYSTACK_WEBHOOK_SECRET=whsec_… \
TESSERA_STAGING_URL=https://staging.example.com \
TESSERA_STAGING_TOKEN=<org_admin bearer token> \
TESSERA_CERTIFY_DB_URL=postgres://readonly@…/tessera_staging \
node scripts/paystack-certify.mjs --reference <reference-from-phase-1>
```

Evidence is written to `docs/commercial-readiness/evidence/commercial/wp2-paystack-test-certification.json` (override with `--out`). It is only committed after a reviewer confirms the run happened against real Paystack test mode and the `manual-required` cells have been completed with dashboard evidence. Exit code is 1 if any automated cell failed, 0 when all automated cells passed or are `manual-required`.

## Certification matrix

| Cell | Condition (plan row) | Provider / app path | Automation |
| --- | --- | --- | --- |
| S5-01 | Checkout initialize with test key (S1, S5) | `POST /api/v1/billing/checkout/initialize` → Paystack `transaction/initialize`, hosted test checkout URL returned | Automated |
| S5-02 | Verify settles the subscription exactly once (S1, S5) | `POST /api/v1/billing/checkout/verify` → provider `transaction/verify/:ref`; `paystack_transactions.status=success`, invoice + subscription active, `alreadySettled` idempotent | Automated |
| S5-03 | Real `charge.success` webhook ingested and processed (S1, S5) | Paystack test webhook → `webhook_events` row `processed` | Automated with `TESSERA_CERTIFY_DB_URL`; otherwise manual-required |
| S5-04 | Duplicate `charge.success` delivery is deduplicated (S1, S5) | Two re-signed replays of the provider transaction object → HTTP 200 `received:true`, duplicate flag observed | Automated |
| S5-05 | Stale renewal after cancel-at-period-end does not reactivate (S2, S5) | `charge_authorization` on saved test authorization after cancel → webhook observed and `cancel_at_period_end` stays true | Automated with DB URL; otherwise manual-required |
| S5-06 | Renewal success settles as a renewal (S4, S5) | Paystack `transaction/charge_authorization` → renewal `charge.success` processed, renewal `paystack_transactions` row | Automated with DB URL; otherwise manual-required |
| S5-07 | Renewal failure → `past_due` + dunning scheduled (S4, S5) | Paystack test failed renewal / `invoice.payment_failed` → `scheduleDunning`; scripted path covered by `lifecycleDunning.db.test.ts` | Manual-required (dashboard-assisted) |
| S5-08 | Cancel at period end flags subscription and disables provider subscription (S2, S5) | `POST /api/v1/billing/subscription/cancel` → `cancelAtPeriodEnd=true`, Paystack `subscription/disable` | Automated (DB cross-check when configured) |
| S5-09 | Resume re-enables provider subscription (S2, S5) | `POST /api/v1/billing/subscription/resume` → `cancelAtPeriodEnd=false`, active, Paystack `subscription/enable` | Automated |
| S5-10 | Provider-originated partial refund recorded (F4, F7, S5) | Paystack test `POST /refund` → `refund.pending/processed` webhook → `billing_adjustments` kind `refund` status `processed` | Automated with DB URL; otherwise manual-required |
| S5-11 | Dispute create recorded (F4, S5) | `charge.dispute.create` → `billing_adjustments` kind `dispute` status `created` | Manual-required (dashboard-assisted) |
| S5-12 | Dispute resolve lost/won applied (F4, S5) | `charge.dispute.resolve` → credit note + recovery/revocation on lost; hold cleared on won | Manual-required (dashboard-assisted) |
| S5-13 | Fee-field semantics across verify, webhook and `charge_authorization` (F7, S5) | Record presence of `fees` on provider verify and `charge_authorization` responses; assert `provider_fee_minor` captured when supplied and null (never zero) when absent | Automated (webhook raw payload is not retained; summary only) |
| S5-14 | Settlement/payout timing observed (F7, S5) | Test-mode payout schedule and settlement timing from the Paystack test dashboard for the test transaction | Manual-required (dashboard-assisted) |

## Notes

- Checkout responses label the non-sandbox path `mode: 'live'`; with a test-mode key that path still talks to Paystack test mode. The harness checks key kind, not that label.
- `scripts/paystack-probe.mjs` remains the read-only preflight for any environment; run it first to confirm the key kind and existing transaction counts.
- The scripted dunning lifecycle (`lifecycleDunning.db.test.ts`), webhook signature schemes, refund/dispute corrections and fee-evidence handling are already verified in-repo. S5 closes only when a real test-mode run (and the manual cells) has evidence.
