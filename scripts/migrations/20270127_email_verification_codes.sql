-- Inline email verification codes for the sign-up OTP flow.
-- Global auth table (no organization_id, so tenant RLS does not apply), matching
-- the Better Auth tables. Only an HMAC-SHA-256 digest is stored; plaintext codes
-- exist solely in the outgoing email. Rows are single-use (consumed_at) and a
-- fresh issue replaces any outstanding code for the same user.
CREATE TABLE IF NOT EXISTS public.email_verification_codes (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  expires_at timestamp with time zone NOT NULL,
  last_attempt_at timestamp with time zone,
  consumed_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_verification_codes_user
  ON public.email_verification_codes (user_id, consumed_at);
CREATE INDEX IF NOT EXISTS idx_email_verification_codes_expires
  ON public.email_verification_codes (expires_at);
