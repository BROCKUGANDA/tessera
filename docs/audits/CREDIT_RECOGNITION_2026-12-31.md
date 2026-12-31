# Purchased-credit revenue recognition — 2026-12-31

**Scope:** recognize deferred revenue from purchased credit lots as credits are consumed or expire, reverse it when usage is refunded, and recognize it again if the returned credits are consumed or expire.

## Implemented

1. **One schedule per purchased credit lot.** `credit_recognition_schedules` links a positive credit transaction to its organization, currency, total credits, total deferred minor units, recognized credits/minor units, and active/completed status. Migration `20270120_credit_recognition_schedules.sql` creates the table with a unique credit-transaction key and tenant RLS applied by the normal RLS script.
2. **Schedules are created only for paid lots.** Credit-package checkout creates the schedule for the granted lot with the package’s charged amount; automatic top-up settlement creates it in the same transaction as the lot, wallet update, deferred-revenue journal, and optional fee journal. Promotional/granted/admin lots without payment consideration do not create deferred schedules.
3. **Consumption recognizes proportionally.** Each debit against a scheduled lot calculates a cumulative straight-line-by-credits target (`floor(totalDeferred × recognizedCreditsAfter / totalCredits)`, with the final credit taking the remainder) and posts only the positive delta: debit `deferred_revenue`, credit `credit_revenue`, reference type `credit_recognition`, idempotency key bound to the consumption debit.
4. **Expiry recognizes breakage.** When the lifecycle expiry sweep expires the remaining credits in a lot, it posts all remaining deferred value for that schedule to `credit_revenue` and completes the schedule. Already-consumed credits were recognized at consumption and are not recognized again.
5. **Usage refunds reverse and transfer recognition.** Releasing a usage reservation finds the exact recognition journal for that consumption debit, reverses that amount (`credit_revenue` debit / `deferred_revenue` credit), reduces the original schedule’s credits, deferred pool, recognized credits, and recognized amount, and creates a schedule for the newly returned credit lot for the reversed amount. Re-consuming or expiring the returned lot recognizes it again exactly once.
6. **Roll-forward classification includes credit recognition.** Deferred roll-forward recognized amounts include both subscription `revenue_recognition` and credit `credit_recognition` deferred debits, net of credit-recognition reversals. The active schedule remaining in the existing roll-forward remains subscription-schedule-only; credit schedules are included in the ledger-less-active-schedules difference and are documented as such.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (466 files scanned) |
| New credit-recognition DB tests | 2/2 PASS: 100 credits / 10,000 deferred recognize 3,000 on consuming 30; refund reverses 3,000 and transfers a 30-credit/3,000 schedule; consuming the original remainder and refunded lot completes both schedules with net credit revenue 10,000; a 4-credit consumption plus expiry of the remaining 6 recognizes the full 1,000 |
| Adjacent credit tests | 25/25 PASS across credits consumption, budgets, auto top-up, business modules, and recognition settlement in the combined focused run |
| Purchase-site assertions | PASS: credit-package checkout and automatic top-up settlement create schedules for their granted lots (verified in existing DB suites) |
| Full serialized DB suite | **261 tests, 261 pass, 0 fail, 0 skipped** (462.1s) on the direct host DB endpoint; the temporary direct-host HBA entry used because a WSL loopback relay intermittently intercepted localhost was removed and PostgreSQL reloaded afterward |

Migration count is now 40; public tables 138. No live provider calls were made.

## Limits

- Legacy purchased lots granted before this migration have no schedule unless a future backfill creates them from their payment/deferred ledger history; their later consumption/expiry will not recognize revenue.
- Recognition follows credit consumption/expiry debit rows. Direct wallet adjustments that do not debit a scheduled lot do not recognize revenue.
- Refund reversal uses the exact consumption journal allocation. If a consumption predates schedule creation, it has no allocation to reverse and the returned lot receives no schedule.
- Promotional/granted credits have no deferred consideration and therefore no credit-revenue recognition; any marketing expense treatment belongs in a separate promotion accounting policy.
- The roll-forward by currency/workspace breakdown is not included in this slice; the existing roll-forward remains USD-normalized and subscription-schedule-tied.
