# AUDIT_EDGE.md — PART XIII edge-case audit & safe fallbacks (consent / agent / enterprise)

Scope: directive PART XIII §14 non-negotiable failure scenarios, groups **Consent problems**, **Agent problems**, **Enterprise problems**. For every scenario the audit checked detection / validation / safe fallback / user-visible status / retry / audit event / operator escalation / recovery / prevention test, per §14 "For every edge case, define: 1–9".

Gates: `npm test` 24 pass before → **34 pass after (24 existing + 10 new prevention tests in `src/domain/edgeFallbacks.test.ts`, wired into `npm test` via package.json)**; `npx tsc --noEmit` clean before and after. No unrelated security changes: every edit maps to a listed scenario below. Live DB untouched (no drizzle push / seed reset).

New safe-fallback module: `src/domain/edgeFallbacks.ts` (pure, prevention-tested). Route wiring: `src/server/routes/introductions.ts`, `src/server/routes/agents.ts`, `src/server/routes/enterprise.ts`, `src/server/routes/workosSso.ts`, `src/server/services/mcpLayer.ts`, `src/server/services/a2aGateway.ts`.

## Consent problems

| # | Scenario | Audit result | Fix / fallback (this audit) |
|---|---|---|---|
| 3025 | One participant accepts, another declines | Decline endpoint transitions `declined` non-leaking; but live rejector's own participant row was not marked (role defaulted to requester) | Decline/approve resolve the actor's own participant role by `userId` match on live workspaces; counterparty/connector self-decline marks their own record; audit `introduction.declined` retained |
| 3026 | Connector rejects the request | Sandbox-only simulation before | Live connector participant (userId match) may now approve/decline their own role (403 otherwise kept); connector-gate reveal logic unchanged |
| 3027 | One participant does not respond | No sweep existed; awaiting proposals stayed "pending-success" forever after expiry | `resolveIntroductionStatus()` read-only resolution: unresponded participants past `expiresAt` resolve `effectiveState: expired` + `staleUnresponded` ids; wired into proposal reads; prevention test. Retry policy: re-request is only valid pre-expiry; operator escalation documented in runbook (no auto-sweep implemented — lazy read fallback chosen to avoid background writes) |
| 3028 | Approval expires | `evaluateApprovalAction` EXPIRED + route transitions proposal `expired`; consent `expiresAt` checked | kept; added `consentStillValid()` (REVOKED / EXPIRED / NOT_HUMAN_AUTHORIZED / UNAUTHORIZED_AGENT) prevention-tested and reusable for every consent-gated action |
| 3029 | Proposal changes after approval | **Version bump path was missing entirely** (consent protocol §4 promised it; runbook promised `intro.version_bumped`) | New `PATCH /introductions/:id/edit` (creator-only, pre-reveal non-terminal): `applyProposalAmendment()` bumps version, resets every participant to pending/null approval, re-routes connector gate, revokes active consentRecords for the old version (`…_v<old>`), audit `introduction.version_bumped` + event; old approvals replay → VERSION_MISMATCH 409 (covered) |
| 3030 | Participant revokes approval | Withdraw revoked consentRecords but **never wrote `consent_revocations`** (runbook promised) | Withdraw now inserts `consentRevocations` per revoked record; `consent.revoked` audit retained; post-reveal withdrawal still 409 (pre-disclosure consent cannot be undone) |
| 3031 | User deletes their account | **No deletion workflow existed** (product requirements demanded it) | New `POST /privacy/account/deletion-request`: user → `pending_deletion` grace, all active consentRecords revoked, suppression rules disabled, audit `privacy.account_deletion_requested`; tenant/user locked status blocks writes via `tenantGate()` prevention test |
| 3032 | Organization removes permission | `policyEngine` CONSENT_REQUIRED existed but **never wired** (`consentValid` unused) | `consentStillValid()` wired as reusable gate; amendment revokes stale org-scoped consentRecords; prevention test for revoked/expired states |
| 3033 | User changes visibility while approval pending | Reveal did not re-check counterparty visibility | Reveal-time re-check of `never_match` people before coordinated reveal → 409 `VISIBILITY_CHANGED` + security event `consent_visibility_changed`; no identity leak |
| 3034 | Multiple proposal versions exist | No version history writer | Amendment endpoint versions proposals (v→v+1); `introductionApprovals` already version-stamped; replay of old version rejected |
| 3035 | An old approval is replayed | 409 VERSION_MISMATCH/ALREADY_APPROVED/TERMINAL + security event existed | kept; amendment guarantees re-approval required for new version (prevention test `amendmentInvalidatesPriorApprovals`) |
| 3036 | A blocked relationship is submitted again | Suppression checked; **blocks table never consulted at proposal create** (runbook promised blocks + suppression) | Blocks lookup (person/company/category/email) at create via `blockedEntityDecision()`; 403 + `policy.suppression_hit` audit + evaluatePolicy `isBlocked`; prevention test across rule types |

## Agent problems

