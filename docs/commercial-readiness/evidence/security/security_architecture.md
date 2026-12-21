# Security Architecture

- **Zero trust service layer:** every `/api/v1` request requires server-verified actor; organization/role resolved from database membership, not client claims except cryptographically signed JWT subject/org followed by live membership check.
- **Tenant isolation:** exclusive pg client per request with transaction-local/connection GUC `app.tenant_id`, reset at response close; platform bypass only via `SET ROLE platform_admin` wrapped in `bypassScope`/`withSystemDb` with forced `RESET ROLE`. RLS policies enabled by script on all `organization_id` tables.
- **Consent authorization:** domain policy/state machine is authoritative; LLM output never grants permission. Human-only scopes refuse autonomous execution; version mismatch/expiry/replay return 409 and security events.
- **Cryptography:** SHA-256 hashed API/SCIM/invitation tokens; SHA-256 audit hash chain; HMAC-SHA256 session JWTs; AES-256-GCM helper for webhook/OAuth secrets and TOTP seeds; HMAC signed A2A payloads; Paystack HMAC-SHA512 raw-byte verification.
- **Transport & headers:** production HSTS, nosniff, referrer policy, permissions policy, CORS allowlist, no-store API, JSON escaping, input validation with Zod, 1MB body cap.
- **Operational:** graceful shutdown, health/status probes, protected Prometheus metrics, log hygiene, secret scan, SBOM, dependency audit.
- **Known architectural gaps:** no static CSP, single-instance in-memory rate/MFA/passkey state, no external WAF rules verified at origin beyond Cloudflare proxy, provider lifecycle webhooks imperfect.
