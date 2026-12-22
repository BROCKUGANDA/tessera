# AUDIT_DBLAYER.md — Tessera data-layer audit (schema / seed / persistence)

Scope: `src/db/schema.ts`, `src/db/seed.ts`, `src/db/seedExpansion.ts`, `src/db/index.ts`, `src/db/drizzle.config.ts`, persistence queries in `src/server/**`.
Baseline: `npm test` (src/domain/domain.test.ts) → **17 pass / 0 fail** (confirmed once before findings).
Severity: Critical / High / Medium / Low. REPORT ONLY — nothing fixed.

---

## 1. Tenant scoping vs docs/SECURITY_THREAT_MODEL.md + docs/SYSTEM_ARCHITECTURE.md §2

Doc claims checked: SECURITY_THREAT_MODEL "Cross-tenant exposure / IDOR … every query filters by `organization_id`"; SYSTEM_ARCHITECTURE §2 "Every tenant-owned table includes an explicit `organization_id` (or `user_id` …) foreign key **and index**"; DATA_MODEL §5 "All seeded records carry `is_demo = true`".

### 1.1 Tables with NO organization_id column and NO user_id scoping (21 total, root org/users excluded → 19 tenant-relevant)
`roles` (schema.ts:102), `permissions` (:109), `agentVersions`, `agentCapabilities`, `agentAuthorizations`, `agentToolCalls` (:275), `a2aNonces` (:338), `intentConstraints`, `intentExclusions`, `skills` (:433), `relationshipEvidence` (:577), `matchExplanations`, `introductionMessages` (:813), `introductionEvents`, `integrationScopes`, `syncRuns`, `featureFlags` (:1106), `contactRequests` (:1152), `promoCodes` (:1191).
Of these, **7 have no FK path to `organizations` at all** (roles, permissions, a2aNonces, skills, featureFlags, contactRequests, promoCodes) — no query on them can be scoped by `organization_id` without a join that does not exist. Severity: **High** (contradicts "every query filters by organization_id"; cross-tenant exposure surface).

### 1.2 Tenant-owned tables without explicit organization_id FK (org only via child→parent chain) — 14+
`agentVersions`, `agentCapabilities`, `agentAuthorizations`, `agentToolCalls`, `intentConstraints`, `intentExclusions`, `relationshipEvidence`, `matchExplanations`, `introductionParticipants`, `introductionApprovals`, `introductionMessages`, `introductionEvents`, `integrationScopes`, `syncRuns`.
Violates SYSTEM_ARCHITECTURE §2 "explicit organization_id … foreign key and index"; every org-filter on them requires a join. Severity: **High** where queries forgot the join (1.4).

### 1.3 `roles`/`permissions` global + `organizationMembers.roleKey` free text (schema.ts:146)
`organizationMembers.role_key` is plain text, **no FK to `roles.key`** (roles:102 `key` unique). Any org can store arbitrary role keys; `org_admin` authority is not DB-enforced; cross-tenant role confusion possible via code default `'member'` (auth.ts:272). Severity: **Medium-High**.

