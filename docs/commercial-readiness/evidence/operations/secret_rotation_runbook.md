# Secret Rotation Runbook

**Owner:** Security / Platform. **Last verified against code:** 2026-12-31 (`src/server/services/fieldEncryption.ts`, `mfaSecrets.ts`, `webhookSecrets.ts`, `secretReencryption.ts`, `mfaChallenge.ts`, `scripts/reencrypt-secrets.ts`, `scripts/backfill-at-rest-encryption.ts`, `src/domain/secretRotation.test.ts`).

This runbook covers rotating every production secret in Render (`tessera`, service `srv-dciuum8u01pc73alddsg`) with a rollback plan. None of the production values are rotated automatically; each rotation needs owner approval and a rollback record.

## 1. Secret inventory (production)

| Secret | Used by | Effect of rotation | Overlap support |
|---|---|---|---|
| `SESSION_SECRET` | HS256 session JWT (`sessionJwt.ts`), password-reset/verification HMAC tokens (`localAuth.ts`), MFA challenge token (`mfaChallenge.ts`) | Sessions/tokens signed with the old key become invalid; outstanding reset links are invalidated immediately | **Yes** - set `SESSION_SECRET_PREVIOUS` to old value for one deploy; verification accepts both, new tokens use `SESSION_SECRET` |
| `MFA_SECRET_ENCRYPTION_KEY` | AES-256-GCM v2 envelope (HKDF-SHA256 purpose key + AAD) for TOTP seeds (`mfaSecrets.ts`) | Existing `users.mfa_secret` / `mfa_pending_secret` can no longer decrypt | **Yes** - set `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS` to old key, then run `scripts/reencrypt-secrets.ts --apply`; legacy `mfav1:` envelopes are upgraded to v2 |
| `WEBHOOK_SECRET_ENCRYPTION_KEY` | AES-256-GCM v2 envelope for outbound webhook signing secrets (`signing_secret`, `previous_signing_secret`) and remote-agent OAuth client secrets (`webhookSecrets.ts`, `a2aOauth.ts`); also the fallback root for general data-at-rest fields (email outbox, saved Paystack credentials) when `DATA_ENCRYPTION_KEY` is unset | Existing webhook/OAuth and data-at-rest envelopes cannot decrypt | **Yes** - set `WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS` to old key, then run `scripts/reencrypt-secrets.ts --apply` and `scripts/backfill-at-rest-encryption.ts --apply` |
| `DATA_ENCRYPTION_KEY` (optional) | Dedicated root for general data-at-rest fields (email outbox bodies, saved Paystack authorization refs/subscription email tokens) | Same as above for data fields; secret envelopes still use their dedicated keys | **Yes** - set `DATA_ENCRYPTION_KEY_PREVIOUS` to old key, then run `scripts/backfill-at-rest-encryption.ts --apply` |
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
3. **For envelope keys (`MFA_SECRET_ENCRYPTION_KEY`, `WEBHOOK_SECRET_ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY`):**
   a. Copy the old value to the matching `*_PREVIOUS` env var and set the new value in Render env (`render services` / dashboard).
   b. Deploy (push or `render deploys create`). Verify `/api/health` 200.
   c. Run the re-encryption and data-at-rest backfill scripts against production with the new and previous keys:
      - dry run: `npx tsx scripts/reencrypt-secrets.ts` and `npx tsx scripts/backfill-at-rest-encryption.ts`; note `reencrypted`/`migrated` counts
      - apply: `npx tsx scripts/reencrypt-secrets.ts --apply` and `npx tsx scripts/backfill-at-rest-encryption.ts --apply`
      - re-run dry runs: expect `reencrypted: 0`, `migrated: 0`, `undecryptable: 0`, and no `rawLegacy`/`problems`.
      `reencrypt-secrets.ts` covers `users.mfa_secret`, `users.mfa_pending_secret`, `webhook_endpoints.signing_secret`, `webhook_endpoints.previous_signing_secret`, and `remote_agents.oauth_client_secret`; undecryptable rows are reported and make it exit non-zero. `backfill-at-rest-encryption.ts` covers `payment_methods.provider_method_ref(_enc)`, `subscriptions.paystack_subscription_code` / `paystack_email_token_enc` / `_hash`, and `email_outbox.html_body` / `text_body` (terminal sent/dead rows have bodies cleared).
      Run from an environment with production `SQL_*` credentials, e.g. a Render one-off job: `render jobs create srv-dciuum8u01pc73alddsg --start-command "npx tsx scripts/reencrypt-secrets.ts --apply" --confirm` (then the backfill script).
   d. Remove `*_PREVIOUS` from Render env and redeploy.
