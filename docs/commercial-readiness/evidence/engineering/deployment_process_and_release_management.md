# Deployment Process and Release Management

- Production: Render Node web service `srv-dciuum8u01pc73alddsg` (`render.yaml`: `npm ci --legacy-peer-deps && npm run build`, `preDeployCommand: node scripts/db-pre-deploy.mjs` (forward-only SQL migrations via `scripts/migrate.mjs`, then `scripts/apply-rls.mjs`), `npm start`, health `/api/health`; custom domain tessera.aiazimara.com). Latest verified deploy `dep-dcksmvp42hec739117ng` at `a8a0804`, live `2026-12-22T01:00:33Z`.
- Migrations: idempotent, timestamp-prefixed SQL files in `scripts/migrations/` recorded in `public.schema_migrations`; never destructive; production is at zero drift with local (84 tables incl. ledger).
- CI: lint/test/build; tracked-file secret scan; `npm audit --audit-level=high`; SBOM generation. Hosted CI currently blocked by GitHub account billing lock (CR-018); Render auto-deploy from `main` is the working path.
- Local verification after final pass: `npm run lint` PASS, `npm test` **53/53 PASS**, `npm run build` PASS, `npm run security:scan` PASS, `npm run smoke:prod` 7/7 PASS, production `scripts/verify-rls.mjs` `passed:true` (84 tables, 74 policies). Earlier local RLS staging, lifecycle purge test and signed Paystack webhook test passed.
- Rollback: Render previous deploy rollback; forward-only migrations with idempotent guards (no destructive migrations run). Logical restore and provider PITR drills executed (CR-007 partially closed; offsite/cross-region open).
- Change approval: production changes require owner review and rollback note; evidence of approvals not yet in repo.
