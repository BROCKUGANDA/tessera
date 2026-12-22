# Production Environment Architecture

**Updated:** 2026-12-22.

- **Edge:** Cloudflare DNS proxy → Render web service `srv-dciuum8u01pc73alddsg` (`tessera`, Frankfurt, eu-central-1).
- **Application:** Node/Express + Vite static build in production; `npm start` (`tsx server.ts`); startup validates `SQL_*`, `SESSION_SECRET`, `WEBAUTHN_RP_ID/ORIGIN`, `MFA_SECRET_ENCRYPTION_KEY`, `WEBHOOK_SECRET_ENCRYPTION_KEY` and fails closed if missing.
- **Runtime database access:** Render Postgres `tessera-db` (`dpg-dcj0v3ek1f9s739npg2g-a`, PostgreSQL 17.12, Frankfurt, 256 MB basic plan) via `SQL_*` secrets. Runtime role is least-privilege `tessera_app` (no superuser/bypassrls/createrole/createdb) after 2026-12-22; RLS policies enabled on **74 tables** (51 tenant + 18 parent-join child + 5 public); `platform_admin` NOLOGIN role recognized by policy for audited bypass paths. 8 global/identity/ops tables remain application-filtered by documented exception. Provider PITR verified via isolated restore (2026-12-22).
- **Health/ops:** Render health check path `/api/health`; owner failure email notifications enabled; in-process DB health monitor with email alert/recovery (`ENABLE_HEALTH_ALERTS=true`); persisted SLO samples (`ENABLE_SLO_SAMPLES=true` → `service_health_samples`); lifecycle worker enabled (`ENABLE_LIFECYCLE_JOBS=true`, `LIFECYCLE_SCHEDULER_CONFIRMED=true`).
- **Outbound providers:** WorkOS (User Management/SSO; Magic Auth currently disabled in WorkOS dashboard), Firebase Admin fallback, Resend (verified sender `contact@aiazimara.com`), Paystack live keys, Gemini (`store=false`).
- **Deployment:** Render auto-deploy from `main`; latest code verification deploy `dep-dcksakqjnfac73bhfjog` at commit `48be8614829e75538a428b98ad56690d935f6754` live `2026-12-22T00:34:04Z`; evidence/docs commit is redeployed from `main`. `.github/workflows/deploy.yml` self-hosted runner workflow remains queued; hosted CI blocked by external GitHub billing lock (CR-018).
- **Local development:** `.env` targets local PostgreSQL (port 5433/5434 depending local setup); do not use production secrets locally.
- **Known gaps:** shared staging environment not established; cross-region/offsite backup not verified; Render service plan/capacity (`2c-4g` per CLI vs blueprint `starter`) and zero-downtime behavior need review before SLA; WorkOS owner sign-up/auth methods pending.
