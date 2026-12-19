# Agentic Architecture — Tessera

## 1. Eight Specialized Agents
Tessera never uses a single uncontrolled monolithic agent:
1. **User Relationship Agent** — Translates objectives into actionable briefings with explicit source citations.
2. **Intent Structuring Agent** — Parses natural-language goals into structured fields, missing-field prompts, and conflict flags (cannot alter active authorization policies).
3. **Discovery Agent** — Runs scoped searches across permitted internal, graph, and federated sources.
4. **Match Evaluation Agent** — Synthesizes explainable rationale strictly from permitted signals (cannot authorize disclosure).
5. **Relationship Context Agent** — Evaluates source provenance, freshness, and valid intermediary paths.
6. **Consent Coordination Agent** — Drafts anonymized proposal summaries and tracks deadlines (authorization is always decided by deterministic backend policy services).
7. **Introduction Coordination Agent** — Prepares approved introduction briefs, shared topics, and follow-up reminders.
8. **Enterprise Governance Agent** — Summarizes audit activity, surfaces policy conflicts and stale integrations (cannot override access controls).

## 2. Bounded Autonomy Levels (No Unrestricted Mode)
- **Level 0 — Manual:** Analyzes only on explicit user trigger.
- **Level 1 — Assisted Discovery:** Discovers and recommends opportunities; zero external agent communication.
- **Level 2 — Private Agent Negotiation:** Sends limited, purpose-bound scoped queries to trusted remote agents via A2A; cannot approve disclosures or introductions.
- **Level 3 — Conditional Orchestration:** Executes pre-approved administrative tasks (e.g., drafting briefs, creating reminders) within explicit boundaries; every external introduction still requires human approval.

## 3. Orchestration Safeguards
- Server-side provider-agnostic AI wrapper (`src/server/services/ai.ts`) using `@google/genai` `ai.interactions.create` (`gemini-helium`, `store: false`, schema-constrained JSON `response_format`).
- Every run records `agent_tasks` with trace ID, prompt/model version, token budget usage, status, and deterministic `policy_check_result`.
- Per-tenant usage limits, cancellation, pause/kill switch, and honest error propagation when the upstream model is unavailable.

## 4. Strict Separation: A2A vs MCP
- **A2A Gateway (`/api/v1/a2a/*`):** Inter-agent communication across organizations. Validates remote Agent Card, checks endpoint against SSRF allowlist/private-IP blocklist, requires explicit trust-policy approval, signs payloads with HMAC-SHA256 + timestamp + single-use nonce (replay window 5 minutes), enforces strict payload size and schema validation, and never sends credentials, private memories, or contact databases. Includes an independently operated local test agent (`/api/a2a/remote-test-agent`) for verifiable end-to-end testing.
- **MCP Tool Layer (`/api/v1/mcp/*`):** Internal/enterprise tool access (CRM lookup, calendar availability, graph query, relationship brief). Every call passes through `evaluatePolicy()` against the agent's explicit `agent_authorizations` and logs `agent_tool_calls`.
