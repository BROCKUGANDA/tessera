# Subscription movement ledger — 2026-12-31

**Scope:** begin recording structured MRR movement facts from authoritative subscription changes so Revenue Intelligence can move beyond snapshots without inventing history.

## Implemented

1. **Immutable movement facts.** `subscription_movements` records organisation, subscription, previous/new status, previous/new plan, previous/new monthly-equivalent MRR in USD cents, movement type, source reference, demo flag and occurrence time. Movement types are `new`, `expansion`, `contraction`, `churn`, `reactivation`, and `paused`.
2. **Deterministic classification.** Effective MRR is counted only for `active` and `past_due` subscriptions at their stored monthly USD price. First paying activation (including trial conversion) is `new`; a return from cancelled/expired/unpaid/paused is `reactivation`; price increases are `expansion`; price decreases are `contraction`; active to cancelled/expired/unpaid is `churn`; active to paused is tracked separately. Renewals or recovery with no MRR change produce no movement row.
3. **Central lifecycle instrumentation.** Movements are written in the same transaction as the subscription mutation from:
   - the central `transitionSubscription` state machine, and
   - payment-driven activation/plan changes in `activateSubscriptionFromTransaction`, including upgrades, downgrades, interval changes, first purchases and reactivations.
4. **Month-to-date waterfall.** Commercial analytics returns `mrrMovements` for the current UTC month: new, expansion, reactivation, contraction, churn, paused, net movement, movement count, per-type counts, first-recorded history timestamp, and whether history covers the period start. It also carries an explicit partial-coverage note.
5. **Admin visibility.** The commercial console shows the month-to-date MRR waterfall and states when movement history began and that coverage is partial. It does not claim complete-period NRR/GRR from this ledger yet.

## Migration

`20270113_subscription_movements.sql` creates the table, movement-type check constraint, and reporting/subscription indexes. Applied locally (recorded migrations now 33; 135 public tables). The table has RLS enabled with a `tenant_isolation` ALL policy.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (447 files scanned) |
| Movement unit test | PASS: new, trial conversion, reactivation, expansion, contraction, churn, pause, no-change past_due recovery |
| Movement DB test | PASS: pause, resume and cancel transitions create paused/reactivation/churn rows with 10000/0 cent snapshots; analytics month-to-date totals change by paused +10000, reactivation +10000, churn +10000, net −10000, three movements |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **247 tests, 247 pass, 0 fail, 0 skipped** (348.3s) |
| RLS metadata for `subscription_movements` | row security enabled, one `tenant_isolation` ALL policy |

## Coverage limits

- **Movement coverage is partial.** Direct subscription writes in provider webhook handlers (`subscription.enable`, `subscription.disable`, `invoice.payment_failed`), scheduled plan-change application, refund-driven revocation, and some seat/add-on settlement paths do not yet call the movement recorder.
- Consequently, NRR, GRR, cohort retention, and LTV remain unavailable. The analytics field `historyCoversPeriodStart` records when tracking began but does not make the ledger complete. Those metrics need every MRR-changing path instrumented and at least closed cohort periods with baseline MRR.
- MRR is a point-in-time recurring-revenue measure; it is not recognised revenue. Provider fee/settlement reconciliation and revenue recognition policy remain separate open work.
