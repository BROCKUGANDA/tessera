# Revenue Intelligence measurement window — 2026-12-31

**Scope:** make the existing commercial analytics internally consistent, exclude demo workspaces, and add measured adoption/unit-economics fields without inferring customer history that does not exist.

## Implemented

1. **Demo tenants excluded from feature activity.** Usage events are matched against non-demo organisations before feature aggregation. A demo workspace can no longer inflate feature usage, adoption, or cost allocation.
2. **One consistent 30-day feature window.** Feature usage and direct AI cost both use the same 30-day window ending at the analytics generation time. Previously usage was 30-day while feature AI cost was all-time. The API exposes `featureProfitabilityWindowDays=30`; each row's note states the window and exclusion rule.
3. **Adoption and unit economics are real measurements.** Each feature row now carries:
   - `usageCount`: total metered quantity for the feature in the window.
   - `uniqueOrganizations`: distinct non-demo organisations with committed usage in the window.
   - `adoptionRatePercent`: adopting organisations divided by active/trialing customer organisations, or null when the population is zero.
   - `directCostUsd`: direct AI cost attributed to the feature in the same window.
   - `directCostPerUseUsd`: direct cost per metered unit when usage exists, otherwise null.
   - `directCostPerOrganizationUsd`: direct cost per adopting organisation when adoption exists, otherwise null.
   - `revenueMinor`: still null unless separately invoiced; plan revenue is not arbitrarily assigned to features.
4. **Customer population and ARPA.** `activeCustomerOrganizations` counts distinct non-demo organisations with an active or trialing subscription. `arpaUsd` and `arpaUsdMinor` divide active MRR by that population; both are null when the population is zero.
5. **AI cost horizons separated.** `totalAiCostUsd` remains lifetime non-demo AI cost; `aiCostUsdLast30Days` is the 30-day amount used for feature cost rows. This prevents the headline lifetime figure from being mistaken for the feature window.
6. **Admin visibility.** The commercial console shows active customer organisations, ARPA, 30-day AI cost, and per-feature uses, adopting organisations, adoption rate, direct cost, direct cost per use, and direct cost per adopting organisation alongside the existing note.

## Explicitly not computed

- MRR movements (new, expansion, contraction, churn), NRR, GRR, LTV, and cohort retention remain unavailable. They require structured subscription/price movement history across closed periods; current snapshots and invoice totals are not substituted for that history. Existing null/notes remain truthful.
- Feature revenue contribution remains unattributed unless a feature is separately invoiced; no percentage of plan revenue is invented.
- Provider fees and recognised revenue remain separate open work.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (443 files scanned) |
| New analytics-window DB test | PASS: demo usage excluded; real 30-day usage and cost counted; older cost excluded from feature row but included in lifetime total; adoption denominator and ARPA are correct; unique adopting organisations and per-use/per-organisation costs match known values |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **245 tests, 245 pass, 0 fail, 0 skipped** (336.4s) |

No schema migration was required. The test reads a baseline analytics snapshot first and asserts deltas, so unrelated fixture data cannot mask or create false precision.

## Next Revenue Intelligence step

Introduce a structured subscription-movement record at every authoritative plan, seat, add-on, pause, cancel, and reactivation event. That history can then support MRR movement, GRR/NRR, cohort retention, and LTV calculations once enough closed periods exist. Until then those metrics must remain unavailable rather than estimated.

**Progress 2026-12-31:** the movement table, classification, central transition/activation instrumentation and month-to-date waterfall are implemented in [SUBSCRIPTION_MOVEMENTS_2026-12-31.md](./SUBSCRIPTION_MOVEMENTS_2026-12-31.md). Coverage is still partial, so the retention/LTV metrics remain unavailable until all MRR-changing paths are wired and closed periods exist.
