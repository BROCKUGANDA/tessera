# Deferred-revenue roll-forward by currency and workspace — 2026-12-31

**Scope:** extend the month-to-date deferred-revenue roll-forward with per-currency and per-workspace views in commercial analytics and the admin console.

## Implemented

1. **Shared roll-forward calculation.** The headline USD-normalized roll-forward, per-currency, and per-workspace calculations now use the same ledger classification: opening balance before the UTC month; additions from `payment`/`invoice` deferred credits; recognized from `revenue_recognition` and `credit_recognition` deferred debits; refund clearing from `credit_note` deferred debits; all other deferred entries as other adjustments; closing = opening + additions + other − recognized − refund clearing.
2. **By-currency view uses raw minor units.** Each currency row reports opening, additions, recognized, refund clearing, other adjustments, and closing in that currency’s minor units. Rows are never summed across currencies. This avoids indicative FX conversion hiding the actual currency balances.
3. **By-workspace view uses USD-normalized minor units.** Each organization row includes its display name, currencies present, and the same roll-forward fields converted with the existing configured indicative USD rates. This ties workspace rows back to the headline USD roll-forward while keeping the underlying currency list visible. Rows are sorted by absolute closing balance, then workspace name.
4. **Headline schedule tie-out clarified.** The existing active subscription-schedule remaining and ledger-less-active-schedules difference remain subscription-schedule-specific. Credit recognition schedules, legacy credit-pack/manual deferred balances, cancelled schedules, and FX normalization are explicitly included in the explanatory difference.
5. **Admin visibility.** Revenue Analytics now shows, under the deferred roll-forward surface:
   - a by-currency list with opening/additions/recognized/refund clearing/other/closing formatted in each row’s currency;
   - a by-workspace list with organization name, currencies, and USD-formatted opening/additions/recognized/refund clearing/other/closing.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (468 files scanned) |
| Extended roll-forward DB test | PASS: USD deltas opening 10,000, additions 20,000, recognized 5,000, refund clearing 3,000, other −1,000, closing 21,000; NGN raw deltas opening 158,000, additions 316,000, recognized 79,000, closing 395,000; workspace USD-normalized deltas opening 10,100, additions 20,200, recognized 5,050, refund clearing 3,000, other −1,000, closing 21,250, currencies `[NGN, USD]` |
| Focused analytics run | 3/3 PASS (analytics window, recognition settlement, roll-forward) |
| Full serialized DB suite | **261 tests, 261 pass, 0 fail, 0 skipped** (615.7s) on the direct host DB endpoint; the temporary direct-host HBA entry used because a WSL loopback relay intermittently intercepted localhost was removed and PostgreSQL reloaded afterward |

No schema migration was required. Demo organizations remain excluded; organization display names come from the existing organization records already loaded for analytics.

## Limits

- Workspace rows are USD-normalized with indicative configured rates, not transaction-date FX rates; per-currency rows are the authoritative raw balances.
- The breakdown is month-to-date only. There is no arbitrary period picker, export, or schedule-remaining amount by currency/workspace beyond the headline subscription schedule tie-out.
- Rows are derived from the `deferred_revenue` ledger account. Legacy deferred entries without correct reference types fall into other adjustments; schedule-only remaining balances are not forced to equal the ledger closing.
