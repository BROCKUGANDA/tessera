# Marketplace fulfilment — 2026-12-31

**Scope:** make marketplace delivery explicit and enforceable, automate grants where a platform feature can be provisioned safely, revoke grants on recorded refunds, and stop selling recurring listings through one-off checkout.

## Implemented

1. **Every listing declares fulfilment.** Listings are `manual` by default or `entitlement`. An entitlement listing must name one known plan-level feature from `PLAN_FEATURE_MIN_PLAN`; arbitrary entitlement keys are rejected. Listings are one-time only because recurring marketplace billing is not implemented. Public listings and checkout also enforce one-time pricing, so pre-existing monthly listings cannot be sold through one-off checkout.
2. **Purchases carry delivery state.** A purchase records `fulfilment_status` (`unfulfilled` or `fulfilled`), `fulfilled_at`, the granted `entitlement_id`, and a fulfilment reference. A manual listing stays `active` with `fulfilment_status=unfulfilled` until an operator delivers it. Marking a manual purchase fulfilled records the delivery rather than pretending an automatic grant occurred.
3. **Automatic fulfilment occurs during verified settlement.** The shared marketplace settlement transaction creates or reuses the purchase and calls the fulfilment service. For an entitlement listing it inserts the feature grant and marks the purchase fulfilled in the same transaction; for manual listings it makes no grant. The service is idempotent, so retrying fulfilment returns the existing grant without creating a second entitlement.
4. **Signed settlement is covered end to end.** A test sends a signed `charge.success` webhook for an entitlement listing and verifies that the purchase becomes fulfilled and the entitlement becomes active through the tenant-scoped resolver.
5. **Fulfilment cannot precede payment.** The purchase state machine now allows `pending → active` only. Fulfilment requires an active purchase. Automatic fulfilment checks the same rule, so quoting or manually granting a feature for an unpaid pending order is refused.
6. **Refund-state changes revoke the grant.** Moving a purchase to `refunded` requires a processed provider refund adjustment for that purchase's payment reference. The transaction disables and dates out the linked entitlement. A purchase restored to nothing can no longer reopen because refunded is terminal.
7. **Entitlement precedence now favours the newest decision.** Overrides were previously applied newest-first and then overwritten by older rows, so an old grant could beat a newer revocation. They now apply oldest to newest. Marketplace grants also use an effective-from instant safely before the resolver's check to avoid DB-session/application clock skew around the insert moment.
8. **Customer and admin copy reflects delivery.** Customers see whether a listing is manual or automatic, which feature automatic fulfilment grants, and whether each purchase is delivered or awaiting fulfilment. Administrators choose manual or automatic grant (with a known feature) when creating a listing, and see delivery state and fulfilment references on purchases.

## Migration

`20270109_marketplace_fulfilment.sql` adds listing fulfilment mode/feature key and purchase fulfilment fields, constraints for the allowed values, and a fulfilment-status index. It was applied locally (recorded migrations now 29; 132 public tables). No new tenant table or RLS policy was introduced.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (433 files scanned) |
| Marketplace fulfilment DB test | PASS: free plan lacks the feature; one verified automatic grant activates it; retry does not duplicate the grant; manual listing remains awaiting delivery; invalid feature is refused; newer revocation wins; signed settlement webhook fulfils and grants |
| Commercial module DB suite | 9/9 PASS |
| Combined focused run | 10/10 PASS |
| Commercial admin tests | 9/9 PASS (including `pending → fulfilled` rejection) |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **242 tests, 242 pass, 0 fail, 0 skipped** (320.9s) |

No external provider calls or production mutations were performed. Fixture cleanup temporarily disables the financial-ledger immutability trigger inside a transaction and re-enables it before commit.

## Remaining

- Third-party connector delivery still needs a connector-specific adapter. Until one exists it is manual and is labelled as manual; the system does not claim instant delivery for those listings.
- Automatic top-up with explicit stored consent and provider support remains unimplemented.
- Provider settlement/fee reconciliation, revenue recognition policy, Revenue Intelligence, live provider certification, and external launch evidence remain open in their work packages.
