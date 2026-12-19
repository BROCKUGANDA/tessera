# Operations Runbook & Edge-Case Matrix — Tessera

## 1. Runtime & Commands
- **Development:** `npm run dev` (`tsx server.ts` on `0.0.0.0:3000`)
- **Production Build:** `npm run build` (`vite build`)
- **Production Start:** `npm start` (`tsx server.ts` with `NODE_ENV=production`)
- **Type Check:** `npm run lint` (`tsc --noEmit`)
- **Unit Tests:** `npm test` (`tsx --test src/domain/domain.test.ts`)

## 2. Database & Migrations
- Schema lives in `src/db/schema.ts`; Drizzle Kit config lives in `src/db/drizzle.config.ts`.
- Apply schema changes via AI Studio Cloud SQL `UpdateSchema` (`drizzle-kit push --config=src/db/drizzle.config.ts --force`).
- Verify columns via `information_schema.columns` before deploying.
- Cloud SQL managed backups and point-in-time recovery should be enabled at the GCP instance level prior to production customer onboarding.

## 3. Health & Monitoring
- Probe `GET /api/health` (returns HTTP 200 when Express and PostgreSQL pool respond, HTTP 503 on degraded DB).
- Never log email bodies, private agent memories, tokens, or `GEMINI_API_KEY`.

## 4. Non-Negotiable Edge-Case Matrix (§14 Summary)
| Scenario | Detection | Safe Fallback | Audit Event |
|---|---|---|---|
| One approves, other declines | State machine on `/decline` | Transition to `declined`; identities remain redacted | `intro.declined` |
| Proposal edited after partial approval | `version` increment | Prior approvals invalidated; re-approval required | `intro.version_bumped` |
| Approval expired | `expiresAt < now` check | Transition to `expired`; reject reveal | `intro.expired` |
| Old approval replayed | Version / duplicate / terminal check | HTTP 409 Conflict; no state mutation | `security.replay_blocked` |
| Participant revokes before reveal | `POST /withdraw` | Transition to `withdrawn`; write `consent_revocations` | `consent.revoked` |
| Blocked entity resubmitted | `blocks` + `suppression_rules` lookup | Proposal blocked (HTTP 403) | `policy.suppression_hit` |
| Cross-tenant access attempt | Server-side `organizationId` mismatch | HTTP 403/404 without confirming existence | `security.cross_tenant_denied` |
| Remote A2A replay / bad SSRF URL | `a2a_nonces` / `validateExternalUrl` | Reject request before network call | `a2a.request_rejected` |
| Gemini API unavailable / key missing | Catch upstream error | HTTP 502/503; UI displays manual fallback | `ai.call_failed` |
