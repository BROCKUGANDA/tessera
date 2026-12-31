# Subscription lifecycle dunning E2E — 2026-12-31

**Scope:** scripted end-to-end coverage of the renewal-failure lifecycle (matrix S2/S4): period-end expiry → past_due → dunning cadence → recovery or grace expiry, driven through the real lifecycle worker.

## Implemented

1. **Lifecycle schedules dunning.** The period-end branch of `runLifecycleJobs` (active subscription whose paid period ended without a recorded renewal) now schedules the dunning cadence after transitioning to `past_due`, matching the provider `invoice.payment_failed` webhook path which already did.
2. **Recovery resolves pending attempts.** `transitionSubscription` resolves all still-scheduled attempts in the same transaction when a subscription returns `past_due → active`, so recovery reminders can never fire for a recovered customer.
3. **Worker-side guard.** `processDunningAttempts` re-checks subscription status per attempt: anything no longer `past_due` (recovered, cancelled, expired to `unpaid`, or deleted) is marked `resolved` silently — no notification — covering direct-update recovery paths such as provider webhooks that bypass `transitionSubscription`.

## Verification

- New `lifecycleDunning.db.test.ts` drives the real `runLifecycleJobs`: (a) active sub past its renewal date → `past_due` + cadence scheduled; first attempt at +1d → `awaiting_customer` + exactly one admin reminder; recovery transition → remaining attempts `resolved` immediately, later retry instants send nothing, and the cycle records no MRR movement (past_due counts in MRR, so the round trip is neutral by design); (b) a sub past the dunning grace window → `unpaid` via the lifecycle worker, pending attempts resolve with zero reminders.
- Adjacent suites (`subscriptionMovements`, `businessModules`) still pass; lint/build/secret scan pass.

## Limits

- This is an in-suite scripted E2E against local PostgreSQL with the sandbox-grade provider stub (`retryPayment` reports Paystack controls retries → `awaiting_customer`). Live renewal failure/recovery through a real Paystack subscription remains WP2 Gate B evidence (matrix S5); no live claim is made.
- Dunning cadence timing is env-configurable (`BILLING_DUNNING_SCHEDULE_DAYS`, default 1,3,5,7); grace length is `BILLING_DUNNING_GRACE_DAYS`-equivalent via `dunningGraceDays()`.
