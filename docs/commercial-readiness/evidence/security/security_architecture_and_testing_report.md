# Security Architecture and Testing Report

## Architecture
Zero-trust server resolution; per-request tenant GUC `app.tenant_id`; wrapper-only bypass (`bypassScope`/`withSystemDb`) with role detection and forced RESET; RLS script; SHA-256 audit chain; HMAC-SHA256 session JWT; AES-256-GCM helpers for configured secrets/TOTP; Paystack HMAC-SHA512 raw body; CORS allowlist; HSTS/nosniff/referrer/permissions headers; JSON escape; Zod validation; 1MB body limit; rate limits; SSRF/DNS guard; no-store API. Gaps: production DB role proof, independent pen test/DAST, CSP, shared challenge/limit store, signed releases.

## Testing executed 2026-12-21
- `npm run lint` PASS.
- `npm test` 50/50 PASS (consent, state machine, MFA TOTP replay, A2A OAuth/SSRF/cache, retries, support SLA, Paystack plan naming).
- `npm run build` PASS.
- `npm run security:scan` PASS (tracked files, public Firebase client config narrowly allowlisted).
- `npm run db:apply-rls` local staging PASS (50 tenant/5 public tables).
- Local lifecycle purge PASS (45-day-old pending user + sole org removed).
- Local signed Paystack webhook test PASS: initial settlement, duplicate replay rejected, subscription link, renewal, amount-mismatch rejected.
- Live probes after deploy: health 200 (`database:connected`, AI configured), unsigned webhook 401 without service crash, unauthorized support 401, root 200.

Not executed: independent pen test/DAST, production least-privilege query, load/adversarial inference/A2A tests, backup restore drill, live provider auth/money transaction verification.
