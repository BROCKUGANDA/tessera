# Subscription movement ledger — 2026-12-31

**Scope:** begin recording structured MRR movement facts from authoritative subscription changes so Revenue Intelligence can move beyond snapshots without inventing history.

## Implemented

1. **Immutable movement facts.** `subscription_movements` records organisation, subscription, previous/new status, previous/new plan, previous/new monthly-equivalent MRR in USD cents, movement type, source reference, demo flag and occurrence time. Movement types are `new`, `expansion`, `contraction`, `churn`, `reactivation`, and `paused`.
2. **Deterministic classification.** Effective MRR is counted only for `active` and `past_due` subscriptions at their stored monthly USD price. First paying activation (including trial conversion) is `new`; a return from cancelled/expired/unpaid/paused is `reactivation`; price increases are `expansion`; price decreases are `contraction`; active to cancelled/expired/unpaid is `churn`; active to paused is tracked separately. Renewals or recovery with no MRR change produce no movement row.
3. **Lifecycle instrumentation.** Movements are written in the same transaction as the subscription mutation from:
   - the central `transitionSubscription` state machine, and
   - payment-driven activation/plan changes in `activateSubscriptionFromTransaction`, including upgrades, downgrades, interval changes, first purchases and reactivations.
   - provider `subscription.enable` / `subscription.disable` webhook handlers, which update status directly;
   - scheduled downgrade application in `applyScheduledChanges`;
   - enterprise-contract activation, which switches a workspace to a contracted price; and
   - refund-driven full-recovery revocation.
   Remaining direct subscription writes change provider identifiers, renewal/cancel-at-period-end flags, payment-method links, or move to `past_due` without changing effective MRR; those are intentionally not movement events. Seat/add-on purchases that do not alter `monthlyPriceUsd` are outside MRR movement by definition.
4. **Month-to-date waterfall.** Commercial analytics returns `mrrMovements` for the current UTC month: new, expansion, reactivation, contraction, churn, paused, net movement, movement count, per-type counts, first-recorded history timestamp, and whether history covers the period start. It also carries a note that history begins when tracking was deployed.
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
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **247 tests, 247 pass, 0 fail, 0 skipped** (371.2s after remaining-path instrumentation) |
| RLS metadata for `subscription_movements` | row security enabled, one `tenant_isolation` ALL policy |

## Coverage limits

- **There is no historical backfill.** Movements exist only from the deployment of this ledger forward. Pre-existing subscriptions have no opening movement or prior-period events; reports must not present current-month movement totals as full-company history until closed periods have accumulated.
- The provider-status, scheduled-change, contract and refund-revocation instrumentation was reviewed and compiles, while the focused automated DB test currently drives the central transition path; dedicated integration cases for those four paths remain useful future hardening.
- Consequently, NRR, GRR, cohort retention, and LTV remain unavailable. The analytics field `historyCoversPeriodStart` records when tracking began but does not make the ledger complete. Those metrics need closed cohort baselines with MRR snapshots across periods.
- MRR is a point-in-time recurring-revenue measure; it is not recognised revenue. Provider fee/settlement reconciliation and revenue recognition policy remain separate open work.
