# Commercial business-key uniqueness — 2026-12-31

**Scope:** enforce commercial identifiers at the database boundary where application-side pre-checks could race.

## Implemented

1. **Purchase-order numbers are unique per organisation**, compared case-insensitively after trimming whitespace. The same PO number remains valid for two different organisations. The index is `uq_purchase_orders_org_po_number_norm` on `(organization_id, lower(btrim(po_number)))`.
2. **White-label custom domains are unique when present**, compared case-insensitively after trimming. Blank and whitespace-only domains are excluded from the unique index so multiple licences without a domain remain valid. The index is `uq_white_label_custom_domain_norm` with `WHERE btrim(custom_domain) <> ''`.
3. **Partner referral codes are unique case-insensitively**, closing the gap where the existing exact-case unique index allowed `ABC` and `abc` to coexist while lookup normalises input to uppercase. The index is `uq_partner_referral_code_norm` on `lower(btrim(referral_code))`.
4. **Existing duplicates are not silently rewritten.** The forward migration aborts with a specific diagnostic for each class of duplicate (purchase order, custom domain, referral code) and does not create the corresponding index until the data is resolved. This avoids merging or renaming commercial records automatically.

## Migration

`20270110_commercial_business_key_uniqueness.sql` was applied locally (recorded migrations now 30; 132 public tables). No table or RLS policy was added. No existing duplicate data required reconciliation in the local database.

## Verification

| Check | Result |
|---|---|
| TypeScript lint | PASS |
| Client + SSR build | PASS |
| Secret scan | PASS (436 files scanned) |
| New business-key DB test | PASS: duplicate PO in the same organisation rejected case-insensitively; same PO in another organisation accepted; duplicate custom domain rejected and blank domains allowed; case-variant referral code rejected |
| Full serialized DB suite (`SQL_PORT=55432 TESSERA_DB_TESTS=1 npm test`) | **243 tests, 243 pass, 0 fail, 0 skipped** (301.8s) |

## Remaining

- Application routes still pre-check and may surface a generic error if a concurrent writer wins the race and the new unique constraint fires; the database now prevents the duplicate regardless. Mapping those rare `23505` cases to a specific 409 can be added with the next API hardening pass.
- Automatic top-up with explicit consent, provider settlement/fee reconciliation, revenue recognition policy, Revenue Intelligence, provider certification, and external launch evidence remain open.
