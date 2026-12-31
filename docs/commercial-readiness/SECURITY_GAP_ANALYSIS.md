# Tessera — Security Gap Analysis

Baseline: OWASP ASVS 5.0 verification categories used as an organizing framework; no claim of completed ASVS verification or certification is made.

## Controls verified in repository / local testing

- **Authentication:** WorkOS primary email/password/Google/SSO/magic links, Firebase ID-token fallback, sandbox tokens pinned to synthetic demo org, signed HS256 session JWT, TOTP MFA challenge with single-use and time-step replay prevention, WebAuthn passkey APIs, password reset non-enumerating endpoints.
- **Authorization:** server-resolved actor and organization, role gates (`member`, `relationship_manager`, `org_admin`, `platform_admin`), platform prefix guard, org-support exception, tenant lock gate, account pending-deletion gate, default-deny feature/seat/usage gates.
- **Tenant isolation:** per-request exclusive pg client with `app.tenant_id` reset after response; explicit bypass helper with role reset; RLS policy deployment script; negative isolation proof tests in earlier audits; production right role still must be verified.
- **Input/transport:** Zod validation, JSON body limit 1mb, escaped JSON (`json escape`), CORS allowlist, security headers (`nosniff`, referrer policy, permissions policy, HSTS in production), no-store API responses, rate limiter with proxy-aware IP and bounded pruning.
- **Outbound safety:** `validateExternalUrl`/`assertSafeOutboundUrl` blocks private/loopback/metadata IPs after DNS resolution; signed A2A payloads with timestamp/nonce replay window; OAuth token cache tests.
- **Webhooks:** Paystack HMAC-SHA512 over raw bytes with timestamp/secret verification, idempotent event claim, currency/amount validation; WorkOS HMAC-SHA256 timestamp replay check. Invalid signatures are rejected before processing.
- **Audit:** SHA-256 hash-chained audit events with advisory-lock serialized appends and org verification endpoint; security events for auth failures and billing mismatch.
- **Secrets/supply chain:** `.env` not tracked; secret scan script in CI; SBOM generation; dependency audit clean at high; encryption-at-rest helpers for webhook/OAuth secrets and TOTP seeds when keys configured.

## Encryption hardening added 2026-12-31

- **Transport:** production configuration now fails closed unless `SQL_SSL` is `require`, `verify-ca` or `verify-full`; Render production runs `SQL_SSL=require` (TLS 1.3 to the internally self-signed Postgres endpoint). Node TLS clients use TLS 1.2 minimum. Shared TLS helper covers app pool, system client, migrations/RLS, re-encryption and finance scripts with optional `SQL_SSL_CA`. A2A agent-card URLs are validated HTTPS/SSRF-safe before discovery; OAuth callback fetches refuse redirects and time out; session/referral cookies are Secure in production (Better Auth explicitly configured for Secure cookies).
- **At rest:** AES-256-GCM v2 envelopes now use HKDF-SHA256 purpose-derived keys and AAD. Coverage: TOTP seeds, webhook signing + previous signing secrets, remote-agent OAuth client secrets, email-outbox bodies (row+part AAD, cleared after sent/dead-letter), and saved Paystack credentials (`payment_methods.provider_method_ref_enc`; `subscriptions.paystack_email_token_enc`, with stable SHA-256 lookup hashes instead of plaintext reusable values). Legacy v1/plaintext rows are dual-read and migrated via `scripts/reencrypt-secrets.ts --apply` and `scripts/backfill-at-rest-encryption.ts --apply`; `previous_signing_secret` is covered and undecryptable rows fail the rotation run.
- **Verification:** production Postgres internal endpoint accepts TLS 1.3 (`require` works; its internal certificate is self-signed, so CA/hostname verification fails with `rejectUnauthorized:true`; external endpoint verifies with public CA). Unit tests cover TLS mode validation, envelope purpose/AAD/tamper, legacy v1 read, rotation including `previous_signing_secret`, undecryptable reporting, outbox AAD, and Paystack at-rest helpers. DNS-pinned outbound guard already enforced HTTPS certificate verification.
- **Not yet covered by application-level encryption:** `better_auth_session.token` and latent `better_auth_account` OAuth token columns, general PII/relationship content, and webhook retry payloads rely on database access controls plus Render-managed storage encryption. Password hashing remains scrypt N=16384,r=8,p=1 (below the OWASP-recommended scrypt work factor; upgrade with rehash-on-login is a follow-up). Provider backup retention/encryption contract and off-site restore still need provider evidence.

## Open security gaps and required evidence

| ID | Severity | Gap | Required closure |
|---|---|---|---|
| SG-01 | P0 | Independent penetration test / DAST not performed | Scope web app + API + tenant isolation + consent flow; execute, remediate critical/high, retest; store redacted report in evidence room |
| SG-02 | P0 | Production database runtime role may be superuser | Verify `rolsuper=false`, `rolbypassrls=false` for `SQL_USER` in Render; apply RLS/grants; rotate credentials; prove unset tenant sees zero rows |
| SG-03 | P1 | Production `WEBHOOK_SECRET_ENCRYPTION_KEY` / `MFA_SECRET_ENCRYPTION_KEY` presence unverified | Set keys via secret store; startup should warn/fail for missing encryption in production once keys are provisioned; verify TOTP enroll and webhook secret encryption on live |
| SG-04 | P1 | WorkOS webhook does not reconcile deprovisioning | Verify WorkOS event payloads live and add deactivation/membership revocation handling; bound session JWT TTL (current 3600s) |
| SG-05 | P1 | Privileged-access workflow (purpose-bound support access, break-glass approvals) not productized | Implement support admin access approvals/logging and quarterly access review; document emergency access |
| SG-06 | P1 | Multi-instance rate-limit and challenge stores | Shared store plus load test before horizontal scaling |
| SG-07 | P2 | CSP not set; frame embedding intentionally omitted for preview | Deploy CSP report-first in production after asset audit; confirm preview iframe requirement with product owner |
| SG-08 | P2 | Signed release artifacts/container scanning not in pipeline | Add GitHub provenance/attestation, container scan if containerizing, IaC scan for Terraform |
| SG-09 | P2 | No formal vulnerability remediation SLA | Adopt severity SLA (critical 24h, high 7d, medium 30d, low 90d) and tracked register |
| SG-10 | P2 | Child-table RLS gap | Add parent-join RLS policies and cross-tenant test suite |

## Security assertions that must NOT be made

- Do not claim SOC 2 Type II, ISO 27001, GDPR certification, pen-test pass, or “military-grade” security.
- Do not claim RLS is fully effective in production until SG-02 is evidenced.
- Do not claim e2e encryption; data is encrypted in transit and provider-managed at rest where supported, with application-level encryption only for specific secrets where configured.
- Do not claim every column is application-encrypted, and do not claim verified TLS certificate chains for the Render internal Postgres link while `SQL_SSL=require` is used (it is encrypted, but the internal certificate is self-signed; use `verify-full` + CA where verifiable).
- Do not treat the backfill as complete until `scripts/backfill-at-rest-encryption.ts --apply` reports `migrated: 0` / `problems: 0` and the Render SQL log shows `SQL_SSL=require`.
