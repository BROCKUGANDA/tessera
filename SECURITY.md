# Security Policy

_Last updated: 2027-01-01_

Tessera is operated by AI Azimara. We welcome good-faith reports from security researchers and customers. This page explains what to test, how to report it, what we will do, and the limits of this policy.

## Contact

Report suspected vulnerabilities privately to **founder@aiazimara.com**.

- Use the subject `Security report — <short title>`.
- Please do **not** open a public GitHub issue, discussion, or pull request that describes a vulnerability, and do not include exploit details in an in-app support ticket. Existing customers who need to alert us through support should say only that they have a security matter and ask for a private channel.
- If you need an encrypted channel, say so in your first message **without** including technical details, and we will arrange one.

## Scope

**In scope**

- The production service at `https://tessera.aiazimara.com`, including its web app and API (`/api/v1`, public auth, webhooks, SCIM, A2A/MCP endpoints).
- Authentication and session handling, authorization and role checks, and multi-tenant isolation.
- Billing and payment flows, consent and introduction flows, and agent/connector execution paths.
- Source code in the public Tessera repository.

**Out of scope**

- Third-party services we use (for example Render, Cloudflare, GitHub, Paystack, Resend, Google/Firebase, Better Auth). Report those to the provider directly.
- Volumetric or denial-of-service testing, load testing, brute-force or credential-stuffing campaigns, spam, and automated scanning that imposes unreasonable load or creates excessive accounts.
- Social engineering, phishing, physical access, and attacks against our staff, customers, or suppliers.
- Issues that require a compromised device, browser extension, or stolen credentials that are already invalid.
- Reports that only show missing optional hardening without a demonstrated security impact, or findings from automated tools that we cannot reproduce.
- Public demonstrations, videos, or write-ups released before we have coordinated disclosure.

## Rules for good-faith research

- Test only with accounts you own or the public demo workspace. Do not access, modify, delete, exfiltrate, or retain another person's or organization's data. If you encounter personal data, stop, do not save it, and tell us.
- Do not test against production in a way that could degrade service, corrupt data, trigger real payments or emails, or lock out other users.
- Do not use social engineering, phishing, or physical intrusion.
- Do not publicly disclose the issue, or publish details that would let others exploit it, until we have agreed a disclosure date.
- Do not demand payment or threaten disclosure or harm.
- Comply with applicable law.

## Safe harbor

Subject to applicable law, we will not pursue civil or criminal action against you, or report you to law enforcement, for good-faith security research that follows this policy. If a third party brings action against you for such research, we will make it clear that the research was conducted in accordance with this policy. This safe harbor does not cover research that violates this policy, harms others, or involves extortion, fraud, or unlawful access. It is not a waiver of any third party's rights.

## What to include

- A short summary and the severity you believe applies.
- The affected URL, component, version, or commit.
- Clear reproduction steps (or a minimal proof of concept) and the impact you observed.
- Timestamps and request IDs where helpful, plus your preferred contact and whether you want credit.
- Do not send passwords, API keys, session tokens, or full customer records. Use redacted examples.

## How we respond

- We aim to acknowledge a report within **2 business days** and complete initial triage within **5 business days**.
- We will agree a severity with you based on evidence and impact, keep you updated on progress, and tell you when a fix is deployed so you can retest.
- We will coordinate disclosure with you. Our default is to publish a short advisory after a fix is available, or after a mutually agreed period (normally no more than 90 days), whichever comes first.

### Severity and remediation targets

These are targets from the time we validate a report and confirm severity. They are best-effort goals, not guarantees; complex issues may take longer, and we will tell you if that happens. Critical issues may be mitigated before a complete fix ships.

| Severity | Examples | Target to remediate or mitigate |
| --- | --- | --- |
| Critical | Unauthenticated long-lived access, cross-tenant read/write of customer data, authentication bypass, remote code execution, payment fraud | 24 hours |
| High | Authenticated privilege escalation, cross-tenant disclosure, stored XSS, bypass of a major security gate | 7 calendar days |
| Medium | Limited-impact issues needing user interaction or special conditions, or narrower data exposure | 30 calendar days |
| Low | Hardening, best-practice, or low-impact information disclosure issues | 90 calendar days |

## No bug bounty, no certification claims

- We do not currently run a paid bug bounty program. We will credit reporters who want credit, once a fix is available.
- This policy is not a warranty or certification, and nothing in it should be read as a claim of SOC 2, ISO 27001, or any other certification, attestation, or completed independent penetration test. We do not claim security properties we have not verified.
- This policy may be updated; the date at the top is the current version.
