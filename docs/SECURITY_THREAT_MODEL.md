# Security Threat Model — Tessera

## 1. Trust Boundaries
1. **Browser <-> Express API:** All `/api/v1/*` calls require a verified `Authorization: Bearer` token (Firebase ID token verified via `adminAuth.verifyIdToken`). No API keys, DB credentials, or secrets enter the client bundle. No raw bearer tokens are persisted in `localStorage`.
2. **Real Tenants <-> Isolated Demo Sandbox:** Sandbox preview sessions receive a short-lived HMAC-SHA256 signed token held in React memory only, pinned strictly to `organization_id = 'org_demo_meridian'` (`is_demo = true`). Every DB query scopes by server-resolved `organizationId`.
3. **Tessera <-> Remote A2A Agents:** Remote agent cards and responses are treated as **untrusted data**, never trusted instructions.
4. **LLM Outputs <-> Authorization:** Model responses are strictly schema-validated suggestions; `src/domain/policyEngine.ts` and `src/domain/introductionStateMachine.ts` hold sole authority over disclosure and state transitions.

## 2. Threat Controls Matrix
| Threat | Mitigation |
|---|---|
| Cross-tenant exposure / IDOR | Server-side tenant resolution; every query filters by `organization_id`; negative cross-tenant tests verify 403/404. |
| Consent bypass / direct state jump | Server-side 18-state machine; no client-supplied target state accepted; transactional reveal verifies all required approvals match current version. |
| Unilateral identity leak | Server-side `projectProposalForActor()` strips identities until `introduction_active`. |
| Consent / A2A replay | Proposal version lock + terminal status check; A2A nonce table (`a2a_nonces`) with 5-minute timestamp window. |
| Prompt injection | Untrusted text sanitized (`sanitizeUntrustedText`), wrapped strictly in structured data fields, and separated from `system_instruction`. |
| SSRF on A2A endpoints / webhooks | `validateExternalUrl()` restricts schemes to `https:` (plus explicit internal test loopback route only via dedicated flag), blocks private/loopback/link-local/metadata IP ranges. |
| SQL injection | 100% parameterized Drizzle ORM queries. |
| XSS | React JSX safe text bindings; zero `dangerouslySetInnerHTML` for untrusted data. |
| Rejection bypass / spam | Shared `blocks` and `suppression_rules` table consulted by discovery, matching, and proposal creation. |
| Audit tampering | `audit_events` appends SHA-256 `event_hash = sha256(prev_hash + canonical_payload)` with live `/api/v1/org/audit/verify` verification. |
| Rate abuse | Per-IP and per-tenant token bucket limiter (`src/server/middleware/rateLimit.ts`). |

## 3. Compliance Honesty
Tessera implements security-by-design controls and auditability, but does **not** claim third-party certifications (e.g., SOC 2, ISO 27001) or legal compliance attestations without independent completed audits.
