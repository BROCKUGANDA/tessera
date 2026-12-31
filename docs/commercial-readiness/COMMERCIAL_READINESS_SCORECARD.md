# Tessera — Commercial Readiness Scorecard (2026-12-22)

Evidence-based 0–5 scale; no certification assumed.

| Domain | Score | Evidence / gap |
|---|---:|---|
| Auth & identity | 3 | WorkOS/Firebase/SSO/sandbox, MFA TOTP, passkeys, account gate; production crypto/WebAuthn keys set; WorkOS API/authorize/invalid-credential smoke passed; **Magic Auth disabled** in WorkOS + 0 users, so owner/customer live sign-up/verification/passkey/MFA remains unverified |
| Authorization & tenancy | 4 | Production `tessera_app` least-privilege role; **74 RLS tables** (51 tenant + 18 parent-join child + 5 public) verified across 2 orgs with zero failures; 8 global/identity/ops tables documented exceptions |
| Core product/matching/consent | 4 | 18-state consent tests, transactional reveal, explainable matching, sandbox API tests |
| Agent/AI/A2A/MCP | 3 | Policy gates, autonomy clamp, budget, nonce/SSRF/OAuth tests; adversarial/model evaluation and provider DPA verification pending |
| Privacy operations | 3 | Export, revocation, blocks, deletion/cancel/purge, org offboarding/export; production lifecycle run clean; legal/provider offsite backup confirmation pending |
| Billing & commercialization | 3 | Recurring plan/atomic settlement/dunning/cancel; current Paystack-Signature + legacy verification; refund/dispute adjustment ledger + finance export; local signed webhook tests; live account 10 abandoned/0 settled, no paid checkout/renewal verified |
| Support | 3 | Support API/UI, category/priority, SLA targets, support owner configured; threads/attachments and 24×7 rota pending |
| Reliability & observability | 3 | Health check `/api/health`, owner failure alerts, in-process DB alert monitor, persisted SLO samples started, lifecycle clean, smoke 7/7; logical restore + provider PITR (~3m28s) verified; offsite/cross-region and 30-day baseline (ends 2027-01-21) pending |
| Security assurance | 3 | Headers+CSP, rate limits, SSRF guard, audit chain, secret scan, production RLS proof, current webhook signature support; independent pen test/DAST absent |
| CI/supply chain | 3 | Local lint/tests/build/secret scan/audit/SBOM pass; GitHub-hosted CI blocked by external account billing lock; signed releases/container scan absent |
| Legal/procurement | 2 | Draft templates + trust pages; qualified review outstanding |
| Certification | 1 | NIST/ASVS/ISO/SOC2 readiness only; no independent assessment |
| **Overall** | **3.1 / 5** | Strong production hardening and verified tenant isolation; external legal, independent assurance, live auth/payment, offsite DR and 30-day measurement gates remain |

## Current-session evidence note (2026-12-22)

Local startup configuration checks and evidence were added in [the session hardening record](./evidence/engineering/STARTUP_CONFIG_VALIDATION_2026-12-22.md). The historic domain scores and release-gate dispositions above were not recalculated: this pass did not deploy, repeat live-service checks, or establish new commercial/security assurance evidence.

**2026-12-31 update:** condition-level implementation/test evidence for the commercialisation plan now lives in the [acceptance matrix](./ACCEPTANCE_MATRIX_2026-12-31.md) (WP0–WP5 rows with Verified / Partial / External-blocker statuses). Scores and gate dispositions above remain unchanged and undated-forward; no gate is upgraded by the matrix.

| Gate | Status | Conditions remaining |
|---|---|---|
| A Controlled pilot | **CONDITIONAL PASS** | WorkOS Magic Auth enablement + real owner sign-up/verification; signed pilot/legal docs; offsite/cross-region backup; final on-call sign-off; disclose limitations |
| B Paid release | **BLOCKED ON EVIDENCE** | Live paid Paystack checkout + recurring/renewal/cancel + refund/dispute flow; final legal contracts; support/on-call sign-off; 30-day SLO baseline (ends 2027-01-21); tax rates/filings + payout statement |
| C Enterprise GA | **BLOCKED** | Independent pen test + remediation/retest; SOC 2/ISO examination; offsite/cross-region DR; live SSO/SCIM with customer IdP; procurement pack; legal/privacy approvals; hosted CI billing fix |
