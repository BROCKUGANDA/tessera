# Operational Runbooks

## Deploy
`git push origin main` (Render auto-deploy) or Render deploy; CI must pass lint/test/build/security scan/audit. Production env must pass startup validation. Verify `/api/health`, `/api/public/status`, landing page, sign-in. Keep previous deploy ID for rollback.

## Rollback
Rollback Render to previous known-good deploy in dashboard/CLI; verify health. Do not reverse destructive DB changes blindly; use forward-fix/migration plan. Lifecycle workers safe to disable via `ENABLE_LIFECYCLE_JOBS=false` if investigation needed.

## Lifecycle maintenance
Run `npm run lifecycle:run` or rely on `ENABLE_LIFECYCLE_JOBS=true` hourly. Review JSON counts/errors; alert on non-zero errors or missed run. Grace settings `PRIVACY_DELETION_GRACE_DAYS` and `BILLING_DUNNING_GRACE_DAYS`.

## RLS / least privilege
`APP_DB_USER=tessera_app npm run db:apply-rls` using admin credentials; verify policies and role; rotate runtime credentials; test sandbox + SSO/API key and negative cross-tenant queries.

## Billing incident
Check `/api/v1/org/billing/overview`, `webhook_events` for paystack processed/failed/rejected, Paystack dashboard transactions/subscriptions. Reprocess failed reference with `/billing/checkout/verify` only for own org; never manually set paid without verification. Cancel-at-period-end handled by lifecycle worker at `renewsAt`.

## Privacy request
Export via Privacy Center/`/org/export`; deletion request sets pending; cancel if requested before purge; monitor lifecycle logs/security events for last-admin blocks.

## Agent dead letters
Inspect `agent_task_retries`, agent task/tool logs, security events; pause agent or revoke authorization; notify owner if external action affected.
