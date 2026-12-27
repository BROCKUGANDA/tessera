-- Persisted outbound-webhook retry queue: retries survive restarts; the poller
-- drains due rows at boot and every 15s.
CREATE TABLE IF NOT EXISTS webhook_retry_queue (
  id text PRIMARY KEY,
  endpoint_id text NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  envelope text NOT NULL,
  payload_summary text NOT NULL DEFAULT '',
  attempt integer NOT NULL DEFAULT 1,
  next_attempt_at timestamp NOT NULL,
  key text NOT NULL UNIQUE,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wh_retry_org ON webhook_retry_queue(organization_id);
CREATE INDEX IF NOT EXISTS idx_wh_retry_due ON webhook_retry_queue(next_attempt_at);
