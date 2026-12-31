# Explicit-consent credit auto top-up — 2026-12-31

**Scope:** optional automatic purchase of a credit package when usable credits fall to a configured threshold, using an active stored card authorization and explicit workspace-admin consent.

## Implemented

1. **Explicit consent mandate.** Workspace admins configure one mandate per organisation: credit package, active reusable Paystack card, trigger threshold, receipt email, monthly attempt limit (1–20), and monthly maximum spend in minor units. Enabling requires a fresh consent confirmation in the request and records consent version, timestamp, and actor. Disabling requires no consent, stops future charges, and keeps the mandate and attempt history. Both enabling and disabling append audit events.
2. **Consent demo and validation.** The UI shows current usable credits, active card methods and packages, explains the trigger/limits and that charges are final once verified, requires an explicit checkbox before enabling, and displays recent automatic attempts with statuses. Enabling is rejected without consent, an active package, an organisation-owned reusable card authorization, and a spend limit covering at least one package.
3. **Provider boundary.** The payment-provider interface now has an optional `chargeStoredMethod` capability. The Paystack adapter parses an organisation-scoped stored authorization reference, rejects sandbox methods, and calls Paystack's `transaction/charge_authorization` endpoint. Only an explicit provider `success` is authoritative; HTTP/network ambiguity returns `unknown`; declines return `failed`.
4. **Safe worker execution.** The lifecycle sweep is **disabled unless `BILLING_AUTO_TOPUP_ENABLED=true`** and additionally requires an enabled, consented mandate. A charge is attempted only when usable credits are at or below the threshold, the month's attempt count and spend limit allow it, no pending/unknown attempt exists, the package is still active, and the stored method remains active and reusable.
5. **No blind retry loop.** Failed attempts consume one of the monthly attempts and grant no credits. A failed attempt cannot be retried endlessly. An `unknown` outcome grants no credits, records the provider response, and blocks all further automatic attempts for that organisation until reconciled. One open attempt per organisation is enforced by a partial unique index plus an advisory lock before creation.
6. **Atomic grant after authoritative success.** After provider confirmation, the purchased credit lot, wallet update, cash/deferred-revenue journal, and attempt success state commit in one database transaction. If that local settlement fails, the attempt is marked unknown and blocked for reconciliation; no further automatic charge occurs.
7. **Explicit operator configuration remains visible.** The attempt and mandate records are retained; unknown outcomes and audit summaries are traceable by attempt reference. No real provider charge is made when the worker flag is absent.
8. **Unknown attempts have an MFA-protected operator resolution path.** A platform administrator verifies the provider evidence, enters an evidence reference and note, and chooses either to confirm that the charge succeeded or confirm that it failed. Confirming success settles the attempt through the same atomic credit-lot + wallet + ledger helper used by the worker, grants exactly the snapshotted credits, records the resolution metadata and never calls the provider again. Confirming failure closes the attempt with no credit grant. Only `unknown` attempts can be resolved; attempts also require MFA step-up and are refused in sandbox. The commercial console lists attempts with statuses, provider response, resolution evidence and controls, and the admin overview returns the attempt list.
9. **Verified provider fee evidence is preserved and posted.** A successful stored-method charge result may include the provider fee. Attempts store it in `provider_fee_minor` (NULL unknown); settlement posts the shared `payment_fee` journal (`provider_fees` debit / `cash` credit) in the same credit-settlement transaction. Finance resolution may optionally supply a verified fee when confirming success; blank stays unknown and zero is accepted only as explicit evidence. The fee is validated against the charged amount.

## Migrations

`20270111_credit_auto_topup.sql` creates `credit_auto_topup_mandates` and `credit_auto_topup_attempts`, their check constraints, the unique open-attempt partial index, and an attempt lookup index. Applied locally (recorded migrations now 31; 134 public tables). Both tables have RLS enabled with a `tenant_isolation` ALL policy.

`20270112_auto_topup_resolution.sql` adds resolution actor, timestamp, evidence reference and note columns to attempts. Applied locally (recorded migrations now 32; 134 public tables).

`20270115_auto_topup_fee_evidence.sql` adds nullable `provider_fee_minor` to attempts. Applied locally (recorded migrations now 35; 135 public tables).

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (440 files scanned) |
| Auto top-up DB test | PASS: enabling without consent rejected; explicit consent enables; one stub-provider charge with a 75-minor fee adds purchased credits, cash/deferred revenue and provider_fees/cash fee entries; monthly attempt limit prevents a second charge; provider `unknown` grants no credits and blocks the next attempt; finance confirmation with a 50-minor verified fee grants exactly the snapshotted credits and posts the fee without another provider call; disabling stops future attempts |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **250 tests, 250 pass, 0 fail, 0 skipped** (327.8s) |
| RLS metadata check on both new tables | row security enabled, one `tenant_isolation` ALL policy each |

The full local `db:verify-rls` run still fails on pre-existing fixture-polluted tables in this development database and is not counted as a pass. No live Paystack call, live charge, or production mutation was performed; the provider request was exercised only through a stub in tests.

## Launch limits

- Real automatic charging requires live Paystack credentials, provider approval for stored-authorization charges, final customer consent/consumer terms, and sandbox-then-live verification of the actual `charge_authorization` response and any SCA/OTP branch. Until verified, the worker remains off by default.
- Auto top-up resolution requires a single MFA-stepped-up platform administrator; unlike the refund finance queue it does not yet enforce a different second approver. Provider-verified evidence is mandatory and audited, but adding dual approval would strengthen high-value cases.
- Provider settlement/fee reconciliation, revenue recognition policy, Revenue Intelligence, provider certification, and external launch evidence remain open.
