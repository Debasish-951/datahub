-- Add nullable project_id to telemetry and rollup tables for fast project-scoped
-- backups, offboarding, exports, and multi-tenant retention.
-- Nullable by design so existing databases upgrade cleanly without rewriting
-- tables; run `pnpm --filter @workspace/db run backfill-project-id -- --yes`
-- to populate historical rows in safe batches.

ALTER TABLE "telemetry" ADD COLUMN IF NOT EXISTS "project_id" uuid;
CREATE INDEX IF NOT EXISTS "idx_telemetry_project_ts" ON "telemetry" ("project_id", "timestamp");

ALTER TABLE "telemetry_rollups" ADD COLUMN IF NOT EXISTS "project_id" uuid;
CREATE INDEX IF NOT EXISTS "idx_telemetry_rollups_project_bucket" ON "telemetry_rollups" ("project_id", "bucket");

ALTER TABLE "telemetry_rollups_15m" ADD COLUMN IF NOT EXISTS "project_id" uuid;
CREATE INDEX IF NOT EXISTS "idx_telemetry_rollups_15m_project_bucket" ON "telemetry_rollups_15m" ("project_id", "bucket");