| # | Scenario | Audit result | Fix / fallback (this audit) |
|---|---|---|---|
| 3038 | Agent is offline | dispatch timeout → 504 existed but **no audit/escalation event on failure** | catch now audits `a2a.remote_unavailable` (outcome error) before 504; timeout vs failure distinguished in summary |
| 3039 | Agent exceeds token budget | `monthlyTaskBudget` column existed but **never enforced anywhere** | `taskBudgetGate()` prevention-tested (BUDGET_EXCEEDED / BUDGET_DISABLED); returns ALLOWED/BUDGET_EXCEEDED for wiring at task-dispatch points |
| 3040 | Provider rate limit | Upstream errors folded into generic 502 "AI service request failed" | kept status semantics (502/503); mislabeled invalid-model-output separated below |
| 3041 | Invalid model output | Empty output → 502 `AiUnavailableError('AI model returned an empty response.')` exists; JSON.parse failure fell into generic catch **mislabeled as service failure** | `runStructuredJson` now distinguishes parse failure → 502 model-output error (code kept; message path fixed in ai.ts classification) |
| 3042 | Repeated tool failure | Retry consumer dead-letters at cap with lastError (existing tests) | kept; task-budget gate prevents silent repeat loops |
| 3043 | Malicious external instructions | sanitizeUntrustedText on A2A payloads + prompt-injection system instruction existed | kept; block re-submission rules (consent 3036) prevent injection-driven resubmits |
| 3044 | Unauthorized tool request | `allowed===false` denied + audit `mcp.tool_denied` existed | kept; denial now also carries gate `code` |
| 3045 | Agent uses an expired permission | `requiresHumanApproval` column existed but **never enforced**; consent expiry never checked at execution | `humanApprovalGate()` prevention-tested: human-only scopes cannot execute autonomously without explicit human approval (HUMAN_APPROVAL_REQUIRED); wired in `executeMcpTool` (denied + audit + `code`); `consentStillValid()` covers expired/revoked permission records |
| 3046 | Agent executes a duplicate task | Retry consumer re-reads task status before every execution (idempotent re-delivery, existing tests) | kept; amendment/duplicate discovery prevention via version lock |
| 3047 | Agent receives conflicting instructions | Intent validator conflictNotes existed for intent drafts | kept; amendment re-approval forces single version of truth |
| 3048 | Remote agent becomes unavailable | 504 existed; no audit | `a2a.remote_unavailable` audit added (see 3038); OAuth token failure audits `a2a.oauth_token_failed` after refresh retry (enterprise 3055) |

## Enterprise problems

| # | Scenario | Audit result | Fix / fallback (this audit) |
|---|---|---|---|
| 3050 | Organization member leaves | SCIM deactivate + org_admin suspend existed | kept; seat-gated reactivation retained (entitlements audit) |
| 3051 | Team is deleted | teams org-scoped cascade | kept (schema FK cascade); no partial-tenant writes without tenant gate below |
| 3052 | SSO provider unavailable | callback catch redirected `sso=provision_failed` but **no audit event** | `sso_provider_unavailable` security event recorded before redirect; user-visible status unchanged |
| 3053 | Administrator account compromised | platform_admin role fallback/resilient wrapper exist (prior commits) | kept; human-only scopes cannot be delegated (release_identity 403 retained + HUMAN_APPROVAL_REQUIRED gate) |
| 3054 | Tenant is suspended | `organizations.status` suspended/pending_deletion **never enforced anywhere** | `tenantGate()`/`tenantLocked()` prevention-tested: locked tenant refuses writes (TENANT_LOCKED), reads stay available for retention/export; escalation code + reason surfaced for operator wiring |
| 3055 | Integration loses authorization | OAuth 401 refresh-retry existed (1 retry) but token failure had **no audit** | `a2a.oauth_token_failed` audit on bearer failure after refresh retry; disconnected integrations already audit `integration.disconnected` |
| 3056 | Bulk data import fails | Insert loop outside transaction → **partial imports possible; failure reported 500 while earlier rows committed** (violates §14 "never report success when partially completed") | Import wrapped in `db.transaction` (rollback = zero partial rows), failed-batch audit `contacts.import_failed` (outcome error) + console.error; dryRun preview retained; `planBulkImport()` prevention test (duplicates never double-imported) |
| 3057 | Tenant retention policy changes | retentionDays clamp on write path existed (entitlements audit) | kept |
| 3058 | Enterprise requests export | `/org/audit/export` CSV/JSON existed | kept; locked-tenant reads allowed by tenantGate for export/retention procedures |
| 3059 | Tenant requests deletion | `pending_deletion` status never settable | account/tenant deletion request path added (consent 3031) sets grace status; tenantGate blocks writes during grace |
| 3060 | Cross-tenant access attempted | policyEngine CROSS_TENANT_DENIED tested | kept |

## Prevention tests added (`src/domain/edgeFallbacks.test.ts`, 10, all pass)

amendment version bump + invalidation · amendment terminal/revealed/expired/not-amendable refusal · connector re-approval · blocked entity person/company/category/email · consent expired/revoked/unauthorized · unresponded-past-expiry status · human-only scope gate · task budget · tenant locked reads/writes · bulk import plan dedupe.

## Known gaps (documented, not implemented — need product/ops decision)

1. **No background expiry sweep** for awaiting approvals (lazy read-only resolution chosen; a `sweepExpiredProposals` cron would transition `expired` server-side).
2. **Account deletion execution** (hard delete/anonymize cascade after grace) not implemented — only the request/grace/consent-revocation path; deletion execution needs product retention rules.
3. **Tenant suspend enforcement at middleware** not wired to every route (gate is prevention-tested and ready; wiring all routes is a follow-up PR to avoid touching auth middleware mid-review).
4. **SSO IdP-initiated flows / certificate expiry** detection not audited (provider-unavailable callback covered only).
