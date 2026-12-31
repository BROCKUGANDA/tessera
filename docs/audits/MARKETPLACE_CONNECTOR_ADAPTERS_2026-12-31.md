# Marketplace connector fulfilment adapters — 2026-12-31

**Scope:** third-party delivery for marketplace purchases (matrix U6) via a registered-adapter interface, without changing entitlement grants or manual delivery.

## Implemented

1. **Connector mode.** Listings may use `fulfilment_mode = 'connector'` with a `fulfilment_adapter_key` (migration `20270125`, which also extends the mode check constraint from `20270109`). The admin listing-create endpoint validates the key format and requires it for connector listings.
2. **Registry + worker** (`marketplaceConnector.ts`). Deployments register adapters at startup via `registerMarketplaceConnectorAdapter`. `deliverPendingConnectorPurchases` (called from the lifecycle worker, result field `connectorDeliveries`) claims each pending purchase and counts the attempt in a short transaction, then calls the adapter **outside** any transaction with a stable idempotency key (the purchase id), and marks fulfilled only on adapter-confirmed delivery (`connector:<key>:<reference>`). Failures keep the purchase unfulfilled with `fulfilment_last_error` recorded (attempts in `fulfilment_attempts`); unregistered keys are skipped and remain available for the existing manual admin delivery path.
3. **No shipped external adapters.** The registry is empty by default; this slice delivers the interface, the delivery lifecycle, and the persistence — a deployment integrates a concrete third-party system by registering one adapter implementation. Settlement behaviour for `manual` and `entitlement` listings is unchanged (connector purchases settle active/unfulfilled like manual ones until the worker runs).

## Verification

- Pure registry tests: key validation, duplicate/invalid registration rejection.
- DB test: fail-then-retry delivery (attempt counted before the call, error stored, second pass fulfils with attempts=2), unregistered-adapter skip with attempts untouched, fulfilled purchases never redelivered, idempotency key = purchase id observed by the adapter.
- Existing entitlement/manual fulfilment suite still passes unchanged.

## Limits

- No concrete third-party connector ships in-repo; delivery to a real external system begins only when a deployment registers an adapter.
- Connector deliveries cannot be revoked in-repo on refund (the external system owns its state); entitlement revocation is unaffected.
