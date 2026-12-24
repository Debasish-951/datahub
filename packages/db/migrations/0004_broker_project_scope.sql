-- Add optional project_id scope to brokers so MQTT subscribers can enforce
-- tenant/project isolation during ingestion (QA-CRIT-01).

ALTER TABLE "brokers" ADD COLUMN IF NOT EXISTS "project_id" uuid;
CREATE INDEX IF NOT EXISTS "idx_brokers_project_id" ON "brokers" ("project_id");
