# API Contracts — Tessera (`/api/v1`)

A live machine-readable OpenAPI 3.1 specification is served at `GET /api/v1/openapi.json`.

## Authentication
- **Real Accounts:** `Authorization: Bearer <Firebase ID Token>` (short-lived token from `user.getIdToken()`).
- **Demo Sandbox:** `POST /api/sandbox/session` issues a short-lived HMAC bearer token held strictly in browser memory, pinned to `org_demo_meridian` (`is_demo = true`).

## Endpoint Groups
- **Public:** `GET /api/health`, `GET /api/v1/openapi.json`, `POST /api/public/contact`
- **Session & Bootstrap:** `GET /api/v1/me`, `POST /api/v1/me/profile`, `POST /api/v1/me/onboarding`, `POST /api/sandbox/session`, `POST /api/sandbox/role` (sandbox-only persona preview switch), `POST /api/sandbox/reset`
- **Home & Briefings:** `GET /api/v1/home`, `POST /api/v1/home/summary` (Gemini)
- **Intentions & Offers:** `GET /api/v1/intents`, `POST /api/v1/intents`, `PATCH /api/v1/intents/:id`, `DELETE /api/v1/intents/:id`, `POST /api/v1/intents/extract` (Gemini), `GET /api/v1/offers`, `POST /api/v1/offers`, `DELETE /api/v1/offers/:id`
- **Discovery & Matches:** `GET /api/v1/discover`, `POST /api/v1/discover/run`, `GET /api/v1/matches`, `GET /api/v1/matches/:id`, `POST /api/v1/matches/:id/feedback`, `POST /api/v1/matches/:id/explain` (Gemini)
- **Network Graph:** `GET /api/v1/network?mode=&depth=&q=`, `GET /api/v1/network/paths/:personId`
- **Introductions & Consent:** `GET /api/v1/introductions`, `GET /api/v1/introductions/:id`, `POST /api/v1/introductions`, `POST /api/v1/introductions/:id/approve`, `POST /api/v1/introductions/:id/decline`, `POST /api/v1/introductions/:id/withdraw`, `POST /api/v1/introductions/:id/contact-share`, `POST /api/v1/introductions/:id/messages`, `POST /api/v1/introductions/:id/schedule`, `POST /api/v1/introductions/:id/feedback`, `POST /api/v1/introductions/:id/brief` (Gemini)
- **Relationships & Opportunities:** `GET/POST/PATCH /api/v1/opportunities`, `GET/PATCH /api/v1/relationships/:id`
- **Agents, A2A & MCP:** `GET/PATCH /api/v1/agents`, `PATCH /api/v1/agents/:id/permissions`, `GET /api/v1/agents/tasks`, `GET/DELETE /api/v1/agents/memories/:id`, `GET/POST /api/v1/a2a/remote-agents`, `POST /api/v1/a2a/discover`, `GET /api/a2a/remote-test-agent/.well-known/agent.json`, `POST /api/a2a/remote-test-agent/tasks`, `GET /api/v1/mcp/tools`, `POST /api/v1/mcp/execute`
- **Integrations:** `GET /api/v1/integrations`, `POST /api/v1/integrations/:provider/configure`, `POST /api/v1/integrations/:provider/sync`, `DELETE /api/v1/integrations/:provider`
- **Privacy & Governance:** `GET /api/v1/privacy/overview`, `POST /api/v1/privacy/consents/:id/revoke`, `POST /api/v1/privacy/blocks`, `DELETE /api/v1/privacy/blocks/:id`, `GET /api/v1/privacy/export`, `POST /api/v1/privacy/account/deletion-request`, `POST /api/v1/privacy/account/deletion-cancel`
- **Notifications & Analytics:** `GET /api/v1/notifications`, `POST /api/v1/notifications/:id/read`, `GET /api/v1/analytics`, `PATCH /api/v1/settings/notifications`
- **Enterprise Admin (`org_admin` / `platform_admin`):** `GET /api/v1/org/overview`, `GET/POST /api/v1/org/teams`, `GET /api/v1/org/members`, `PATCH /api/v1/org/members/:memberId`, `GET/PATCH /api/v1/org/policies`, `GET /api/v1/org/audit`, `POST /api/v1/org/audit/verify`, `GET /api/v1/org/export`, `POST /api/v1/org/deletion/request`, `POST /api/v1/org/deletion/cancel`, `GET/POST /api/v1/org/billing`, `POST /api/v1/billing/subscription/cancel`, `POST /api/v1/billing/subscription/resume`, `GET/POST /api/v1/org/support`, `GET /api/v1/org/support-access`, `POST /api/v1/org/support-access/:id/decision`
- **Platform Ops (`platform_admin`):** `GET /api/v1/platform/overview`, `GET /api/v1/platform/tenants`, `PATCH /api/v1/platform/support/:id`, `PATCH /api/v1/platform/contact-requests/:id`, `PATCH /api/v1/platform/compliance-requests/:id`, `PATCH /api/v1/platform/flags/:id`
- **Support access grants (SG-05, `platform_admin` + org customer decision):** `GET/POST /api/v1/platform/support-access/requests`, `POST /api/v1/platform/support-access/requests/:id/approve|deny`, `GET /api/v1/platform/support-access/grants`, `POST /api/v1/platform/support-access/grants/:id/revoke|post-review`, `GET /api/v1/platform/support-access/review`, `GET /api/v1/platform/support-access/orgs/:organizationId/context`, `POST /api/v1/platform/support-access/orgs/:organizationId/notes`
