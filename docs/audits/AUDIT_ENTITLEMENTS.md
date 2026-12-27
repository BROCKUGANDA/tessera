# AUDIT_ENTITLEMENTS.md — plan entitlements vs billing (seat limits, feature gates, usage bars)

Scope: pricing copy (`src/pages/public/HomePage.tsx` PLANS, `src/pages/public/SubPages.tsx` PricingPage rows, `src/domain/billingAndTools.ts` BILLING_PLANS highlights) vs `subscriptions.planKey`/`seatLimit` in `src/db/schema.ts`, `src/db/seed.ts`, `src/server/routes/billing.ts`, `src/server/services/paystack.ts`, and the feature gates in `src/server/routes/*`. Entitlement contract = public pricing rows + BILLING_PLANS highlights (docs contain no plan matrix).
Gates: `npm test` 24 pass / 0 fail before and after; `npx tsc --noEmit` clean before and after. Production DB untouched: no drizzle push, no seed/reset run against live Render; staging read-only probes only (`seatUsage` script exited after SELECTs). Working-tree dirtiness outside this scope (server.ts / email.ts / AUDIT_EMAILFLOWS.md) belongs to another concurrent task and was left alone.

## 1. What the audit found (pre-existing mismatches)

| # | Finding | Severity | Fix |
|---|---------|----------|-----|
| 1 | `seed.ts` Enterprise demo subscription `seatLimit: 200` vs pricing "Enterprise Up to 250 seats" / `BILLING_PLANS.enterprise.includedSeats 250` | med | seed row corrected to 250 (repo file only; existing DB rows untouched — staging helios row still reads 200 until reseed, `onConflictDoNothing` will not rewrite it) |
| 2 | `seed.ts` Meridian (Network demo) org `retentionDays: 365` vs pricing "Audit log retention 730 days" Network | low | seed corrected to 730; write path now clamps (below) |
| 3 | New real workspaces provision `professional` trial but inherit schema default `retentionDays: 365` vs pricing Professional 90 days | low | `provisionRealUserWorkspace` now seeds 90; `PATCH /org/policies` clamps writes per plan |
| 4 | `seatsUsed` column is seed/paystack-only, never maintained; invites/accepts never consulted it or actual members | high | enforcement now counts live `organization_members` (active + seat-consuming roles) and pending seat-consuming invitations against `seatLimit`; `/org/overview` returns computed `seatUsage` |
| 5 | `POST /org/billing/plan` reset `seatLimit` to plan included seats, discarding purchased `extraSeats` | med | keeps extras clamped to the new plan's `maxExtraSeats`, `seatLimit = included + extras` |
| 6 | `quoteSchema.extraSeats` allowed up to 750 for every plan although max purchasable extras are plan-specific (4/35/150/750) | low | `superRefine` rejects above `BILLING_PLANS[planKey].maxExtraSeats` with 400 |
| 7 | `PATCH /org/policies` let any plan set retention up to 3650d and configure `maxAgentAutonomy` 0–3 | med | retention clamped to plan cap (90/365/730/3650); autonomy ceiling fixed Levels 0–3 for non-Enterprise, configurable 0–3 Enterprise only (pricing row) |
| 8 | No planKey feature gating anywhere server-side (pricing exclusions were enforced nowhere) | high | gates below return 403 "Feature not included in your X plan (requires Y)" |

Copy that already matched entitlements (verified, no change; Enterprise is now custom-quote only - no self-serve price): HomePage PLANS prices/seats ($95/1, $490/15, $1,400/50, Enterprise custom) equal BILLING_PLANS monthlyUsd/includedSeats; PricingPage rows equal includedSeats / extraSeatMonthlyUsd / activeIntentsLimit / retentionLabel / highlights; schema `subscriptions` defaults (network, 50 seats, $1400) equal Network pricing; `admin.ts` plan-change catalog seats equal pricing; "Paid introduction priority Never" holds (no paid-boost endpoint exists).

## 2. SeatLimit enforcement (member invites and seat-taking writes) — 402 Payment Required

Capacity = active seat-consuming members (`member`, `relationship_manager`, `org_admin`) + pending seat-consuming invitations; `external_participant` never consumes a seat. Pending invites reserve seats until accepted/revoked/expired. Inactive subscriptions (`cancelled`/`past_due`) reject seat changes with 402.

