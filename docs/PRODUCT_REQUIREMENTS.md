# Product Requirements Document — Tessera

**Parent Company:** AI Azimara · **Product:** Tessera · **Category:** Agentic Relationship Intelligence Infrastructure

## 1. Mission & Core Promise
Tessera replaces coincidence, noisy feeds, and unsolicited outreach with permissioned, agent-assisted relationship coordination. Access to data never implies permission to disclose it; a high compatibility score never implies authorization to introduce two people.

**Guiding Principle:** *Discover privately. Evaluate intelligently. Request permission. Connect mutually. Build relationships that compound.*

## 2. Explicit Non-Goals
- No public social feed, follower counts, or popularity rankings.
- No automated cold-emailing, scraping, or contact-database resale.
- No paid introduction priority or ranking boosts.
- No bypass of user/org blocks, exclusions, or repeated-decline suppression.
- No unrestricted autonomous agent mode.

## 3. Personas & Access Roles
| Persona | Role Key | Primary Capabilities |
|---|---|---|
| Individual Professional | `member` | Structured profile (5 visibility tiers), intents/offers, personal agent (levels 0–3), discovery, blind approvals, intro rooms, privacy ledger & export. |
| Relationship Manager | `relationship_manager` | Portfolios, multi-party intermediary paths, outcome tracking, meeting briefs, coverage analytics. |
| Team Member | `member` (org-scoped) | Personal visibility isolation inside an enterprise org; explicit opt-in before personal contacts power org intros. |
| External Network Participant | `external_participant` | Review anonymized proposals, approve/decline/withdraw consent, receive revealed intro rooms. |
| Enterprise Administrator | `org_admin` | Tenant config, teams, RBAC, org policies, integrations, SSO/SCIM config, retention, audit ledger, billing & entitlements. |
| Platform Operations Admin | `platform_admin` | Tenant & subscription lifecycle, aggregate health, abuse reports, support triage, provider status. Zero unrestricted access to private contact graphs or agent memory. |

## 4. Core Modules (01–12)
1. **Relationship Intelligence Home (`/app/home`)** — Prioritized decisions, active objectives, approved intros, agent chronicle, on-demand Gemini operational briefing with source references.
2. **Personal Relationship Profile (`/app/profile`)** — 5-tier per-field visibility + live disclosure-stage preview.
3. **Intentions & Opportunity Briefs (`/app/intentions`)** — Separate requirement and offer schemas, AI-assisted structuring, conflict warnings, exclusions, expiry.
4. **Agent Control Center (`/app/agent`)** — 8 specialized agents, autonomy 0–3, tool/knowledge permissions, execution chronicle, 6-tier memory inspector, A2A gateway, MCP tools.
5. **Discovery Engine (`/app/discover`)** — 7 discovery modes with strict provenance labeling.
6. **Relationship Graph (`/app/network`)** — Interactive Relationship Orbit across 6 viewing modes, contextual provenance drawer, path explorer, and accessible table view.
7. **Match Intelligence (`/app/matches`)** — Multi-signal explainable compatibility (never a single opaque score), confidence, freshness, false-positive feedback, suppression.
8. **Mutual Introduction Center (`/app/introductions`)** — 18-state server-enforced lifecycle, blind mutual-consent protocol, intermediary approval, coordinated atomic reveal, Introduction Room with separate contact-sharing consent.
9. **Opportunity & Relationship Management (`/app/relationships`, `/app/opportunities`)** — Configurable categories (Investor, Partnership, Recruiting, Research), follow-ups, reminders, feedback.
10. **Enterprise Network Workspace (`/org/*`)** — Teams, directory, policies, federated network peers, governance, billing.
11. **Integrations Hub (`/app/integrations`, `/org/integrations`)** — Least-privilege catalog across Identity, Email/Calendar, CRM, Collaboration, Data, and A2A/MCP with metadata-first default and honest setup workflows.
12. **Governance & Privacy Center (`/app/privacy`)** — Live answers to the 8 data-transparency questions, consent ledger, revocations, blocks, active sessions, JSON export, account deletion workflow.
