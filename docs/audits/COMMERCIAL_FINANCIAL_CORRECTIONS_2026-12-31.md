# Commercial financial corrections — 2026-12-31

**Scope:** refund and dispute corrections, credit-note integrity, invoice payment idempotency, transactional ledger posting, webhook redelivery, customer invoice visibility, and two-person finance resolution of unknown provider refund outcomes.

**Baseline:** `5c1e86b` (verified baseline; 235 serialized tests passed).
**Slices:** `5cb2d20`, `8005dba`, `4255c31`, and the two-person finance-resolution workflow.

## Implemented

1. **Ledger posting participates in the caller's transaction.** `postLedgerEvent()` accepts an existing transaction, takes an advisory lock per organisation/idempotency key, and only then checks for an existing journal. Invoice issuance, payment recording, and credit-note issuance now commit their business record and balanced journal in one transaction.
2. **Payments are idempotent.** `recordPayment()` refuses to increment an invoice again when the payment reference is already in the ledger. The invoice immutability trigger permits only a first-time provider-reference link; later changes remain forbidden.
3. **Credit notes are source-idempotent and cumulative-capped.** Each note can carry a provider source reference, unique per organisation. Replaying the same source returns the original note; a different amount or invoice on that source is rejected. Total issued credit notes cannot exceed the invoice's paid total. Issued notes are immutable at the database layer.
4. **Refunds and disputes correct, rather than erase, the payment record.** A processed refund or lost dispute issues a credit note and posts `refunds` / `cash` entries. The issued invoice stays paid; it is not voided. A partial correction leaves the subscription active. Only recovery of the full paid total revokes access, and that change is audited. Repeated deliveries converge on one credit note.
5. **Provider event and provider object identities are separate.** Refund/dispute events are credited once per provider object, so repeated events for one partial dispute do not add up, while two distinct partial disputes on the same payment do. Refund request reservations retain their local idempotency key.
6. **Authentic legacy webhook retries reach the idempotency layer.** The legacy `X-Paystack-Signature` verifier no longer rejects an authentic repeated payload before the durable `webhook_events` claim can return `duplicate: true`. Tampered signatures still fail, the timestamped signing scheme still checks freshness, and the event store remains the single-effect boundary. This was found by a repeat-delivery regression test.
7. **Customers can see corrections.** Billing overview, invoice list, and invoice detail return `creditNotes` and `creditedMinor`; the Billing & Subscription invoice view shows the credited amount, net amount, and each credit note with its reason.
8. **Admin refund intents are safe to retry.** The server-side refund endpoints require an explicit idempotency key. The commercial admin dialog creates one key per refund intent and reuses it across MFA/network retries, rotating it only when the amount or reason changes. The dialog no longer claims every refund revokes access, and unresolved provider outcomes are prominently flagged for reconciliation rather than resubmission.
9. **Unknown provider refund outcomes have a two-person finance workflow.** An unexpired, MFA-step-up-authenticated platform administrator can create a resolution request for a refund reserved after a provider timeout, citing a provider dashboard/settlement reference. Creation changes no money, credit note, invoice, or access state. A different platform administrator must approve or reject it, also with MFA step-up. Rejection leaves the reservation unresolved. Approval either releases the reservation when the provider confirms no refund occurred, or confirms a provider refund using the provider object id: the adjustment becomes processed, a credit note and balanced ledger entry commit in the same transaction, and full recovery revokes access only after commit. A single pending request and request idempotency keys prevent competing proposals; requester approval is refused server-side. The admin Invoices section exposes both the queue and the decision dialogs.

## Migrations

Forward-only, applied to the local PostgreSQL 17 test database (recorded migrations now 27):

- `20270103_financial_corrections.sql`: provider event link and credit-note source reference with unique indexes.
- `20270104_invoice_payment_link.sql`: first-time payment-reference linkage without relaxing other issued-invoice immutability.
- `20270105_credit_note_immutability.sql`: reject updates/deletes of issued credit notes.
- `20270106_billing_adjustment_provider_object.sql`: preserve provider refund/dispute object identity.
- `20270107_finance_reconciliation.sql`: finance resolution cases, unique idempotency, one pending case per adjustment, and action/provider-object constraints. The new table has `tenant_isolation` RLS and is included in the platform read policy.

## Verification

| Check | Result |
|---|---|
| `npm run lint` | PASS |
| `npm run build` | PASS (client + SSR bundles) |
| `npm run security:scan` | PASS (427 files scanned) |
| New financial-correction DB suite | 5/5 PASS: credit-note cap/idempotency/immutability; invoice/payment idempotency and ledger balances; partial/full refund policy, retries and invoice API; partial/full dispute policy, one credit per provider dispute, repeats and resulting access state; two-person finance resolution, self-approval refusal, rejection/release/confirm, idempotency conflict and full-recovery access state |
| Existing commercial module DB suite | 9/9 PASS |
| Existing commercial admin tests | 9/9 PASS |
| Domain tests | 22/22 PASS (including repeat legacy signature verification) |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **240 tests, 240 pass, 0 fail, 0 skipped** (263.3s) |
| RLS policy check for `finance_resolution_requests` | row security enabled, one `tenant_isolation` ALL policy |

The 239-test full run was recorded at `94b5cff`; after the finance workflow and its migration, the full suite passed 240/240. The local full `db:verify-rls` run is **not** counted as a pass: it fails on pre-existing fixture-polluted tables in this development database, although `finance_resolution_requests` is not among the failures and its RLS/policy metadata was checked directly. A clean-database RLS verification remains required before deployment. The commercial-admin test suite (9/9) and focused database suite (5/5) pass on the final tree.

Fixture cleanup temporarily disables the financial immutability triggers inside a transaction and re-enables them before commit, so the guards remain active for application code and tests. No external provider calls, production mutations, or real charges were performed.

## Not yet closed

- Revenue recognition schedules (annual prepaid cash is still credited to deferred revenue at invoice issue; amortisation is not yet automated) and a report layer separating all requested financial concepts.
- Provider settlement/fee imports and statement-level reconciliation, including provider fees (not yet available in the ledger).
- Runtime dispute case management (the current rows retain event history; provider object identity now supports correct recovery totals).
- Invoice PDF rendering of credit notes. Refund/dispute cases are visible in the admin surfaces but disputes do not yet have the same formal resolution-case workflow as timed-out refunds.
- Live Paystack verification remains an external launch gate. No claim of sandbox or live payment completion is made here.

The next slices are settlement/fee reconciliation or the usage-budget/fulfilment package. Revenue recognition schedules still await a decision on the applicable accounting policy.
