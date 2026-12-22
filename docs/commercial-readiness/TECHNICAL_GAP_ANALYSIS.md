# Tessera — Technical Gap Analysis

## Architecture assessment

Tessera is a modular monolith: React/Vite 8 SPA, Express 4 TypeScript API, PostgreSQL with Drizzle ORM, per-request tenant-scoped pg client, and background workers for agent task retries and commercial lifecycle maintenance. This is appropriate for an early commercial service and avoids premature distributed-system cost. Service boundaries are clear at the route/service/domain layers; extraction is possible later without rewriting domain logic.

## Implemented hardening in this pass

- **Atomic billing settlement:** `activateSubscriptionFromTransaction` uses a row lock and transaction, preventing concurrent webhook/verify races and duplicate invoices.
- **Paystack recurring billing:** checkout creates/reuses deterministic Paystack plans (`TESSERA:<org>:<plan>:<cycle>:<seats>:<addonHash>:<currency>`), subscription creation stores `subscription_code|email_token` in the existing column, renewal `charge.success` materialises a ledger transaction and reuses settlement after amount/currency verification, payment failure sets `past_due`, and cancellation-at-period-end is enforced by the lifecycle worker.
- **Webhook idempotency:** deterministic `webhook_events` claim keyed by event type and provider id/reference; duplicate processed events return `200 {duplicate:true}`; failed events can be reclaimed.
- **Lifecycle operations:** `src/server/services/lifecycle.ts` runs privacy purge, org offboarding purge, retention cleanup and billing dunning/cancellation; exposed as scheduled worker (`ENABLE_LIFECYCLE_JOBS=true`) and `npm run lifecycle:run`.
- **Privacy rights:** account deletion request immediately locks writes and revokes sessions/consents, schedules grace-period purge, supports cancellation, and exports expanded personal records. Organization offboarding locks writes, revokes API keys, pauses webhooks and exports org config/audit.
- **Support operations:** support case list/create for workspace members, expanded category taxonomy, priority SLA targets/breach state, audit + confirmation/ops email.
- **Migrations/RLS deployment:** forward-only idempotent migrations live in `scripts/migrations/` and are applied by `scripts/migrate.mjs` (ledger `public.schema_migrations`), invoked from `scripts/db-pre-deploy.mjs` before `scripts/apply-rls.mjs`. `apply-rls.mjs` idempotently enables tenant RLS on 51 organization-scoped tables, parent-join child policies on 18 child tables, public policies on 5 global tables, creates wrapper-only `platform_admin`, and grants a least-privilege app role. Production is at 84 tables with zero drift vs local (`2026-12-22`).
- **Production config validation:** production startup fails if SQL credentials or `SESSION_SECRET` are missing/weak.
- **Supply chain CI:** active secret scan, blocking high/critical `npm audit`, CycloneDX SBOM generation, lint/test/build.

## Remaining technical gaps

| Gap | Severity | Impact | Recommended action |
|---|---|---|---|
| ~~Production runtime role not verified as non-superuser~~ | **Closed 2026-12-22** | — | `tessera_app` verified `rolsuper=false`, `rolbypassrls=false`, `rolcreaterole=false`; production `verify-rls.mjs` `passed:true` |
| ~~No generated SQL migration history for schema evolution~~ | **Closed 2026-12-22** | — | `scripts/migrations/*.sql` + `scripts/migrate.mjs` ledger, wired in `preDeployCommand`; applied to production (`schema_migrations`) |
| ~~Child tables lack direct RLS policies~~ | **Closed for 18 parent-scoped child tables** | — | Parent-join policies applied and verified; 8 global/identity/ops tables + `webauthn_challenges`/`schema_migrations` are documented application-filtered exceptions |
| Rate limits/MFA/passkey challenge stores are in-memory | P2 | Multi-instance inconsistency | Shared Redis/managed store when scaling beyond one instance |
| Background lifecycle depends on in-process scheduler/cron | P2 | Missed runs if service restarts/downtime | Add Render cron/worker or external scheduler calling `npm run lifecycle:run`; monitor exit codes |
| No outbox queue for email/webhooks | P2 | Lost notifications on failure, retries absent | Persist outbox and worker with retry/dead-letter; add delivery status |
| Support attachments/threaded comments absent | P2 | Enterprise support experience incomplete | Add controlled encrypted object storage, malware scanning, comment thread and RBAC |
| Finance reconciliation/dispute ledger partial | P2 | Manual finance operations | Add settlement/reconciliation export, refund/dispute event handlers and finance runbook |
| No OpenAPI update for new routes | P2 | Integration docs drift | Update `src/server/services/openapi.ts` for privacy deletion cancel, support, org offboarding/export, billing lifecycle events |
| Webhook WorkOS event reconciliation incomplete | P1 | SSO deprovision latency | Confirm live WorkOS event schema and process user/membership/session revocation |
| Datastore backup/PITR verification absent | P1 | Unverified recovery | Restore drill with row-count evidence and RPO/RTO sign-off |
| Real-time/queue scaling & pgvector absent | P3 | Feature limitations, not blockers | Size architecture on real customer load before adding Redis/Temporal/pgvector |
