# Secret Rotation Runbook

**Owner:** Security / Platform. **Last verified against code:** 2026-12-22 (`src/server/services/mfaSecrets.ts`, `webhookSecrets.ts`, `mfaChallenge.ts`, `workos.ts`, `scripts/reencrypt-secrets.ts`, `src/domain/secretRotation.test.ts`).

This runbook covers rotating every production secret in Render (`tessera`, service `srv-dciuum8u01pc73alddsg`) with a rollback plan. None of the production values are rotated automatically; each rotation needs owner approval and a rollback record.

## 1. Secret inventory (production)

| Secret | Used by | Effect of rotation | Overlap support |
|---|---|---|---|
| `SESSION_SECRET` | HS256 session JWT (`workos.ts`), MFA challenge token (`mfaChallenge.ts`) | All active sessions and pending MFA challenges signed with the old key become invalid | **Yes** — set `SESSION_SECRET_PREVIOUS` to old value for one deploy; verification accepts both, new tokens use `SESSION_SECRET` |
| `MFA_SECRET_ENCRYPTION_KEY` | AES-256-GCM envelope for TOTP seeds (`mfaSecrets.ts`) | Existing `users.mfa_secret` / `mfa_pending_secret` can no longer decrypt | **Yes** — set `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS` to old key, then run `scripts/reencrypt-secrets.ts --apply` |
| `WEBHOOK_SECRET_ENCRYPTION_KEY` | AES-256-GCM envelope for outbound webhook signing secrets and remote-agent OAuth client secrets (`webhookSecrets.ts`, `a2aOauth.ts`) | Existing `webhook_endpoints.signing_secret` / `remote_agents.oauth_client_secret` cannot decrypt | **Yes** — set `WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS` to old key, then run `scripts/reencrypt-secrets.ts --apply` |
| `SQL_PASSWORD` | Render Postgres runtime role `tessera_app` | App loses DB access | Rotate together with Render env update; Render restarts with the new value |
| `SQL_ADMIN_PASSWORD` | `preDeployCommand` (`scripts/db-pre-deploy.mjs` → `migrate.mjs`, `apply-rls.mjs`) | Pre-deploy gate fails on next deploy | Rotate in Render dashboard and in the deploy env |
| `PAYSTACK_SECRET_KEY` / `PAYSTACK_PUBLIC_KEY` | Paystack REST calls, checkout | Old key stops working at Paystack | Rotate in Paystack dashboard, update Render env |
| `PAYSTACK_WEBHOOK_SECRET` | HMAC-SHA512 over `t=<ts>.` + raw body (`Paystack-Signature`), or legacy `X-Paystack-Signature` (`securityGuards.ts`) | Webhooks with the old signing secret get 401 | Rotate in Paystack dashboard (webhook signing secret), update Render env |
| `GEMINI_API_KEY` | Gemini AI orchestration | AI calls fail (`aiConfigured:false`) until updated | Rotate in Google AI Studio, update Render env |
| `RESEND_API_KEY` | Transactional email | Email sends fail | Rotate in Resend dashboard, update Render env |
| `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_WEBHOOK_SECRET` | WorkOS auth/SSO and webhook verification | Sign-in / SSO / webhook verification breaks | Rotate in WorkOS dashboard, update Render env |
| `SCIM_BEARER_TOKEN`, `SCIM_JWT_SECRET`, `SCIM_JWT_PUBLIC_KEY` | SCIM 2.0 bearer auth | SCIM clients need the new token | Notify enterprise customer before rotating |
| `FIREBASE_PRIVATE_KEY` / `FIREBASE_CLIENT_EMAIL` | Firebase Admin token verification | Firebase fallback sign-in fails | Rotate service-account key in Firebase console |

`JWT_SECRET` and `HMAC_SECRET` exist in Render but no code path reads them today (reserved for deployment integrations). Rotating them has no runtime effect.

## 2. Standard rotation procedure (zero-downtime capable)

1. **Approve and record.** Open an incident/rotation ticket with the secret name, reason (scheduled / incident), approver and rollback owner.
2. **Record the current deploy ID** (`render deploys list srv-dciuum8u01pc73alddsg`) as your rollback point.
3. **For envelope keys (`MFA_SECRET_ENCRYPTION_KEY`, `WEBHOOK_SECRET_ENCRYPTION_KEY`):**
   a. Copy the old value to `*_PREVIOUS` and set the new value in Render env (`render services` / dashboard).
   b. Deploy (push or `render deploys create`). Verify `/api/health` 200.
   c. Run the re-encryption script against production with the new and previous keys:
      - dry run: `npx tsx scripts/reencrypt-secrets.ts` → note `reencrypted` counts
      - apply: `npx tsx scripts/reencrypt-secrets.ts --apply`
      - re-run dry run: expect `reencrypted: 0` and `undecryptable: 0`.
      (Run from an environment with production `SQL_*` credentials, e.g. a Render one-off job: `render jobs create srv-dciuum8u01pc73alddsg --start-command "npx tsx scripts/reencrypt-secrets.ts --apply" --confirm`.)
   d. Remove `*_PREVIOUS` from Render env and redeploy.
4. **For `SESSION_SECRET`:**
   a. Set `SESSION_SECRET_PREVIOUS` = old value, set `SESSION_SECRET` = new 32+ random chars, deploy.
   b. Optionally wait one session TTL (1 h) so all old tokens expire naturally.
   c. Remove `SESSION_SECRET_PREVIOUS` and redeploy. After this, any old session is rejected (forced re-login).
5. **For provider keys (Paystack, Gemini, Resend, WorkOS, Firebase):** create the new key at the provider, update Render env, deploy, verify `/api/health`, `/api/public/status` and one live provider call (e.g. checkout quote, AI call), then revoke the old key at the provider.
6. **For database passwords:** rotate the role password in Postgres (admin connection), immediately update `SQL_PASSWORD` in Render and deploy; confirm `/api/health` returns `database:connected`.
7. **Verify after rotation:** `GET /api/health` (200, database connected, aiConfigured true), `npm run smoke:prod` (7/7), log in as a real user (if SESSION_SECRET rotated, a fresh login), and check Render logs for errors.
8. **Record evidence** in `production_verification_2026-12-22.md` or a new dated file: what was rotated, when, who approved, verification output, and rollback window.

## 3. Rollback

- **Envelope keys:** put the old value back as the current key (and if the re-encryption had already run, note that rows now carry new-key envelopes: set the new-key value as `*_PREVIOUS` so both decrypt). Re-deploy and verify.
- **`SESSION_SECRET`:** restore the old value (with `_PREVIOUS` removed) to keep old sessions valid, then re-run the rotation with a new key later.
- **Provider keys:** restore the old key at the provider/dashboard (do not delete old keys until verification passes).
- **DB password:** Render does not let you read back the previous password; rollback requires resetting the `tessera_app` role password via admin access and updating Render again. Keep the previous password in the approved secret store until verified.

## 4. Evidence

- Unit tests: `src/domain/secretRotation.test.ts` (3 tests) cover previous-key decryption, re-encryption flagging, and `SESSION_SECRET` overlap for session JWTs + MFA challenges; run via `npm test`.
- Script: `scripts/reencrypt-secrets.ts` — dry-run/apply, idempotent, prints counts only (no plaintext). Verified locally 2026-12-22 on seeded old-key envelopes: dry run → apply (`reencrypted: 1` MFA pending, `1` webhook) → re-run (`reencrypted: 0`) → decrypts with new key alone.
- Production rotation status: **not yet executed** (requires owner approval; see `LAUNCH_DEPENDENCIES.md`).
