-- Better Auth core schema (hybrid identity: reuse public.users; own credential/session/verification tables).
-- Forward-only, idempotent. No existing auth table is removed or modified except adding users.image
-- and a default for users.uid so Better Auth can insert users without violating app-owned NOT NULL columns.

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS image text;
ALTER TABLE public.users ALTER COLUMN uid SET DEFAULT ('local_' || md5(random()::text || clock_timestamp()::text));

CREATE TABLE IF NOT EXISTS public.better_auth_account (
  id text PRIMARY KEY,
  account_id text NOT NULL,
  provider_id text NOT NULL,
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamp,
  refresh_token_expires_at timestamp,
  scope text,
  password text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_better_auth_account_provider_account
  ON public.better_auth_account (provider_id, account_id);
CREATE INDEX IF NOT EXISTS idx_better_auth_account_user
  ON public.better_auth_account (user_id);

CREATE TABLE IF NOT EXISTS public.better_auth_session (
  id text PRIMARY KEY,
  expires_at timestamp NOT NULL,
  token text NOT NULL UNIQUE,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  ip_address text,
  user_agent text,
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_better_auth_session_user
  ON public.better_auth_session (user_id);
CREATE INDEX IF NOT EXISTS idx_better_auth_session_expires
  ON public.better_auth_session (expires_at);

CREATE TABLE IF NOT EXISTS public.better_auth_verification (
  id text PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamp NOT NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_better_auth_verification_identifier
  ON public.better_auth_verification (identifier);
CREATE INDEX IF NOT EXISTS idx_better_auth_verification_expires
  ON public.better_auth_verification (expires_at);

-- Backfill one credential account per existing password user. Password format:
--   scrypt-v1$16384$8$1$<saltHex>$<hashHex>
-- Existing users keep their users.password_hash/password_salt columns for rollback;
-- new sign-ups and password resets write both representations.
INSERT INTO public.better_auth_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
SELECT
  'bacct_' || left(md5(u.id), 20),
  u.id,
  'credential',
  u.id,
  'scrypt-v1$16384$8$1$' || u.password_salt || '$' || u.password_hash,
  u.created_at,
  now()
FROM public.users u
WHERE u.password_hash IS NOT NULL
  AND u.password_salt IS NOT NULL
ON CONFLICT (provider_id, account_id) DO NOTHING;
