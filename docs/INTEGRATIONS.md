# Integrations & Adapter Architecture — Tessera

## 1. Honest Configuration Principle
External third-party providers that require customer OAuth credentials, SSO certificates, or API keys are **never** disguised as live connected accounts. Each connector displays its real status:
- `available_requires_credentials` — Adapter schema and scope model are ready; administrator supplies credentials or completes OAuth in a customer deployment.
- `configured_metadata_only` — Connected with least-privilege metadata-only scopes (no raw email body ingestion).
- `active_local_adapter` — Functional local interoperability adapter (e.g., A2A Test Remote Agent, Internal MCP Graph Tool, Secure JSON Export).
- `disconnected` — Revoked with retention implications clearly stated.

## 2. Provider Categories
1. **Identity & Access:** SAML 2.0 SSO, OpenID Connect, SCIM 2.0 Provisioning.
2. **Email & Calendar (Metadata-First Default):** Google Workspace, Microsoft 365, Google Calendar, Outlook Calendar.
3. **CRM & Relationship Management:** Affinity, Attio, Salesforce, HubSpot.
4. **Collaboration:** Slack, Microsoft Teams, Approved Video Scheduling.
5. **Data & Analytics:** Secure JSON/CSV Export (live), Enterprise Data Warehouse Export.
6. **Agent Interoperability:** A2A Gateway (live with local test remote agent), MCP Tool Server (live policy-gated registry).

## 3. Webhook Security
Incoming webhook records store HMAC verification status, event ID (idempotency), and raw timestamp window; unverified or replayed webhooks are recorded as `rejected` and emitted to `security_events`.
