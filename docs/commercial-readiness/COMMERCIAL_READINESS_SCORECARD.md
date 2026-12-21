# Tessera — Commercial Readiness Scorecard (2026-12-21)

Evidence-based 0–5 scale; no certification assumed.

| Domain | Score | Evidence / gap |
|---|---:|---|
| Auth & identity | 3 | WorkOS/Firebase/SSO/sandbox, MFA TOTP, passkeys, account status gate; live provider matrix pending |
| Authorization & tenancy | 3 | Server actor/role/tenant scoping + RLS script; production least-privilege role unverified (CR-001) |
| Core product/matching/consent | 4 | 18-state consent tests, transactional reveal, explainable matching, sandbox API tests |
| Agent/AI/A2A/MCP | 3 | Policy gates, autonomy clamp, budget, nonce/SSRF/OAuth tests; adversarial/model evaluation pending |
| Privacy operations | 3 | Export, revocation, blocks, deletion/cancel/purge, org offboarding/export; local purge test pass; legal/backup confirmation pending |
| Billing & commercialization | 3 | Paystack recurring plans, atomic settlement, webhook idempotency/amount checks, invoices, dunning/cancel; local signed webhook test passed; live money verification pending |
| Support | 3 | Support API/UI, category/priority, SLA targets, email/audit; threads/attachments pending |
| Reliability & observability | 2 | Health/status/metrics/retry/lifecycle; no measured SLO/alerting/restore drill |
| Security assurance | 3 | Headers, rate limits, SSRF guard, audit chain, secret scan, audit gate; independent pen test absent |
| CI/supply chain | 3 | Lint/tests/build, secret scan, high audit gate, SBOM; signed releases/container scan absent |
| Legal/procurement | 2 | Draft templates + trust pages; qualified review outstanding |
| Certification | 1 | NIST/ASVS/ISO/SOC2 readiness only; no independent assessment |
| **Overall** | **2.6 / 5** | Strong product/local verification; material external gates remain |

| Gate | Status | Conditions |
|---|---|---|
| A Controlled pilot | **CONDITIONAL PASS** | Verify prod least-privilege DB role, backup/restore, signed pilot/legal docs, live auth/email smoke, alerting/on-call |
| B Paid release | **CONDITIONAL PASS / BLOCKED ON EVIDENCE** | Live Paystack transaction/cycle, final legal contracts, support ownership, 30-day SLO baseline, finance reconciliation |
| C Enterprise GA | **BLOCKED** | Independent pen test + critical remediation, SOC2/ISO readiness, prod RLS proof, live SSO/SCIM, DR restore, legal/privacy approvals |
