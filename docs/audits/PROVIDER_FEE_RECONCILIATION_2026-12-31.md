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
9. **Remaining one-off and seat paths use the same capture/posting rule.** Credit-pack, marketplace and extra-seat settlement now accept fee evidence from both server verification and signed `charge.success` webhook settlement. The shared validator accepts only finite fees between zero and the captured amount; the fee is stored on the transaction and posted once through the shared idempotent `payment_fee` journal after the existing gross settlement entries. A marketplace webhook test with a 100-minor fee verifies the resulting `provider_fees` debit and `cash` credit.
10. **Automatic top-up carries and posts fee evidence.** The stored-method charge result now includes a fee when the provider confirms one. `credit_auto_topup_attempts.provider_fee_minor` stores it (NULL if unknown); settlement posts the shared `payment_fee` journal inside the same transaction as the credit lot, wallet update, and gross cash/deferred-revenue entry. An operator resolving an unknown attempt may optionally supply the provider-verified fee; it is validated against the charged amount before posting. A confirmed top-up with a 75-minor fee produces `provider_fees` debit 75 / `cash` credit 75; a resolved unknown attempt with a 50-minor fee posts likewise.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Secret scan | PASS (453 files scanned) |
| Reconciliation domain tests | 9/9 PASS, including verified-fee-equal, fee mismatch, remote fee with missing local evidence, and both-unknown cases |
| Subscription fee-capture DB test | 1/1 PASS — fee stored, balanced separate expense journal, idempotent on replay |
| Marketplace webhook fee test | PASS — verified webhook fee posts `provider_fees` debit 100 / `cash` credit 100 alongside the marketplace settlement |
| Combined fee/settlement focused run | 11/11 PASS (business modules, marketplace fulfilment, subscription fees) |
| CLI load/argument check | PASS — reconciliation script imports and enforces its argument usage (intentional exit 1 for an unknown flag) |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **250 tests, 250 pass, 0 fail, 0 skipped** (327.8s) after automatic-top-up fee capture |

No live Paystack API call was made and no provider statement was imported. The exact provider response fields (`fees`, settlement references) still require sandbox/live verification before fee reconciliation can be called production-ready.

## Remaining

- Subscription checkout, credit-pack, marketplace, extra-seat and automatic top-up settlement capture verified fees when the provider supplies them. Synthetic sandbox completions have no real provider fee and remain legitimately unknown. Live confirmation of Paystack's fee fields and all provider-specific branches is still required.
- Provider settlement/payout references, actual net settled amounts, and statement import are not reconciled beyond totals.
- Reconciliation runs are now persisted and exposed in the admin Reconciliation tab; see [RECONCILIATION_REPORTS_2026-12-31.md](./RECONCILIATION_REPORTS_2026-12-31.md). Retention, scheduling, alerting and exports remain open.
- Revenue recognition, live provider certification, and external launch evidence remain open.
