# Release Gate Status

**Assessed:** 2026-12-22 (after deploy `dep-dcksmvp42hec739117ng` at code commit `a8a0804`; production schema 84 tables with zero drift vs local after the `webauthn_challenges` migration).

| Gate | Status | Supporting evidence | Outstanding conditions |
|---|---|---|---|
| **A — Controlled commercial pilot** | **CONDITIONAL PASS** | Production RLS proof (74 RLS tables: 51 tenant + 18 parent-join child + 5 public; 0 failures); provider PITR restore + logical restore; crypto/WebAuthn keys; Render health check + owner alerts + DB health monitor + persisted SLO samples; logical/PITR cleanup; support owner; smoke 7/7; Resend smoke accepted | Enable WorkOS Magic Auth/auth methods + real owner/customer sign-up/email verification/passkey/MFA; offsite/cross-region backup + provider retention contract; signed pilot/legal docs; on-call sign-off; disclose limitations/8 identity-table RLS exceptions |
| **B — Paid commercial release** | **BLOCKED ON EVIDENCE** | Paystack code/local webhook tests; current/legacy signature support; refund/dispute ledger + finance export; reconciliation read-only run `reconciled:true` (0 settled/10 abandoned); support/SLA/offboarding | Approved live paid checkout + subscription/renewal/cancel + live refund/dispute; final legal review; support/on-call sign-off; complete 30-day SLO baseline (ends 2027-01-21); tax rates/filings + payout statements |
| **C — Enterprise general availability** | **BLOCKED** | Architecture/controls drafts, SBOM, RLS/tenant proof (with 8 global/identity exceptions), live smoke, headers/CSP, PITR drill | Independent pen test + critical/high retest; SOC 2/ISO examination; offsite/cross-region DR; live SSO/SCIM with customer IdP; identity/global RLS access-governance review; procurement pack; legal/privacy approvals; hosted CI repair |

Gate status is evidence-based; a successful deploy does not waive P0/P1 risks.
