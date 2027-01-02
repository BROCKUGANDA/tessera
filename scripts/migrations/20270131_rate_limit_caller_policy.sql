-- Adopt caller bucket policy on consume and prune expired rows defensively.
-- Separate migration: the 20261231 file is already applied in production, so its
-- checksum must not change; this file redefines the consume function instead.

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

