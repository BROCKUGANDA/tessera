# Provider fee-aware settlement reconciliation — 2026-12-31

**Scope:** extend the existing Paystack settlement reconciliation with verified fee evidence and explicit unknown-fee reporting.

## Implemented

1. **Settlement records can carry fee evidence.** Local and provider-side `SettlementRecord` values accept an optional fee in minor units. Unknown or absent fees stay null and are never treated as zero.
2. **Fee comparison on matched payments.** Where matched local and remote records both have verified fee evidence, differing fees produce `fee_mismatch` with both values and make the result unreconciled.
3. **Missing local fee evidence is a control failure.** Remote verified fees with no corresponding local `provider_fees` ledger evidence produce `fee_evidence_missing` and make the result unreconciled. This surfaces a real gap: most checkout posting paths currently record gross cash and do not post Paystack fees, so live reconciled payments with provider fees will be flagged until fee capture/posting is added.
4. **Unknown fees are counted separately.** When neither side supplies verified fee evidence, no mismatch is fabricated: the pair still counts as amount/currency matched but increments `feeUnknown`. `feeComparable` counts pairs with fee evidence on both sides.
5. **CLI evidence collection.** The Paystack reconciliation command reads numeric `fees` from provider transaction rows when present, sums verified local `provider_fees` ledger debits by payment reference, and passes both to the domain comparison. It reports `feeComparable`, `feeUnknown`, and fee mismatch entries in the existing JSON output and exits non-zero when the reconciliation is not clean.
6. **Existing amount/currency logic preserved.** Missing-on-provider, missing-in-ledger, amount and currency mismatches, refunded local rows and pending/failed exclusions retain their existing behavior.
7. **Subscription checkout fee capture.** Verified Paystack `fees` are persisted on the local `paystack_transactions.provider_fee_minor` column (NULL means unknown, never assumed zero) and posted as a balanced, idempotent `payment_fee` journal (`provider_fees` debit / `cash` credit) after settlement. A replay or following webhook does not post the fee twice; rejected/out-of-range fee evidence is left unknown for reconciliation. This closes the subscription-checkout gap described in item 3.
8. **Migration:** `20270114_paystack_fee_evidence.sql` adds nullable `paystack_transactions.provider_fee_minor`. Applied locally (recorded migrations now 34; 135 public tables). No RLS change.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Secret scan | PASS (451 files scanned) |
| Reconciliation domain tests | 9/9 PASS, including verified-fee-equal, fee mismatch, remote fee with missing local evidence, and both-unknown cases |
| Subscription fee-capture DB test | 1/1 PASS — fee stored, balanced separate expense journal, idempotent on replay |
| CLI load/argument check | PASS — reconciliation script imports and enforces its argument usage (intentional exit 1 for an unknown flag) |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **249 tests, 249 pass, 0 fail, 0 skipped** (333.9s) after a transient unrelated fixture-cleanup deadlock on the first attempt; the affected credit-consumption suite then passed 12/12 and the full rerun passed |

No live Paystack API call was made and no provider statement was imported. The exact provider response fields (`fees`, settlement references) still require sandbox/live verification before fee reconciliation can be called production-ready.

## Remaining

- Subscription checkout now captures verified provider fees and posts the separate expense journal. Credit-pack, marketplace, seat-purchase, manual sandbox and automatic top-up settlement paths still do not capture/post provider fees; extend the same verified-fee capture to those paths.
- Provider settlement/payout references, actual net settled amounts, and statement import are not reconciled beyond totals.
- Reconciliation output is CLI JSON, not a persisted finance report or admin workspace.
- Revenue recognition, live provider certification, and external launch evidence remain open.