### 1.4 Cross-tenant queries found in persistence layer (schema forces join; join missing)
- `src/server/routes/agents.ts:23` — `db.select().from(s.agentAuthorizations)` **unfiltered**: returns every tenant's agent authorization scopes (scopeType/scopeKey/allowed/requiresHumanApproval). **Critical** (direct IDOR-class leak contradicting threat model).
- `src/server/routes/agents.ts:338` `from(s.integrationScopes)` unfiltered; `:339` `from(s.syncRuns)` unfiltered limit 30 — cross-tenant scope/sync visibility (sensitivity `sensitive_content`, `granted` flags). **High**.
- `src/server/routes/core.ts:372` `from(s.intentExclusions)` unfiltered (`allEx`) — cross-tenant exclusion values (privacy: `never_match`-style data). **High**.
- `src/server/routes/workspace.ts:481` `from(s.salonEventRsvps)` unfiltered, then client-side `rsvps.filter(r => r.userId === actor.userId)` — all tenants' RSVPs cross the wire. **High**.
- `src/server/routes/enterprise.ts:174` `.from(s.users)` select id/email/displayName/status **all users** unfiltered (emails of every tenant loaded; member map only). **Medium-High**.
- `src/server/routes/admin.ts:29` org_admin dashboard loads **all users** id/email/displayName unfiltered (response maps only own members, but every tenant's emails are read server-side). **Medium-High**.
- `src/server/routes/extensions.ts:274` `from(s.matchFeedback)` unfiltered aggregate counts across tenants. **Medium**.
- `src/server/routes/admin.ts` platform_admin aggregates (admin.ts:36 org-filtered; contactRequests non-sandbox :271 limit 100) are role-gated; `contactRequests.isDemo`/`complianceRequests.isDemo` filters rely on flags, see 2.3. **Low-Medium**.

### 1.5 `webhookEvents.organization_id` nullable, no is_demo (schema.ts:970-978)
FK nullable (not notNull), table has zero indexes and no `is_demo` column → demo webhook rows (`seedExpansion.ts:285 wev_demo_paystack_01`) indistinguishable from live; rows can exist without a tenant. **Medium**.

---

## 2. Seed / seedExpansion drift (src/db/seed.ts 1108 ln, seedExpansion.ts 640 ln)

### 2.1 `relationshipEvidence.evidence_type` out-of-enum (seed.ts:446)
`evidenceType: r.discoveryMethod` writes values the schema comment forbids: `directory_sync`, `metadata_overlap`, `ecosystem_link`, `crm_metadata`, `inferred`, `licensed_third_party`, `user_declared` vs comment enum `calendar_metadata | user_attestation | co_authorship | shared_board | a2a_attestation` (schema.ts:580). Column is unconstrained text so seed runs, but data/docs drift. **Medium**.

### 2.2 `relationshipEvidence` missing provenance columns docs promise (schema.ts:577-585 vs docs/DATA_MODEL.md §3)
Doc: "Every row in `relationships` **and `relationship_evidence`** tracks source, source_record_id, discovery_method, verification_status …, user_authorized, visibility_scope, confidence, retention_days." Table has only id/relationshipId/evidenceType/summary/sourceSystem/observedAt → provenance cannot be persisted per doc. **Medium** (doc drift / lost auditability).

### 2.3 `is_demo` missing on 33 tables vs DATA_MODEL.md §5 "All seeded records carry is_demo = true"
Tables without the column: userProfiles, roles, permissions, organizationMembers, sessions, agentVersions, agentCapabilities, agentAuthorizations, agentToolCalls, a2aNonces, intentConstraints, intentExclusions, skills, expertiseRecords, relationshipEvidence, relationshipPaths, matchExplanations, matchFeedback, introductionParticipants, introductionApprovals, introductionRooms, introductionMessages, introductionEvents, consentRevocations, suppressionRules, integrationScopes, syncRuns, webhookEvents, usageRecords, featureFlags, notificationPreferences, salonEventRsvps, savedViews.
Demo seed rows land unmarked in organizationMembers (`om_demo_*` seed.ts:227), usageRecords (`use_1..4` seed.ts:971), introductionRooms/Messages/Events, suppressionRules (`sup_demo_01`), savedViews, webhookEvents — sandbox vs live distinction (SECURITY doc §1.2 `is_demo=true` pinning) impossible there. **High**.

### 2.4 Plaintext webhook signing secret at rest (seedExpansion.ts:249)
`signingSecret: wh1.raw` stored raw in `webhook_endpoints.signing_secret` (schema.ts:1347 notNull text). API keys / SCIM tokens / invitations store SHA-256 hashes only; compliance control A.8.24 claims hashed tokens. Raw secret needed for HMAC verify but DB at-rest plaintext + backup exposure. **Medium-High**.

### 2.5 `a2aNonces` replay table drift + unbounded growth (schema.ts:338-342, a2aGateway.ts:65-74)
- `remote_agent_id` text notNull **no FK** to `remoteAgents.id`; code inserts hardcoded `'helios-research-discovery-agent'` (a2aGateway.ts:74) which matches **no** `remote_agents.id` (seeded id `ra_demo_helios`) → orphan rows, join-by-agent-id finds nothing.
- SECURITY doc claims "A2A nonce table with **5-minute timestamp window**": code rejects any nonce ever seen (no window check on `seenAt`) and **never deletes old rows** → unbounded growth, replay of >5-min-old nonce permanently rejected (behavior drift, stricter but unbounded table).
- No org/user scoping → sandbox nonces share the global table. **High**.

### 2.6 Soft FKs / dangling references
- `opportunities.linked_introduction_id` text **no FK** (schema.ts:466) though seed links `intro_demo_active`; intro deletion leaves dangling. **Medium-Low**.
- `followUpTasks.linked_id` text no FK (schema.ts:1476), `linked_type` enum only. **Low-Medium**.
- `introduction_approvals.actor_user_id` text nullable **no FK users.id** (schema.ts:792) → approvals unattributable to a user row. **Medium**.
- `paystack_transactions.promo_code` text no FK `promo_codes.code` (schema.ts:1220). **Low**.

### 2.7 Promo redemption race (billing.ts:45-52 check-then-act; paystack.ts:308-310 increment outside txn)
`redemptionCount >= maxRedemptions` read in quote, incremented later without `UPDATE … WHERE redemption_count < max` atomic guard; concurrent checkouts over-redeem past cap; `expiresAt` re-check race. **Medium**.

### 2.8 Audit hash-chain append race / ordering (services/audit.ts:26-31, 88-93)
`latest` read by `orderBy(desc createdAt, desc id)` then insert **outside a transaction**: two concurrent appends can share `prevHash` → chain fork undetectable until verify; `verifyOrgAuditChain` orders `asc(createdAt, id)` with **random hex ids** → same-millisecond rows order nondeterministically → false tamper failures. Insert failure is swallowed and `id` still returned (silent audit loss, audit.ts:49-52). Seed chain (seed.ts:929-960) is linear/GENESIS OK, but live path races. **Medium-High**.

### 2.9 `ensureExpansionDemoSeed` partial-seed early return (seedExpansion.ts:84)
`if (existingProfile.length > 0) return;` after billing-profile check skips invitations/SSO/SCIM/API keys/webhooks/templates/meetings/… If a previous run died mid-expansion (billing profile present, rest missing), re-runs never complete the seed. **Medium-Low** (idempotency hole).

### 2.10 `seedDemoWorkspace(forceReset=true)` leaves orphans (seed.ts:~88-100)
Deletes demo orgs/users but **not** global-table demo rows without org FK: `a2a_nonces` rows survive reset (stale nonces), `contactRequests`/`complianceRequests` only filtered by `isDemo=true` — tables without the flag can't be reset. **Medium-Low**.

### 2.11 Doc catalog drift
docs/DATA_MODEL.md §1 "Complete Entity Catalog (57 Tables)" vs 78 `pgTable`s in schema.ts. **Low**.

---

## 3. Pool config (src/db/index.ts) — SSL / probes

### 3.1 SQL_SSL read correctly, but only exact `'require'` (index.ts:18-19)
Commit e415b59 claim verified: `ssl: process.env['SQL_SSL'] === 'require' ? { rejectUnauthorized: false } : undefined`. **BUT** any other value (`verify-full`, `prefer`, `disable`, `true`) silently yields **no TLS at all** (`undefined`) — misconfiguration `SQL_SSL=verify-full` = plaintext connections with no error. Also `rejectUnauthorized: false` disables certificate validation even in require mode (MITM). **High-Medium**.
Same pattern drizzle.config.ts:28 (`: false` default). **Medium**.

### 3.2 SQL_SSL undocumented
`.env.example`, docs (SYSTEM_ARCHITECTURE Persistence Layer env list), `.env.render` never mention `SQL_SSL`/`SQL_PORT`; only dev `.env` has `SQL_SSL=false`. Operators can't discover the flag added by e415b59. **Medium-Low**.

### 3.3 Render deployment env drift (.env.render)
`SQL_HOST=localhost`, `SQL_PORT=5433`, `SQL_SSL=false` inside the service container while comment says host must be Render Postgres; managed/external Postgres commonly requires TLS → with `SQL_SSL=false` startup/connections fail or run insecure; `DATABASE_URL=postgresql://…localhost…` is **unused** (pool reads SQL_* vars) — drift. **Medium**.

### 3.4 "No startup probes or reconnect loops" claim vs code — CONSISTENT, with gaps
docs/SYSTEM_ARCHITECTURE.md "No startup probes or reconnect loops" matches code: no retry/reconnect/backoff anywhere in src/db (pool `error` handler logs only, index.ts:22-25); `/api/health` lazy `SELECT 1` exists (server.ts:110-127) matching doc §4 + runbook §3 (200/503). Gaps: pool `max: 10` hardcoded, no `statement_timeout`, no health-startup gate before traffic; a dead DB yields 503s until manual recovery — doc admits it, code matches, but no circuit breaker. **Low-Medium** (doc/code consistent; resilience gap).

---

## 4. drizzle.config.ts correctness (src/db/drizzle.config.ts)

- `out: './drizzle'` migrations folder **does not exist in repo** and is never generated; runbook (docs/OPERATIONS_RUNBOOK.md §2) uses only `drizzle-kit push --config=src/db/drizzle.config.ts --force` — no `generate`/`migrate` workflow, schema changes not version-controlled as SQL. **Medium**.
- `push --force` on the production Cloud SQL applies destructive sync without prompt; column/table drops not gated. **Medium-High** (runbook risk).
- Credentials split: drizzle uses `SQL_ADMIN_USER`/`SQL_ADMIN_PASSWORD`, runtime `SQL_USER`/`SQL_PASSWORD` (index.ts:14-16) — documented in .env.example, but `push` with admin creds can bypass runtime grants. **Low-Medium**.
- `ssl: false` default means push against TLS-required managed provider fails unless `SQL_SSL=require` exported in migration shell (undocumented, see 3.2). **Medium-Low**.
- Env guards (SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER/PASSWORD throw) OK; `schemaFilter:['public']` OK; port fallback SQL_PORT||PGPORT||5432 OK.

---

## 5. Missing indexes on FK columns used in hot queries (spot checks)

74 FK columns have no index (PK/unique auto-indexed excluded). Doc SYSTEM_ARCHITECTURE §2 promises org FK **and index**. Spot checks (query → unindexed FK):
1. `invoices.organization_id` — table has **zero indexes** (schema.ts:1071); hot: admin.ts:34, billing.ts:194 (list), billing.ts:672 (detail `id + org`). **Medium-High**.
2. `usageRecords.organization_id` — **zero indexes** (schema.ts:1059); admin.ts:33 dashboard. **Medium-High**.
3. `supportCases.organization_id` — **zero indexes** (schema.ts:1089); admin.ts:35 list, admin.ts:263 `isDemo=true` scan. **Medium**.
4. `webhookEvents.organization_id` — zero indexes (schema.ts:970). **Medium**.
5. `complianceRequests.organization_id` — zero indexes (schema.ts:1398); enterprise.ts:721 list orderBy createdAt. **Medium**.
6. `offers.organization_id` unindexed (only `idx_offers_user` userId) — core.ts:592 list, :629 detail. **Medium**.
7. `agentMemories.organization_id` unindexed (only `idx_agent_memories_user`) — agents.ts:26, :150 hot per-user memory load. **Medium**.
8. `introductionMessages.room_id` unindexed — introductions.ts:76 room transcript (hot room view). **Medium**.
9. `notifications.organization_id` unindexed (only `idx_notifications_user` userId, schema.ts:1149) — org-scoped notification lists. **Medium**.
10. `consentRevocations.consent_record_id` unindexed (schema.ts:868, zero table indexes). **Medium-Low**.
11. `agentToolCalls.task_id`/`agent_id` unindexed (schema.ts:277,279) — audit-per-task reads. **Medium-Low**.
12. `webhookDeliveries.endpoint_id` unindexed (schema.ts:1360). **Low-Medium**.
Also `is_demo` filter queries (admin.ts:263 etc.) have no is_demo indexes except `organizations` (`idx_organizations_is_demo`) → scans. **Low**.

---

## Count
Findings: 5 sections, ~40 numbered issues (tenant scoping 1.1-1.5; seed 2.1-2.11; pool/SSL 3.1-3.4; drizzle 4; indexes 5 with 12 spot checks).
Baseline `npm test`: 17/17 pass before findings; no fixes applied.
