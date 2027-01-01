-- 20270129_intelligence_engines.sql
-- Missing relationship-intelligence engines, ranking data structures and missing business modules.
-- Forward-only and idempotent.

-- 1. Relationship path cache fields
ALTER TABLE "relationship_paths" ADD COLUMN IF NOT EXISTS "path_score" double precision NOT NULL DEFAULT 0;
ALTER TABLE "relationship_paths" ADD COLUMN IF NOT EXISTS "edge_ids" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "relationship_paths" ADD COLUMN IF NOT EXISTS "evidence_confidence" double precision NOT NULL DEFAULT 0;
ALTER TABLE "relationship_paths" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
CREATE UNIQUE INDEX IF NOT EXISTS "uq_relationship_paths_org_pair" ON "relationship_paths" ("organization_id", "source_person_id", "target_person_id");
CREATE INDEX IF NOT EXISTS "idx_relationship_paths_org_source" ON "relationship_paths" ("organization_id", "source_person_id");

-- 2. Relationship health persistence
ALTER TABLE "relationships" ADD COLUMN IF NOT EXISTS "health_score" integer;
ALTER TABLE "relationships" ADD COLUMN IF NOT EXISTS "health_band" text;
ALTER TABLE "relationships" ADD COLUMN IF NOT EXISTS "health_computed_at" timestamp;
ALTER TABLE "relationships" ADD COLUMN IF NOT EXISTS "freshness_days" integer;
ALTER TABLE "relationships" ADD COLUMN IF NOT EXISTS "evidence_count" integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "idx_relationships_org_health" ON "relationships" ("organization_id", "health_score");

-- 3. Match candidate ranking fields and indexes
ALTER TABLE "match_candidates" ADD COLUMN IF NOT EXISTS "rank_score" double precision NOT NULL DEFAULT 0;
ALTER TABLE "match_candidates" ADD COLUMN IF NOT EXISTS "ranked_at" timestamp;
ALTER TABLE "match_candidates" ADD COLUMN IF NOT EXISTS "ranking_version" integer NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS "idx_matches_org_rank" ON "match_candidates" ("organization_id", "rank_score" DESC, "composite_score" DESC);
CREATE INDEX IF NOT EXISTS "idx_matches_org_intent_status" ON "match_candidates" ("organization_id", "intent_id", "status");
CREATE INDEX IF NOT EXISTS "idx_match_feedback_match" ON "match_feedback" ("match_id");
CREATE INDEX IF NOT EXISTS "idx_match_feedback_user" ON "match_feedback" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_match_explanations_match" ON "match_explanations" ("match_id");
CREATE INDEX IF NOT EXISTS "idx_intent_constraints_intent" ON "intent_constraints" ("intent_id");
CREATE INDEX IF NOT EXISTS "idx_relationship_evidence_rel" ON "relationship_evidence" ("relationship_id");

-- 4. Agent registry uniqueness (dedupe existing duplicates first)
DELETE FROM "agent_capabilities" a USING "agent_capabilities" b
  WHERE a."agent_id" = b."agent_id" AND a."capability_key" = b."capability_key" AND a."id" > b."id";
CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_capabilities_agent_key" ON "agent_capabilities" ("agent_id", "capability_key");
DELETE FROM "agent_versions" a USING "agent_versions" b
  WHERE a."agent_id" = b."agent_id" AND a."version" = b."version" AND a."id" > b."id";
CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_versions_agent_version" ON "agent_versions" ("agent_id", "version");

-- 5. Missing business modules: portfolios, portfolio items, abuse reports
CREATE TABLE IF NOT EXISTS "portfolios" (
  "id" text PRIMARY KEY,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "owner_user_id" text REFERENCES "users"("id") ON DELETE set null,
  "name" text NOT NULL,
  "description" text NOT NULL DEFAULT '',
  "segment_filters" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "status" text NOT NULL DEFAULT 'active',
  "is_demo" boolean NOT NULL DEFAULT false,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_portfolios_org" ON "portfolios" ("organization_id");

CREATE TABLE IF NOT EXISTS "portfolio_items" (
  "id" text PRIMARY KEY,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "portfolio_id" text NOT NULL REFERENCES "portfolios"("id") ON DELETE cascade,
  "item_type" text NOT NULL,
  "item_id" text NOT NULL,
  "notes" text NOT NULL DEFAULT '',
  "is_demo" boolean NOT NULL DEFAULT false,
  "created_at" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_portfolio_item" ON "portfolio_items" ("portfolio_id", "item_type", "item_id");
CREATE INDEX IF NOT EXISTS "idx_portfolio_items_org" ON "portfolio_items" ("organization_id");

CREATE TABLE IF NOT EXISTS "abuse_reports" (
  "id" text PRIMARY KEY,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "reporter_user_id" text REFERENCES "users"("id") ON DELETE set null,
  "target_type" text NOT NULL,
  "target_ref" text NOT NULL DEFAULT '',
  "category" text NOT NULL,
  "severity" text NOT NULL DEFAULT 'medium',
  "summary" text NOT NULL,
  "status" text NOT NULL DEFAULT 'open',
  "resolution" text NOT NULL DEFAULT '',
  "assigned_to_user_id" text REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now(),
  "resolved_at" timestamp,
  "is_demo" boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS "idx_abuse_reports_org_status" ON "abuse_reports" ("organization_id", "status");