- `POST /org/invitations` — seat-consuming invite rejected 402 when no free seat (was unguarded).
- `POST /invitations/:token/accept` — rejected 402 when accepting would exceed seats and the invitee is not already a member (was unguarded).
- `PATCH /org/members/:memberId` — reactivating a suspended seat-consuming member, or converting `external_participant` → paid role while active, checked (402).
- SCIM `POST /Users` (active provisioning) and `PATCH /Users/:id` (suspended → active seat-consuming) checked (402).

## 3. planKey feature gates — 403 feature not in plan

Gate helper `featureGate(res, orgId, feature)` reads `subscriptions.planKey` (falls back to `organizations.planTier`); inactive subscription → 402 renew message. Mapping = pricing rows / highlights:

- `csvVcardImport` Team+ → `POST /imports/contacts`.
- `apiKeysWebhooks` Team+ → `GET /org/developers`, `POST /org/api-keys`, `DELETE /org/api-keys/:id`, all `POST/PATCH/DELETE /org/webhooks*`, `rotate-secret`, `test`.
- `a2aGatewayAllowlist` Team+ (team highlight) → `POST /a2a/remote-agents`.
- `complianceWorkbench` Network+ → `/org/compliance`, `/org/compliance/controls/:id`, `/org/compliance/questionnaire`, `POST /compliance/requests`, `PATCH /org/compliance/requests/:id`.
- `oidcSso` Network+ ("OIDC ready") → `PATCH /org/sso` `providerType: oidc`.
- `samlScim` Enterprise ("SAML + SCIM 2.0") → `PATCH /org/sso` `providerType: saml`, `GET /org/sso/metadata.xml`, SCIM API `/api/scim/v2/Users*` (gate inside each handler after token auth), `GET /org/scim`, `POST /org/scim/tokens`, `DELETE /org/scim/tokens/:id`.
- `curatedSalonsReferrals` Network+ (highlight) → `POST /referrals`.

Deliberately ungated (pricing table has no exclusion row, copy includes them for all plans): `GET /api/v1/analytics`, the IntegrationsHub OAuth provider configure/sync/delete, exports, templates/meetings/salons hubs, mutual-consent rooms. Flagged for the parent: if analytics/integrations OAuth were meant Enterprise-only the pricing rows must say so first; gates follow priced copy.

## 4. Quota entitlements — 402 at limit

- Active standing intentions (pricing row 5/40/150/Unlimited): count = intents `status='active' AND cadence='standing'` per org; enforced on `POST /intents` (standing) and `PATCH /intents/:id` activating a standing intent (self excluded), 402 with plan limit message. Enterprise unlimited.
- Metered usage rows (`usage_records`): `POST /discover/run` → `discovery_runs`; `POST /a2a/discover` → `a2a_requests`; `PATCH /agents/:id` activating → `active_agents`; each 402 at quantity >= limitValue for the period. No increment writer exists (rows are seed-static), so the guard is best-effort at/over cap; orgs without a row are unmetered.

## 5. Usage bars respect limits

- `GET /api/v1/org/overview` now returns `seatUsage {capacity, activeSeats, pendingSeats, available}` and mapped usage rows (`label`, `unit`, `limitValue`, `periodLabel`; metric labels in `src/domain/entitlements.ts USAGE_METRIC_LABELS`). The old frontend type expected `label/unit` columns that do not exist on `usage_records`.
- Org workspace overview gained an "Entitlement usage" surface: seat bar (committed/capacity, pending-invite note) and one bar per usage row via the shared `Progress` component, capped at 100% (`usageBarPercent` clamps), over-limit numbers tinted warn; unmetered rows render an empty rail instead of a 0% bar.

## 6. Files changed (this task only)

`src/domain/entitlements.ts` (new contract module), `src/server/services/entitlements.ts` (new), `src/server/routes/{enterprise,admin,agents,core,discovery,workspace,billing}.ts`, `src/pages/org/OrgWorkspacePage.tsx`, `src/db/seed.ts` (demo rows + new-workspace retention). No security middleware, RLS wrapper, auth, or crypto touched; no schema push; live Render DB not contacted.
