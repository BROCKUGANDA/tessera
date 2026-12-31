# Commercial financial corrections — 2026-12-31

**Scope:** refund and dispute corrections, credit-note integrity, invoice payment idempotency, transactional ledger posting, webhook redelivery, and customer invoice visibility.

**Baseline:** `5c1e86b` (verified baseline; 235 serialized tests passed).
**Slices:** `5cb2d20` and `8005dba`.

## Implemented

1. **Ledger posting participates in the caller's transaction.** `postLedgerEvent()` accepts an existing transaction, takes an advisory lock per organisation/idempotency key, and only then checks for an existing journal. Invoice issuance, payment recording, and credit-note issuance now commit their business record and balanced journal in one transaction.
2. **Payments are idempotent.** `recordPayment()` refuses to increment an invoice again when the payment reference is already in the ledger. The invoice immutability trigger permits only a first-time provider-reference link; later changes remain forbidden.
3. **Credit notes are source-idempotent and cumulative-capped.** Each note can carry a provider source reference, unique per organisation. Replaying the same source returns the original note; a different amount or invoice on that source is rejected. Total issued credit notes cannot exceed the invoice's paid total. Issued notes are immutable at the database layer.
4. **Refunds and disputes correct, rather than erase, the payment record.** A processed refund or lost dispute issues a credit note and posts `refunds` / `cash` entries. The issued invoice stays paid; it is not voided. A partial correction leaves the subscription active. Only recovery of the full paid total revokes access, and that change is audited. Repeated deliveries converge on one credit note.
5. **Provider event and provider object identities are separate.** Refund/dispute events are credited once per provider object, so repeated events for one partial dispute do not add up, while two distinct partial disputes on the same payment do. Refund request reservations retain their local idempotency key.
6. **Authentic legacy webhook retries reach the idempotency layer.** The legacy `X-Paystack-Signature` verifier no longer rejects an authentic repeated payload before the durable `webhook_events` claim can return `duplicate: true`. Tampered signatures still fail, the timestamped signing scheme still checks freshness, and the event store remains the single-effect boundary. This was found by a repeat-delivery regression test.
7. **Customers can see corrections.** Billing overview, invoice list, and invoice detail return `creditNotes` and `creditedMinor`; the Billing & Subscription invoice view shows the credited amount, net amount, and each credit note with its reason.
8. **Admin refund intents are safe to retry.** The server-side refund endpoints require an explicit idempotency key. The commercial admin dialog creates one key per refund intent and reuses it across MFA/network retries, rotating it only when the amount or reason changes. The dialog no longer claims every refund revokes access, and unresolved provider outcomes are prominently flagged for reconciliation rather than resubmission.

## Migrations

Forward-only, applied to the local PostgreSQL 17 test database (recorded migrations now 26):

- `20270103_financial_corrections.sql`: provider event link and credit-note source reference with unique indexes.
- `20270104_invoice_payment_link.sql`: first-time payment-reference linkage without relaxing other issued-invoice immutability.
- `20270105_credit_note_immutability.sql`: reject updates/deletes of issued credit notes.
- `20270106_billing_adjustment_provider_object.sql`: preserve provider refund/dispute object identity.

## Verification

| Check | Result |
|---|---|
| `npm run lint` | PASS |
| `npm run build` | PASS (client + SSR bundles) |
| `npm run security:scan` | PASS (424 files scanned) |
| New financial-correction DB suite | 4/4 PASS: credit-note cap/idempotency/immutability; invoice/payment idempotency and ledger balances; partial/full refund policy, retries and invoice API; partial/full dispute policy, one credit per provider dispute, repeats and resulting access state |
| Existing commercial module DB suite | 9/9 PASS |
| Existing commercial admin tests | 9/9 PASS |
| Domain tests | 22/22 PASS (including repeat legacy signature verification) |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **239 tests, 239 pass, 0 fail, 0 skipped** (241.0s) |

The 239-test full run was recorded at `94b5cff`. The later admin retry-safety changes were verified with TypeScript lint, the client/SSR build, the commercial-admin test suite (9/9) and the focused financial-correction database suite (4/4).

Fixture cleanup temporarily disables the financial immutability triggers inside a transaction and re-enables them before commit, so the guards remain active for application code and tests. No external provider calls, production mutations, or real charges were performed.

## Not yet closed

- Revenue recognition schedules (annual prepaid cash is still credited to deferred revenue at invoice issue; amortisation is not yet automated) and a report layer separating all requested financial concepts.
- Provider settlement/fee imports and an operator reconciliation workflow for unknown refund/dispute outcomes, including dual approval.
- Runtime dispute case management (the current rows retain event history; provider object identity now supports correct recovery totals).
- Invoice PDF rendering of credit notes and admin-facing refund/dispute case screens.
- Live Paystack verification remains an external launch gate. No claim of sandbox or live payment completion is made here.

The next financial slice is revenue recognition and reconciliation, followed by the usage-budget/fulfilment package.
