-- Independent audit chain count for verify (H9): backfill from current rows.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS audit_expected_count integer NOT NULL DEFAULT 0;
UPDATE organizations o SET audit_expected_count = (SELECT count(*) FROM audit_events a WHERE a.organization_id = o.id);
