# RLS exceptions disclosure — identity/global tables (CR-013)

Verified production state 2026-12-22: 74 RLS-enabled tables (51 tenant + 18 parent-join child + 5 public), 0 failures as `tessera_app` (superuser:false, bypassRls:false). Nine tables intentionally carry **no tenant RLS policy**; each is listed below with why and the compensating control. This disclosure satisfies Gate A "disclose identity/global RLS exceptions".

| # | Table | Why no tenant RLS | Compensating control |
|---|-------|-------------------|----------------------|
| 1 | `organizations` | Tenant root; org id is the tenant key itself, policy would self-reference | Application: every request scopes via `app.tenant_id` GUC set by `tenantScope` middleware from the authenticated actor; platform_admin-only routes require `requireRole('platform_admin')` |
| 2 | `users` | Identity root across tenants (email, status) | Auth paths re-validate membership per request (middleware/auth.ts Path 3 live-membership checks); deactivated/pending states rejected; no tenant-scoped writes exposed without membership |
| 3 | `user_profiles` | Per-user global profile | Queries filtered by `userId` + actor membership checks in handlers; read scope limited to own profile or org members via route authz |
| 4 | `notification_preferences` | User-global preferences | Own-row access only via authenticated userId equality in handlers |
| 5 | `expertise_records` | Static taxonomy/lookup | Read-only seed data; writes restricted to platform_admin routes |
| 6 | `skills` | Static taxonomy/lookup | Read-only seed data; writes restricted to platform_admin routes |
| 7 | `a2a_nonces` | Cross-tenant replay protection (nonce must be global to detect replays) | Insert/select only via signed A2A gateway with nonce window 300s; no tenant data exposed (nonce hash only) |
| 8 | `service_health_samples` | Global ops/telemetry, no tenant PII | Counts/patterns only, no org ids in labels ([monitoring audit](../../../audits/AUDIT_MONITORING.md) read-only aggregates); platform_admin read |
| 9 | `webauthn_challenges` | Pre-auth WebAuthn challenge store (`login:<email>` / `reg:<userId>`) has no `organization_id`; login must work before a tenant is known | Single-use rows with 5-minute expiry; only challenge/email/user/org ids, never credential secrets; never exposed through a tenant API; cleanup deletes expired rows (R3-I-03) |

Residual risk: a compromised runtime DB credential could read identity-root rows directly; mitigated by least-privilege `tessera_app` (no BYPASSRLS, SELECT/INSERT/UPDATE/DELETE only, `platform_admin` unprivileged to app role) and by audit alerts on anomalous platform_admin usage. Enterprise access-governance review of these nine tables remains a Gate C condition (CR-013).
