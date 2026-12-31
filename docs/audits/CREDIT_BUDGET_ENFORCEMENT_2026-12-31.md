# Credit budget enforcement — 2026-12-31

**Scope:** turn member/team credit allocations into enforceable spending budgets for credit-funded overage, without changing the shared wallet, credit category order, or expiry rules.

## Implemented

1. **Budgets enforce at the atomic credit-consumption boundary.** When a metered overage needs credits, `consumeCreditsInTransaction` identifies all active personal and team budgets covering the acting member. Every applicable budget must have enough remaining capacity for the full charge. A blocked budget throws before the wallet is debited, so credits, usage events, aggregates, and budget consumption all roll back together.
2. **Personal and team limits both apply.** An active member budget is selected by user id. An active team budget is selected through the member's active organisation membership; a caller may also supply a team explicitly. If a member has both a personal and a team budget, the most restrictive one blocks the charge and the debit is recorded against both. A spender with no applicable active budget is constrained only by the shared wallet. Expired budgets do not restrict spending.
3. **Budget consumption is recorded once per debit.** Every applicable budget receives one `credit_allocation_usages` row keyed by organisation, allocation, and the credit-consumption idempotency key. A replay of the debit returns the prior credit transactions before any budget check or insert, so it cannot consume the budget twice.
4. **Usage release restores budget capacity.** Releasing a reserved usage transaction deletes that usage's budget-consumption rows in the same transaction that refunds the credit lots. Repeating the release is a no-op, and reusing the usage key later charges the budgets again from the restored capacity.
5. **Preflight is budget-aware.** `usageGate` accepts the acting user id and checks applicable budgets when credit-funded overage is needed for the next unit, returning a 402 explanation before route work. The atomic debit remains the final guard. All 21 route call sites for the existing metered gates/consumptions now pass `actor.userId`.
6. **Allocation API and UI show real consumption.** Organisation admins see `usedCredits` and `remainingCredits` per budget. New budgets are checked against unallocated headroom using the *remaining* capacity of existing active budgets, not their original amount, while holding the same wallet/advisory lock as credit consumption.
7. **Copy now matches the product.** Organisation billing labels allocations as Credit budgets, explains personal/team overlap, expiry, and refund release, and lists used/remaining credits. Platform copy and README no longer describe allocations as informational earmarks.

## Data and migration

- Forward migration `20270108_credit_allocation_enforcement.sql` creates `credit_allocation_usages` with organisation/allocation foreign keys, a positive-amount check, a unique key on `(organization_id, allocation_id, idempotency_key)`, and an allocation index. It was applied locally (recorded migrations now 28; 132 public tables).
- The table has RLS enabled with a single `tenant_isolation` ALL policy. `db:apply-rls` reported 81 tenant tables. The full local `db:verify-rls` run remains unreliable on this fixture-polluted development database and is not counted as a pass.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (429 files scanned) |
| New credit-budget DB test | PASS: atomic rejection by a 5-credit personal budget without a wallet debit; one 4-credit debit consumes personal and team budgets once; idempotent replay; budget remaining/refund; reuse after release; unbudgeted spender does not charge member/team budgets |
| Existing credit-consumption DB suite | 12/12 PASS (allowance, overage, insufficient credits, hard limits, replay, concurrency, release, gate preflight, expiry) |
| Combined focused run | 13/13 PASS |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **241 tests, 241 pass, 0 fail, 0 skipped** (302.7s) |

No external payment calls or production mutations were performed. Tests use a disposable local PostgreSQL instance and clean up their fixtures.

## Remaining in this work package

- Marketplace purchases still record orders and statuses but do not have an automatic fulfilment/entitlement consumer. Items are manually fulfilled until a connector-specific fulfilment path exists; the product must not present them as instantly delivered.
- Automatic top-up with explicit stored consent and provider support is not implemented. Without consent/provider capability the option is correctly absent, but the full commercial capability remains open.
- Budgets apply to credit-funded overage on metered routes. Other future direct-spend products must pass the actor into the same credit-consumption boundary.
- Provider settlement/fee reconciliation, revenue recognition policy, Revenue Intelligence, provider certification, and external launch evidence remain open in their respective work packages.
