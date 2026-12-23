CREATE SEQUENCE "public"."activity_logs_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "audit_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"entry_id" text,
	"dedupe_key" text,
	"status" text DEFAULT 'active' NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_by" text,
	"acknowledged_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "backup_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text NOT NULL,
	"size_bytes" bigint,
	"location" text,
	"includes_uploads" boolean DEFAULT false NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"offsite" boolean DEFAULT false NOT NULL,
	"host" text,
	"message" text
);
--> statement-breakpoint
CREATE TABLE "data_archives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"day" text NOT NULL,
	"path" text NOT NULL,
	"rows" integer NOT NULL,
	"bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"restored_at" timestamp with time zone,
	"restored_by" text,
	"restored_rows" integer,
	CONSTRAINT "data_archives_day_unique" UNIQUE("day")
);
--> statement-breakpoint
CREATE TABLE "data_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"summary" text NOT NULL,
	"estimated_rows" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by_id" uuid,
	"requested_by" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by_id" uuid,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"rows_deleted" integer,
	"finished_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "data_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"reason" text,
	"asset_id" uuid,
	"metric" text,
	"from_ts" timestamp with time zone,
	"to_ts" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"released_by" text,
	"released_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ingest_rejections" (
	"hour" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"route" text NOT NULL,
	"status" integer NOT NULL,
	"code" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_message" text,
	"last_client" text,
	CONSTRAINT "ingest_rejections_hour_source_route_status_code_pk" PRIMARY KEY("hour","source","route","status","code")
);
--> statement-breakpoint
CREATE TABLE "system_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_at" timestamp with time zone,
	"acknowledged_by" text,
	"acknowledged_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"notify_result" text
);
--> statement-breakpoint
CREATE TABLE "api_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"api_client_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"api_client_id" uuid NOT NULL,
	"key" text NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"status_code" integer NOT NULL,
	"body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_request_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"api_client_id" uuid NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"status_code" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"ip" text,
	"ts" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "destination_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" bigint NOT NULL,
	"destination_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_status_code" integer,
	"last_error" text,
	"duration_ms" integer,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"asset_id" uuid,
	"project_id" uuid,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pull_connectors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"description" text,
	"project_id" uuid,
	"enabled" boolean DEFAULT false NOT NULL,
	"interval_sec" integer DEFAULT 60 NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_enc" text,
	"last_run_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_status" text,
	"last_error" text,
	"run_count" integer DEFAULT 0 NOT NULL,
	"records_read" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plant_twins" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"project_id" uuid,
	"owner_id" uuid,
	"scene" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "retention_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger" text NOT NULL,
	"user_id" uuid,
	"username" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"telemetry_deleted" integer DEFAULT 0 NOT NULL,
	"details" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"operational" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "telemetry_rollups_15m" (
	"asset_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"bucket" timestamp with time zone NOT NULL,
	"rows" integer NOT NULL,
	"n" integer NOT NULL,
	"sum" double precision,
	"min" double precision,
	"max" double precision,
	CONSTRAINT "telemetry_rollups_15m_asset_id_metric_bucket_pk" PRIMARY KEY("asset_id","metric","bucket")
);
--> statement-breakpoint
CREATE TABLE "telemetry_rollups" (
	"asset_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"bucket" timestamp with time zone NOT NULL,
	"rows" integer NOT NULL,
	"n" integer NOT NULL,
	"sum" double precision,
	"min" double precision,
	"max" double precision,
	CONSTRAINT "telemetry_rollups_asset_id_metric_bucket_pk" PRIMARY KEY("asset_id","metric","bucket")
);
--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "seq" bigint DEFAULT nextval('activity_logs_seq') NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "actor_user_id" text;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "changes" jsonb;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "outcome" text DEFAULT 'success' NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "ip" text;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "user_agent" text;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "correlation_id" text;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "asset_id" text;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "project_id" text;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "prev_hash" text;--> statement-breakpoint
ALTER TABLE "activity_logs" ADD COLUMN "hash" text;--> statement-breakpoint
ALTER TABLE "api_clients" ADD COLUMN "previous_secret_hash" text;--> statement-breakpoint
ALTER TABLE "api_clients" ADD COLUMN "previous_secret_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_clients" ADD COLUMN "allowed_asset_ids" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_clients" ADD COLUMN "max_rows" integer;--> statement-breakpoint
ALTER TABLE "api_clients" ADD COLUMN "max_range_days" integer;--> statement-breakpoint
ALTER TABLE "api_clients" ADD COLUMN "sandbox" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "api_clients" ADD COLUMN "template" text;--> statement-breakpoint
ALTER TABLE "destinations" ADD COLUMN "delivery_mode" text DEFAULT 'direct' NOT NULL;--> statement-breakpoint
ALTER TABLE "destinations" ADD COLUMN "signature_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "destinations" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "destinations" ADD COLUMN "max_attempts" integer DEFAULT 6 NOT NULL;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "plant_twins" ADD CONSTRAINT "plant_twins_project_id_assets_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plant_twins" ADD CONSTRAINT "plant_twins_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_alerts_status_idx" ON "audit_alerts" USING btree ("status","raised_at");--> statement-breakpoint
CREATE INDEX "audit_alerts_dedupe_idx" ON "audit_alerts" USING btree ("dedupe_key","raised_at");--> statement-breakpoint
CREATE INDEX "idx_backup_runs_started" ON "backup_runs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "idx_data_change_requests_status" ON "data_change_requests" USING btree ("status","requested_at");--> statement-breakpoint
CREATE INDEX "idx_system_alerts_key_status" ON "system_alerts" USING btree ("key","status");--> statement-breakpoint
CREATE UNIQUE INDEX "api_access_tokens_hash_idx" ON "api_access_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "api_access_tokens_client_idx" ON "api_access_tokens" USING btree ("api_client_id");--> statement-breakpoint
CREATE INDEX "api_access_tokens_expires_idx" ON "api_access_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "api_idempotency_client_key_idx" ON "api_idempotency_keys" USING btree ("api_client_id","key");--> statement-breakpoint
CREATE INDEX "api_idempotency_created_idx" ON "api_idempotency_keys" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "api_request_log_client_ts_idx" ON "api_request_log" USING btree ("api_client_id","ts");--> statement-breakpoint
CREATE INDEX "api_request_log_ts_idx" ON "api_request_log" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "destination_deliveries_due_idx" ON "destination_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "destination_deliveries_dest_idx" ON "destination_deliveries" USING btree ("destination_id","created_at");--> statement-breakpoint
CREATE INDEX "integration_events_created_idx" ON "integration_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "integration_events_project_idx" ON "integration_events" USING btree ("project_id","id");--> statement-breakpoint
CREATE INDEX "pull_connectors_enabled_idx" ON "pull_connectors" USING btree ("enabled");--> statement-breakpoint
CREATE INDEX "plant_twins_project_idx" ON "plant_twins" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "plant_twins_owner_idx" ON "plant_twins" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "idx_retention_runs_started" ON "retention_runs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "idx_telemetry_rollups_15m_bucket" ON "telemetry_rollups_15m" USING btree ("bucket");--> statement-breakpoint
CREATE INDEX "idx_telemetry_rollups_bucket" ON "telemetry_rollups" USING btree ("bucket");--> statement-breakpoint
CREATE UNIQUE INDEX "activity_logs_seq_idx" ON "activity_logs" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "activity_logs_actor_idx" ON "activity_logs" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX "activity_logs_category_idx" ON "activity_logs" USING btree ("category");--> statement-breakpoint
CREATE INDEX "activity_logs_action_idx" ON "activity_logs" USING btree ("action");--> statement-breakpoint
CREATE INDEX "activity_logs_target_idx" ON "activity_logs" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "activity_logs_asset_idx" ON "activity_logs" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "activity_logs_project_idx" ON "activity_logs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "alarm_history_asset_triggered_idx" ON "alarm_history" USING btree ("asset_id","triggered_at");--> statement-breakpoint
CREATE INDEX "api_clients_secret_hash_idx" ON "api_clients" USING btree ("client_secret_hash");--> statement-breakpoint
CREATE INDEX "api_clients_ingest_token_hash_idx" ON "api_clients" USING btree ("ingest_token_hash");--> statement-breakpoint
CREATE INDEX "api_clients_prev_secret_hash_idx" ON "api_clients" USING btree ("previous_secret_hash");--> statement-breakpoint
CREATE INDEX "assets_identifier_idx" ON "assets" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "assets_parent_idx" ON "assets" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "users_status_idx" ON "users" USING btree ("status");