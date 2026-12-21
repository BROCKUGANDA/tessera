# Data Flow Diagrams (Text)

## Registration / authentication
`Browser → WorkOS/Firebase → Express auth middleware → Postgres users/members (tenant GUC) → signed session JWT (sessionStorage) → API`.

## Intent / discovery / matching
`User intent + profile → Postgres (tenant-scoped) → deterministic match engine → match candidates/explanations → user review; optional Gemini request (server-side, minimal prompt context, store=false) → schema-validated response → Postgres`.

## Mutual-consent introduction
`Requester proposal → policy/block/suppression checks → anonymous proposal projection → counterparty/connector approvals (version-locked) → transactional transition → introduction_active + room created → separate contact-sharing toggle → messages/meeting scheduling → feedback/audit`.

## Billing
`Org admin → Paystack plan/checkout initialize → Paystack hosted checkout → return verify or signed webhook (HMAC-SHA512 raw body) → deterministic webhook claim → transactional settlement (row lock) → subscription/invoice/audit/notification → Resend receipt. Renewal → Paystack charge.success → customer/subscription resolution → amount/currency validation → ledger + invoice + renewal date`.

## Privacy rights / deletion
`User export → JSON from own records + org export for admins. Deletion request → status pending_deletion + sessions revoked + consents revoked + audit + schedule. Lifecycle job after grace → validate last-admin safeguard → delete personal records/sole org → security event; cancel endpoint restores active before purge.`

## AI / agent / A2A
`User/agent task → policy gate (scope, budget, autonomy, human approval) → approved tool/model call with timeout/audit → task status/retry/DLQ; remote A2A signed request → signature/nonce/SSRF check → allowed remote agent → untrusted response sanitizer → audit.`
