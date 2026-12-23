CREATE TABLE "notification_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"project_id" uuid,
	"channels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"project_id" uuid,
	"asset_id" uuid,
	"cadence" text DEFAULT 'daily' NOT NULL,
	"time_of_day" text DEFAULT '08:00' NOT NULL,
	"recipients" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_run_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_schedules_cadence_chk" CHECK ("report_schedules"."cadence" IN ('daily', 'weekly', 'shift')),
	CONSTRAINT "report_schedules_time_chk" CHECK ("report_schedules"."time_of_day" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
--> statement-breakpoint
CREATE TABLE "shift_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid,
	"project_id" uuid,
	"metric" text,
	"note" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"author_id" uuid,
	"author_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"project_id" uuid,
	"alarm_id" uuid,
	"title" text NOT NULL,
	"description" text,
	"priority" text DEFAULT 'medium' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assigned_to" text,
	"downtime_reason" text,
	"due_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_orders_priority_chk" CHECK ("work_orders"."priority" IN ('low', 'medium', 'high', 'critical')),
	CONSTRAINT "work_orders_status_chk" CHECK ("work_orders"."status" IN ('open', 'in_progress', 'completed', 'cancelled'))
);
--> statement-breakpoint
CREATE INDEX "notification_groups_project_idx" ON "notification_groups" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "report_schedules_enabled_idx" ON "report_schedules" USING btree ("enabled");--> statement-breakpoint
CREATE INDEX "report_schedules_project_idx" ON "report_schedules" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "shift_notes_asset_ts_idx" ON "shift_notes" USING btree ("asset_id","recorded_at");--> statement-breakpoint
CREATE INDEX "shift_notes_project_recorded_idx" ON "shift_notes" USING btree ("project_id","recorded_at");--> statement-breakpoint
CREATE INDEX "work_orders_asset_status_idx" ON "work_orders" USING btree ("asset_id","status");--> statement-breakpoint
CREATE INDEX "work_orders_project_created_idx" ON "work_orders" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "work_orders_alarm_idx" ON "work_orders" USING btree ("alarm_id");