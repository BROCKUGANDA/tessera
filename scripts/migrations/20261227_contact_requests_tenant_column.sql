-- contact_requests carries inbound PII without a tenant arm: add the nullable
-- organization_id so tenant-scoped RLS can scope rows (null until assigned).
ALTER TABLE contact_requests ADD COLUMN IF NOT EXISTS organization_id text REFERENCES organizations(id) ON DELETE SET NULL;
UPDATE contact_requests SET organization_id = 'org_demo_meridian' WHERE organization_id IS NULL AND is_demo = true;