4. **For `SESSION_SECRET`:**
   a. Set `SESSION_SECRET_PREVIOUS` = old value, set `SESSION_SECRET` = new 32+ random chars, deploy.
   b. Optionally wait the full session TTL (7 days) so old sessions expire naturally; removing the previous secret earlier forces those users to sign in again. Outstanding password-reset/verification links are not accepted under `SESSION_SECRET_PREVIOUS` and will need to be reissued.
   c. Remove `SESSION_SECRET_PREVIOUS` and redeploy. After this, any old session is rejected.
5. **For provider keys (Paystack, Gemini, Resend, WorkOS, Firebase):** create the new key at the provider, update Render env, deploy, verify `/api/health`, `/api/public/status` and one live provider call (e.g. checkout quote, AI call), then revoke the old key at the provider.
6. **For database passwords:** rotate the role password in Postgres (admin connection), immediately update `SQL_PASSWORD` in Render and deploy; confirm `/api/health` returns `database:connected`. Database connections must stay on TLS (`SQL_SSL=require`/`verify-*`); `preDeployCommand` uses the same shared TLS helper.
7. **Verify after rotation:** `GET /api/health` (200, database connected, aiConfigured true), `npm run smoke:prod`, log in as a real user (if `SESSION_SECRET` rotated, a fresh login), and check Render logs for errors.
8. **Record evidence** in a dated file under `docs/commercial-readiness/evidence/operations/`: what was rotated, when, who approved, verification output, and rollback window.

## 3. Rollback

- **Envelope keys:** put the old value back as the current key (and if re-encryption already ran, note rows now carry new-key envelopes: set the new-key value as `*_PREVIOUS` so both decrypt; this exception does not apply to `SESSION_SECRET`). Re-deploy and verify.
- **`SESSION_SECRET`:** restore the old value (with `_PREVIOUS` removed) to keep old sessions valid, then re-run the rotation with a new key later.
- **Provider keys:** restore the old key at the provider/dashboard (do not delete old keys until verification passes).
- **DB password:** Render does not let you read back the previous password; rollback requires resetting the `tessera_app` role password via admin access and updating Render again. Keep the previous password in the approved secret store until verified.

## 4. Evidence

- Unit tests: `src/domain/secretRotation.test.ts` covers AES-256-GCM v2 random IVs, HKDF purpose separation/AAD binding, legacy v1 compatibility, previous-key rotation, `previous_signing_secret` migration, undecryptable-row reporting, Paystack credential helpers, data-at-rest previous-key fallback, and `SESSION_SECRET` overlap for session JWTs + MFA challenges; run via `npm test`.
- Scripts: `scripts/reencrypt-secrets.ts` and `scripts/backfill-at-rest-encryption.ts` are dry-run/apply, idempotent, and print counts only (no plaintext). Both exit non-zero if undecryptable or unprotected rows remain; v1→v2 re-encryption works with the current key alone.
- Data-at-rest encryption tests also cover email-outbox AAD binding (`src/server/services/emailOutbox.test.ts`) and transport/DB TLS config (`src/server/config.test.ts`).
- Production rotation status: **not yet executed** (requires owner approval; see `LAUNCH_DEPENDENCIES.md`). Initial data-at-rest backfill is executed after the at-rest encryption release is live.
