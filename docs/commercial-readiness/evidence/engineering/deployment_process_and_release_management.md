# Deployment Process and Release Management

- Production: Render Node web service `srv-dciuum8u01pc73alddsg` (`render.yaml`: `npm ci --legacy-peer-deps && npm run build`, `npm start`, health `/api/health`; custom domain tessera.aiazimara.com).
- CI: lint/test/build; tracked-file secret scan; `npm audit --audit-level=high`; SBOM generation. No protected-release/signed-artifact gate yet.
- Local verification after this pass: `npm run lint`, `npm test` (50/50), `npm run build`, `npm run security:scan`, `npm run db:apply-rls` (local staging), lifecycle purge test, local signed Paystack webhook test.
- Rollback: Render previous deploy rollback; forward-only DB migration plan required (no destructive migrations run). Backup/restore drill is outstanding (CR-007).
- Change approval: production changes require owner review and rollback note; evidence of approvals not yet in repo.
