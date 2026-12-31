# Cohort baselines and revenue retention (NRR/GRR) — 2026-12-31

**Scope:** monthly per-workspace MRR snapshots that let commercial analytics compute net/gross revenue retention from real closed-period history instead of returning permanent nulls — without estimating anything from incomplete history.

## Implemented

1. **Snapshot table.** `customer_cohort_snapshots` stores one row per organization per UTC calendar month: `mrr_usd_minor` (USD-normalized cents summed from active subscriptions' `monthlyPriceUsd` at capture), active subscription count, currency, and capture time. Migration `20270121_customer_cohort_snapshots.sql` adds a unique `(organization_id, period_start)` key and non-negative checks; the table is tenant-RLS scoped and registered as a platform-read table for the admin console.
2. **First-capture-wins capture.** `captureCohortSnapshot(now)` in `cohortSnapshots.ts` writes the current month's baselines only if none exist yet for that period, so later lifecycle ticks (or price edits) in the same month never rewrite history. Demo workspaces are excluded; a workspace with no active subscription is simply absent from that month.
3. **Lifecycle wiring.** `runLifecycleJobs` captures snapshots in its commercial block (`cohortSnapshotsCaptured` on the result), so baselines accumulate automatically once per month in any environment running the worker.
4. **Closed-period retention only.** `computeCohortRetention` considers a month closed only after the following month starts. NRR/GRR are computed only between two **consecutive** closed months; gaps, a single closed month, or an open latest month all leave the percentages null with an explanatory note. The cohort is workspaces with `mrr_usd_minor > 0` in the baseline month; a workspace missing in the later month counts as churned to zero, and workspaces first paying in the later month are excluded.
5. **Definitions.** NRR = cohort current MRR / cohort baseline MRR (expansion included). GRR caps each workspace's current MRR at its baseline (expansion excluded). Both are returned with cohort counts (expanded/contracted/churned), baseline/current/retained USD-minor totals, the closed-period list, and a note naming the months compared.
6. **Surfaces.** `getCommercialAnalytics` now returns numeric-or-null `nrrPercent`/`grrPercent` plus the full `cohortRetention` summary (previously hard-coded nulls). The admin Revenue Analytics view shows NRR%/GRR% tiles and a Cohort revenue retention surface with the cohort breakdown and the no-history explanation when unavailable.

## Verification

- Pure unit tests (`cohortSnapshots.test.ts`): no snapshots, open-month gating, gap rejection, and exact NRR/GRR arithmetic (73.3% / 66.7% on a 3-workspace cohort with expansion, flat, and churn).
- DB test (`cohortSnapshots.db.test.ts`): capture writes the workspace baseline, same-month recapture after a price change is a no-op (first capture wins), analytics returns nulls in the open month, and returns available retention with the correct baseline/latest closed periods once the next month starts.
- Migration-baseline test confirms the new schema table is created by exactly one forward migration; lint, build, and secret scan pass.

## Limits

- History starts when capture is first deployed; there is deliberately no backfill. Real percentages appear only after two consecutive closed months of snapshots exist in that environment. (Verification uses dedicated far-future fixture periods, cleared at test setup, because first-capture-wins is global per period.)
- Snapshots are as-of the first lifecycle tick of the month; a month in which the worker never ran has no baseline and breaks consecutiveness rather than being interpolated.
- LTV was initially null; it is now computed as ARPA × configured gross margin (`ANALYTICS_GROSS_MARGIN_PERCENT`, no default) × average lifetime (1/monthly logo churn over the consecutive closed run), and only when at least 90 days of consecutive closed cohorts with observed churn exist. `ltvBasis` in analytics exposes margin, churn, lifetime, span, and run periods; the admin tile shows `—` whenever LTV is null. Until finance configures a margin and 90 days of snapshots accumulate in an environment, production LTV correctly remains null.
- Retention is monthly and USD-normalized with the configured indicative rates, consistent with the rest of commercial analytics.
