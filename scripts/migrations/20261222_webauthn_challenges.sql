-- PostgreSQL-backed WebAuthn challenge store (registration + passkey sign-in).
-- Pre-auth rows are keyed by `login:<email>` or `reg:<userId>` and expire after 5 minutes;
-- the table is therefore global/ops-scoped (no organization_id) like a2a_nonces and
-- service_health_samples, and is never exposed through a tenant API.
CREATE TABLE IF NOT EXISTS public.webauthn_challenges (
  key text PRIMARY KEY,
  challenge text NOT NULL,
  email text NOT NULL DEFAULT '',
  user_id text,
  org_id text,
  expires_at timestamp NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wa_challenges_expires ON public.webauthn_challenges (expires_at);
