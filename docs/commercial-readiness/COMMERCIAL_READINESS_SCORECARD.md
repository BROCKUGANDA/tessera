# Tessera — Commercial Readiness Scorecard (2026-12-22)

Evidence-based 0–5 scale; no certification assumed.

| Domain | Score | Evidence / gap |
|---|---:|---|
| Auth & identity | 3 | WorkOS/Firebase/SSO/sandbox, MFA TOTP, passkeys, account gate; production keys + WebAuthn configured; WorkOS API/authorize/invalid-credential smoke passed; live user sign-up/profile/MFA/passkey round-trip pending (0 WorkOS users) |
| Authorization & tenancy | 4 | Server actor/role/tenant scoping; production `tessera_app` least-privilege role (`rolsuper/rolbypassrls/rolcreaterole=false`); RLS proof passed on 50 tenant + 5 public tables across 2 orgs; 25 child/global tables without `organization_id` remain (CR-013) |
| Core product/matching/consent | 4 | 18-state consent tests, transactional reveal, explainable matching, sandbox API tests |
| Agent/AI/A2A/MCP | 3 | Policy gates, autonomy clamp, budget, nonce/SSRF/OAuth tests; adversarial/model evaluation and provider DPA verification pending |
| Privacy operations | 3 | Export, revocation, blocks, deletion/cancel/purge, org offboarding/export; production lifecycle run clean; legal/backup provider confirmation pending |
| Billing & commercialization | 3 | Paystack recurring plans, atomic settlement, webhook idempotency/amount checks, invoices, dunning/cancel; local signed webhook pass; production live list 10 abandoned/0 settled; live paid transaction/renewal pending |
| Support | 3 | Support API/UI, category/priority, SLA targets, email/audit; support owner configured (`otemaach@gmail.com`); threads/attachments and 24×7 rota pending |
| Reliability & observability | 3 | Render health check `/api/health`, owner failure notifications, in-process DB health alert monitor, lifecycle worker enabled, smoke 7/7, logical restore drill passed; provider backup/PITR/offsite restore and 30-day SLO baseline pending |
| Security assurance | 3 | Headers + CSP, rate limits, SSRF guard, audit chain, secret scan, production RLS proof, production crypto keys; independent pen test/DAST absent |
| CI/supply chain | 3 | Local lint/tests/build/secret scan/audit/SBOM pass; GitHub-hosted CI blocked by external account billing lock; signed releases/container scan absent |
| Legal/procurement | 2 | Draft templates + trust pages; qualified review outstanding |
| Certification | 1 | NIST/ASVS/ISO/SOC2 readiness only; no independent assessment |
| **Overall** | **3.0 / 5** | Strong production hardening and verified tenant isolation; external legal, independent assurance, live paid acquisition and 30-day measurement gates remain |

| Gate | Status | Conditions remaining |
|---|---|---|
| A Controlled pilot | **CONDITIONAL PASS** | Provider backup/PITR/offsite confirmation; signed pilot/legal docs; first real owner/customer auth+email verification; CR-013 child-table RLS; disclose limitations |
| B Paid release | **BLOCKED ON EVIDENCE** | Live paid Paystack transaction + recurring cycle; final legal contracts; support/on-call ownership sign-off; 30-day SLO baseline (started 2026-12-22, ends 2027-01-21); real-settlement reconciliation + refund/dispute/tax handling |
| C Enterprise GA | **BLOCKED** | Independent pen test + critical remediation/retest; SOC 2/ISO readiness/examination; full RLS/offsite DR proof; live SSO/SCIM with customer IdP; procurement pack; legal/privacy approvals |
