-- CR-012 shared security state + CR-015 email outbox.
-- Global tables (no organization_id): security/worker state is not tenant data.
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  capacity double precision NOT NULL,
  refill_per_second double precision NOT NULL,
  tokens double precision NOT NULL,
  last_refill timestamptz NOT NULL DEFAULT now(),
  last_used timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_expires ON rate_limit_buckets (expires_at);

CREATE OR REPLACE FUNCTION consume_rate_limit_bucket(
  p_bucket_key text,
  p_capacity double precision,
  p_refill_per_second double precision,
  p_ttl_seconds integer
) RETURNS TABLE(allowed boolean, retry_after_seconds double precision, remaining integer)
LANGUAGE plpgsql AS $$
DECLARE
  v_capacity double precision;
  v_refill double precision;
  v_tokens double precision;
  v_last_refill timestamptz;
  v_now timestamptz := now();
  v_available double precision;
BEGIN
  INSERT INTO rate_limit_buckets (bucket_key, capacity, refill_per_second, tokens, last_refill, last_used, expires_at)
  VALUES (p_bucket_key, p_capacity, p_refill_per_second, p_capacity, v_now, v_now, v_now + make_interval(secs => p_ttl_seconds))
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT b.capacity, b.refill_per_second, b.tokens, b.last_refill
    INTO v_capacity, v_refill, v_tokens, v_last_refill
    FROM rate_limit_buckets b
   WHERE b.bucket_key = p_bucket_key
   FOR UPDATE;

  -- Adopt the caller's policy on every consume so a deploy that tunes a limiter
  -- takes effect immediately instead of first-writer-wins until bucket expiry.
  v_capacity := p_capacity;
  v_refill := p_refill_per_second;

  -- Defensive pruning: expired buckets cannot accumulate even when the
  -- lifecycle job that normally prunes them is disabled.
  IF random() < 0.01 THEN
    DELETE FROM rate_limit_buckets WHERE expires_at < now();
  END IF;

  v_available := LEAST(v_capacity, v_tokens + EXTRACT(EPOCH FROM (v_now - v_last_refill)) * v_refill);
  IF v_available >= 1 THEN
    UPDATE rate_limit_buckets
       SET capacity = v_capacity, refill_per_second = v_refill, tokens = v_available - 1,
           last_refill = v_now, last_used = v_now, expires_at = v_now + make_interval(secs => p_ttl_seconds)
     WHERE bucket_key = p_bucket_key;
    RETURN QUERY SELECT true, 0::double precision, floor(v_available - 1)::integer;
  ELSE
    UPDATE rate_limit_buckets
       SET capacity = v_capacity, refill_per_second = v_refill, tokens = GREATEST(v_available, 0),
           last_refill = v_now, last_used = v_now, expires_at = v_now + make_interval(secs => p_ttl_seconds)
     WHERE bucket_key = p_bucket_key;
    RETURN QUERY SELECT false,
      GREATEST(0::double precision, (1 - v_available) / GREATEST(v_refill, 0.000001)),
      0;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS auth_lockout_records (
  key_hash text PRIMARY KEY,
  failures integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION record_auth_lockout_failure(
  p_key_hash text,
  p_now timestamptz,
  p_window_seconds integer,
  p_max_failures integer,
  p_lock_seconds integer
) RETURNS TABLE(failures integer, locked_until timestamptz)
LANGUAGE plpgsql AS $$
DECLARE
  v_failures integer;
  v_locked_until timestamptz;
BEGIN
  INSERT INTO auth_lockout_records (key_hash, failures, window_started_at, locked_until, updated_at)
  VALUES (p_key_hash, 1, p_now, NULL, p_now)
  ON CONFLICT (key_hash) DO UPDATE SET
    failures = CASE
      WHEN auth_lockout_records.window_started_at < p_now - make_interval(secs => p_window_seconds)
        OR (auth_lockout_records.locked_until IS NOT NULL AND auth_lockout_records.locked_until <= p_now)
      THEN 1 ELSE auth_lockout_records.failures + 1 END,
    window_started_at = CASE
      WHEN auth_lockout_records.window_started_at < p_now - make_interval(secs => p_window_seconds)
        OR (auth_lockout_records.locked_until IS NOT NULL AND auth_lockout_records.locked_until <= p_now)
      THEN p_now ELSE auth_lockout_records.window_started_at END,
    locked_until = CASE
      WHEN (CASE
        WHEN auth_lockout_records.window_started_at < p_now - make_interval(secs => p_window_seconds)
          OR (auth_lockout_records.locked_until IS NOT NULL AND auth_lockout_records.locked_until <= p_now)
        THEN 1 ELSE auth_lockout_records.failures + 1 END) >= p_max_failures
      THEN p_now + make_interval(secs => p_lock_seconds) ELSE NULL END,
    updated_at = p_now
  RETURNING auth_lockout_records.failures, auth_lockout_records.locked_until
    INTO v_failures, v_locked_until;
  RETURN QUERY SELECT v_failures, v_locked_until;
END $$;

CREATE TABLE IF NOT EXISTS totp_step_watermarks (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_step bigint NOT NULL,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mfa_challenge_consumed (
  jti text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mfa_challenge_consumed_expires ON mfa_challenge_consumed (expires_at);

CREATE TABLE IF NOT EXISTS email_outbox (
  id text PRIMARY KEY,
  label text NOT NULL,
  recipient text NOT NULL,
  subject text NOT NULL,
  html_body text NOT NULL,
  text_body text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  provider_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  dead_lettered_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_email_outbox_due ON email_outbox (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_email_outbox_created ON email_outbox (created_at);
