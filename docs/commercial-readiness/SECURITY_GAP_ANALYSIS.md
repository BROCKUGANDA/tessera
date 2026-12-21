# SECURITY_GAP_ANALYSIS.md
Baseline: OWASP ASVS 5.0.0 referenced as verification baseline (independent assessment still required before Gate C).

Open security gaps:
- RISK-P0-03 secret hygiene (static secrets, throwaway MFA key, prod passkey env absent).
- RISK-P1-01 silent audit swallows.
- RISK-P1-07 CSP/clickjacking headers missing; X-Frame-Options intentionally off for AI Studio embeds (risk accepted for preview; allowlist needed).
- Session token storage in sessionStorage (XSS theft window; mitigated by CSP absence being fixed first) — add httpOnly cookie option seam or document risk accepted with CSP rollout.
- Suspicious-login detection (geo/IP/new-device) absent — ASVS 5.1; recordSecurityEvent exists for token failures only.
- Account lockout/credential-stuffing: IP rate limits only; per-account throttling absent.
- SSO IdP-initiated flows / certificate expiry detection unaudited (AUDIT_EDGE gap 4) — Enterprise SAML readiness requires it; SCIM bearer exists.
- Supply chain: npm audit non-blocking (P1-08); lockfile verification/SBOM job absent in CI (prior evidence sbom.cdx.json exists untracked).
- DAST/SAST: only tsc + npm audit; no semgrep/DAST in CI; pentest required before Gate C (independent).
- Admin access: platform ops page exists; platform_admin grant via INITIAL_ADMIN_EMAIL verified-email match — review blast radius; break-glass procedure missing.
- Webhook verification: paystack HMAC-SHA512 raw bytes verified; workos HMAC-SHA256 verified; idempotency keys present (alreadyProcessed) — retest in Phase 3.
- Replay: A2A nonce window 300s with prune (delete `.catch(()=>{})` P1-01); TOTP replay tests pass.
