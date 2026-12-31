-- C-07: one usage meter row per organization/metric/period. Remove any
-- pre-existing duplicate rows (keep the newest row per tuple), then enforce the
-- invariant that the atomic usage ledger relies on.
DELETE FROM usage_records a
USING usage_records b
WHERE a.organization_id = b.organization_id
  AND a.metric_key = b.metric_key
  AND a.period_label = b.period_label
  AND (a.recorded_at, a.id) < (b.recorded_at, b.id);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_usage_records_org_metric_period"
  ON "usage_records" ("organization_id", "metric_key", "period_label");
