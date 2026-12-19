# Data Model — Tessera (PostgreSQL + Drizzle ORM)

Defined in `src/db/schema.ts` using `drizzle-orm/pg-core` with normalized relational tables, explicit foreign keys, cascading/restrict rules, unique constraints, and B-tree indexes. **Network relationships are never collapsed into a single JSON blob.**

## 1. Complete Entity Catalog (57 Tables)

- **Identity & Tenancy (8):** `users`, `user_profiles`, `organizations`, `organization_members`, `teams`, `roles`, `permissions`, `sessions`
- **Agents & Interoperability (9):** `agents`, `agent_versions`, `agent_capabilities`, `agent_authorizations`, `agent_tasks`, `agent_tool_calls`, `agent_memories`, `remote_agents`, `a2a_nonces`
- **Intents & Capabilities (7):** `intents`, `intent_constraints`, `intent_exclusions`, `offers`, `skills`, `expertise_records`, `opportunities`
- **Graph & Provenance (5):** `people`, `companies`, `relationships`, `relationship_evidence`, `relationship_paths`
- **Discovery & Matching (4):** `discovery_runs`, `match_candidates`, `match_explanations`, `match_feedback`
- **Introductions & Consent (8):** `introduction_proposals`, `introduction_participants`, `introduction_approvals`, `introduction_rooms`, `introduction_messages`, `introduction_events`, `consent_records`, `consent_revocations`
- **Safety & Suppression (2):** `blocks`, `suppression_rules`
- **Integrations (4):** `connected_integrations`, `integration_scopes`, `sync_runs`, `webhook_events`
- **Governance & Audit (2):** `audit_events` (SHA-256 hash-chained), `security_events`
- **Commercial, Notifications & Operations (8):** `usage_records`, `subscriptions`, `invoices`, `support_cases`, `feature_flags`, `notification_preferences`, `notifications`, `contact_requests`

## 2. Five-Tier Visibility Classification
`user_profiles.field_visibility` stores explicit per-field classification:
1. `public` — Visible on verified public previews.
2. `approved_network` — Visible only inside authorized organization/network scope.
3. `private_agent` — Accessible to the owner's personal agent for matching evaluation; never disclosed directly.
4. `confidential_enterprise` — Restricted to authorized tenant context under enterprise policy.
5. `never_match` — Strictly excluded from all discovery, matching, and external negotiation.

## 3. Relationship Provenance
Every row in `relationships` and `relationship_evidence` tracks `source`, `source_record_id`, `discovery_method`, `verification_status` (`confirmed`, `user_declared`, `licensed_third_party`, `inferred`, `unverified`), `observed_at`, `last_confirmed_at`, `user_authorized`, `visibility_scope`, `confidence`, and `retention_days`.

## 4. Six-Tier AI Memory Separation (`agent_memories`)
1. `short_lived_task`
2. `user_persistent`
3. `org_shared`
4. `derived_summary`
5. `confidential`
6. `execution_meta`

Users can inspect, expire, or delete their own memories in `/app/agent`. Personal memories are never auto-promoted to `org_shared`.

## 5. Demonstration Record Flagging
All seeded records carry `is_demo = true` so the API and UI unmistakably distinguish demonstration data from live records.
