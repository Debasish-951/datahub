import { pgTable, text, timestamp, uuid, boolean, jsonb, index } from "drizzle-orm/pg-core";

/** Server-backed shift handover notes & chart annotations. */
export const shiftNotesTable = pgTable("shift_notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  assetId: uuid("asset_id"),
  projectId: uuid("project_id"),
  metric: text("metric"),
  note: text("note").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  authorId: uuid("author_id"),
  authorName: text("author_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("shift_notes_asset_ts_idx").on(t.assetId, t.recordedAt),
  index("shift_notes_project_idx").on(t.projectId),
]);

/** Server-backed notification groups for alarm delivery across devices/teams. */
export const notificationGroupsTable = pgTable("notification_groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  projectId: uuid("project_id"),
  channels: jsonb("channels").$type<{
    emails?: string[];
    phones?: string[];
    webhookUrl?: string;
    teamsWebhookUrl?: string;
  }>().notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  index("notification_groups_project_idx").on(t.projectId),
]);

/** CMMS-Lite work orders linking alarms to maintenance actions & downtime causes. */
export const workOrdersTable = pgTable("work_orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  assetId: uuid("asset_id").notNull(),
  projectId: uuid("project_id"),
  alarmId: uuid("alarm_id"),
  title: text("title").notNull(),
  description: text("description"),
  priority: text("priority").notNull().default("medium"), // low | medium | high | critical
  status: text("status").notNull().default("open"),       // open | in_progress | completed | cancelled
  assignedTo: text("assigned_to"),
  downtimeReason: text("downtime_reason"),
  dueAt: timestamp("due_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  index("work_orders_asset_status_idx").on(t.assetId, t.status),
  index("work_orders_project_idx").on(t.projectId),
]);

/** Scheduled AI / operational summary reports. */
export const reportSchedulesTable = pgTable("report_schedules", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  projectId: uuid("project_id"),
  assetId: uuid("asset_id"),
  cadence: text("cadence").notNull().default("daily"),    // daily | weekly | shift
  timeOfDay: text("time_of_day").notNull().default("08:00"),
  recipients: jsonb("recipients").$type<string[]>().notNull().default([]),
  enabled: boolean("enabled").notNull().default(true),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("report_schedules_enabled_idx").on(t.enabled),
]);
