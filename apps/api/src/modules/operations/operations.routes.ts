/**
 * Operational APIs:
 *  - Shift Notes & Annotations (/api/shift-notes)
 *  - Server-side Notification Groups (/api/notification-groups)
 *  - CMMS-Lite Work Orders (/api/work-orders)
 *  - Scheduled AI Reports (/api/report-schedules)
 *  - Server-side Anomaly Baseline (/api/assets/:assetId/baseline)
 */
import { Router, type IRouter } from "express";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import {
  db,
  shiftNotesTable,
  notificationGroupsTable,
  workOrdersTable,
  reportSchedulesTable,
} from "@workspace/db";
import { logActivity } from "../audit/activity-log.routes";
import { checkOutboundUrl } from "../../core/outbound-url";
import { assetScope } from "../auth/project-access";

async function allowedRootIds(req: any): Promise<string[] | null> {
  const scope = await assetScope(req);
  return scope ? [...scope.roots] : null;
}

const router: IRouter = Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function badId(res: any, label = "Invalid id") {
  res.status(400).json({ error: label });
}

// ── 1. Shift Notes ────────────────────────────────────────────────────────────
const ShiftNoteBody = z.object({
  assetId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  metric: z.string().max(120).nullable().optional(),
  note: z.string().trim().min(1).max(2000),
  recordedAt: z.string().datetime().optional(),
});

router.get("/shift-notes", async (req, res): Promise<void> => {
  const { assetId, limit } = req.query as Record<string, string>;
  const conds = [];
  if (assetId && UUID_RE.test(assetId)) conds.push(eq(shiftNotesTable.assetId, assetId));
  const allowed = await allowedRootIds(req);
  if (allowed !== null) {
    if (allowed.length === 0) { res.json([]); return; }
    conds.push(sql`${shiftNotesTable.projectId} = ANY(${allowed}::uuid[])`);
  }
  const lim = Math.min(200, Math.max(1, Number(limit ?? 100) || 100));
  const rows = await db
    .select()
    .from(shiftNotesTable)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(shiftNotesTable.recordedAt))
    .limit(lim);
  res.json(rows);
});

router.post("/shift-notes", async (req, res): Promise<void> => {
  const parsed = ShiftNoteBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid shift note", details: parsed.error.flatten() }); return; }
  const user = req.principal?.user;
  const [row] = await db.insert(shiftNotesTable).values({
    assetId: parsed.data.assetId ?? null,
    projectId: parsed.data.projectId ?? null,
    metric: parsed.data.metric ?? null,
    note: parsed.data.note,
    recordedAt: parsed.data.recordedAt ? new Date(parsed.data.recordedAt) : new Date(),
    authorId: user?.id ?? null,
    authorName: user?.username ?? null,
  }).returning();
  await logActivity("shift_note.create", "operations", row.id, row.metric ?? "note", row.note.slice(0, 120), req);
  res.status(201).json(row);
});

router.delete("/shift-notes/:id", async (req, res): Promise<void> => {
  if (!UUID_RE.test(req.params.id)) { badId(res); return; }
  const [deleted] = await db.delete(shiftNotesTable).where(eq(shiftNotesTable.id, req.params.id)).returning();
  if (!deleted) { res.status(404).json({ error: "Shift note not found" }); return; }
  await logActivity("shift_note.delete", "operations", deleted.id, deleted.metric ?? "note", "Deleted shift note", req);
  res.json({ ok: true });
});

// ── 2. Server-Side Notification Groups ────────────────────────────────────────
const NotificationGroupBody = z.object({
  name: z.string().trim().min(1).max(120),
  projectId: z.string().uuid().nullable().optional(),
  enabled: z.boolean().optional(),
  channels: z.object({
    emails: z.array(z.string().email().max(200)).max(50).optional(),
    phones: z.array(z.string().min(6).max(30)).max(50).optional(),
    webhookUrl: z.string().url().max(500).optional().or(z.literal("")),
    teamsWebhookUrl: z.string().url().max(500).optional().or(z.literal("")),
  }).default({}),
});

router.get("/notification-groups", async (req, res): Promise<void> => {
  const allowed = await allowedRootIds(req);
  const rows = await db
    .select()
    .from(notificationGroupsTable)
    .where(
      allowed === null
        ? undefined
        : allowed.length === 0
          ? sql`false`
          : sql`${notificationGroupsTable.projectId} IS NULL OR ${notificationGroupsTable.projectId} = ANY(${allowed}::uuid[])`,
    )
    .orderBy(desc(notificationGroupsTable.createdAt));
  res.json(rows);
});

router.post("/notification-groups", async (req, res): Promise<void> => {
  const parsed = NotificationGroupBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid notification group", details: parsed.error.flatten() }); return; }
  for (const url of [parsed.data.channels.webhookUrl, parsed.data.channels.teamsWebhookUrl]) {
    if (url) {
      const check = checkOutboundUrl(url);
      if (!check.ok) { res.status(400).json({ error: `Invalid webhook URL: ${check.error}` }); return; }
    }
  }
  const [row] = await db.insert(notificationGroupsTable).values({
    name: parsed.data.name,
    projectId: parsed.data.projectId ?? null,
    enabled: parsed.data.enabled ?? true,
    channels: parsed.data.channels,
    createdBy: req.principal?.user?.id ?? null,
  }).returning();
  await logActivity("notification_group.create", "alarms", row.id, row.name, "Created notification group", req);
  res.status(201).json(row);
});

router.put("/notification-groups/:id", async (req, res): Promise<void> => {
  if (!UUID_RE.test(req.params.id)) { badId(res); return; }
  const parsed = NotificationGroupBody.partial().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid notification group", details: parsed.error.flatten() }); return; }
  for (const url of [parsed.data.channels?.webhookUrl, parsed.data.channels?.teamsWebhookUrl]) {
    if (url) {
      const check = checkOutboundUrl(url);
      if (!check.ok) { res.status(400).json({ error: `Invalid webhook URL: ${check.error}` }); return; }
    }
  }
  const [row] = await db
    .update(notificationGroupsTable)
    .set({
      ...(parsed.data.name !== undefined && { name: parsed.data.name }),
      ...(parsed.data.projectId !== undefined && { projectId: parsed.data.projectId }),
      ...(parsed.data.enabled !== undefined && { enabled: parsed.data.enabled }),
      ...(parsed.data.channels !== undefined && { channels: parsed.data.channels }),
    })
    .where(eq(notificationGroupsTable.id, req.params.id))
    .returning();
  if (!row) { res.status(404).json({ error: "Notification group not found" }); return; }
  await logActivity("notification_group.update", "alarms", row.id, row.name, "Updated notification group", req);
  res.json(row);
});

router.delete("/notification-groups/:id", async (req, res): Promise<void> => {
  if (!UUID_RE.test(req.params.id)) { badId(res); return; }
  const [row] = await db.delete(notificationGroupsTable).where(eq(notificationGroupsTable.id, req.params.id)).returning();
  if (!row) { res.status(404).json({ error: "Notification group not found" }); return; }
  await logActivity("notification_group.delete", "alarms", row.id, row.name, "Deleted notification group", req);
  res.json({ ok: true });
});

// ── 3. CMMS-Lite Work Orders ──────────────────────────────────────────────────
const WorkOrderBody = z.object({
  assetId: z.string().uuid(),
  projectId: z.string().uuid().nullable().optional(),
  alarmId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4000).nullable().optional(),
  priority: z.enum(["low", "medium", "high", "critical"]).optional(),
  status: z.enum(["open", "in_progress", "completed", "cancelled"]).optional(),
  assignedTo: z.string().max(120).nullable().optional(),
  downtimeReason: z.string().max(240).nullable().optional(),
  dueAt: z.string().datetime().nullable().optional(),
});

router.get("/work-orders", async (req, res): Promise<void> => {
  const { assetId, status } = req.query as Record<string, string>;
  const conds = [];
  if (assetId && UUID_RE.test(assetId)) conds.push(eq(workOrdersTable.assetId, assetId));
  if (status && ["open", "in_progress", "completed", "cancelled"].includes(status)) {
    conds.push(eq(workOrdersTable.status, status));
  }
  const allowed = await allowedRootIds(req);
  if (allowed !== null) {
    if (allowed.length === 0) { res.json([]); return; }
    conds.push(sql`${workOrdersTable.projectId} = ANY(${allowed}::uuid[])`);
  }
  const rows = await db
    .select()
    .from(workOrdersTable)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(workOrdersTable.createdAt))
    .limit(200);
  res.json(rows);
});

router.post("/work-orders", async (req, res): Promise<void> => {
  const parsed = WorkOrderBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid work order", details: parsed.error.flatten() }); return; }
  const [row] = await db.insert(workOrdersTable).values({
    assetId: parsed.data.assetId,
    projectId: parsed.data.projectId ?? null,
    alarmId: parsed.data.alarmId ?? null,
    title: parsed.data.title,
    description: parsed.data.description ?? null,
    priority: parsed.data.priority ?? "medium",
    status: parsed.data.status ?? "open",
    assignedTo: parsed.data.assignedTo ?? null,
    downtimeReason: parsed.data.downtimeReason ?? null,
    dueAt: parsed.data.dueAt ? new Date(parsed.data.dueAt) : null,
    createdBy: req.principal?.user?.id ?? null,
  }).returning();
  await logActivity("work_order.create", "operations", row.id, row.title, `Priority: ${row.priority}`, req);
  res.status(201).json(row);
});

router.put("/work-orders/:id", async (req, res): Promise<void> => {
  if (!UUID_RE.test(req.params.id)) { badId(res); return; }
  const parsed = WorkOrderBody.partial().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid work order update", details: parsed.error.flatten() }); return; }
  const [row] = await db
    .update(workOrdersTable)
    .set({
      ...(parsed.data.title !== undefined && { title: parsed.data.title }),
      ...(parsed.data.description !== undefined && { description: parsed.data.description }),
      ...(parsed.data.priority !== undefined && { priority: parsed.data.priority }),
      ...(parsed.data.status !== undefined && {
        status: parsed.data.status,
        completedAt: parsed.data.status === "completed" ? new Date() : null,
      }),
      ...(parsed.data.assignedTo !== undefined && { assignedTo: parsed.data.assignedTo }),
      ...(parsed.data.downtimeReason !== undefined && { downtimeReason: parsed.data.downtimeReason }),
      ...(parsed.data.dueAt !== undefined && { dueAt: parsed.data.dueAt ? new Date(parsed.data.dueAt) : null }),
    })
    .where(eq(workOrdersTable.id, req.params.id))
    .returning();
  if (!row) { res.status(404).json({ error: "Work order not found" }); return; }
  await logActivity("work_order.update", "operations", row.id, row.title, `Status: ${row.status}`, req);
  res.json(row);
});

router.delete("/work-orders/:id", async (req, res): Promise<void> => {
  if (!UUID_RE.test(req.params.id)) { badId(res); return; }
  const [row] = await db.delete(workOrdersTable).where(eq(workOrdersTable.id, req.params.id)).returning();
  if (!row) { res.status(404).json({ error: "Work order not found" }); return; }
  await logActivity("work_order.delete", "operations", row.id, row.title, "Deleted work order", req);
  res.json({ ok: true });
});

// ── 4. Scheduled AI Reports ───────────────────────────────────────────────────
const ScheduleBody = z.object({
  name: z.string().trim().min(1).max(120),
  projectId: z.string().uuid().nullable().optional(),
  assetId: z.string().uuid().nullable().optional(),
  cadence: z.enum(["daily", "weekly", "shift"]).default("daily"),
  timeOfDay: z.string().regex(/^\d{2}:\d{2}$/).default("08:00"),
  recipients: z.array(z.string().email().max(200)).max(50).default([]),
  enabled: z.boolean().optional(),
});

router.get("/report-schedules", async (_req, res): Promise<void> => {
  const rows = await db.select().from(reportSchedulesTable).orderBy(desc(reportSchedulesTable.createdAt));
  res.json(rows);
});

router.post("/report-schedules", async (req, res): Promise<void> => {
  const parsed = ScheduleBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid schedule", details: parsed.error.flatten() }); return; }
  const [row] = await db.insert(reportSchedulesTable).values({
    ...parsed.data,
    projectId: parsed.data.projectId ?? null,
    assetId: parsed.data.assetId ?? null,
    enabled: parsed.data.enabled ?? true,
    createdBy: req.principal?.user?.id ?? null,
  }).returning();
  await logActivity("report_schedule.create", "reports", row.id, row.name, `${row.cadence} @ ${row.timeOfDay}`, req);
  res.status(201).json(row);
});

router.delete("/report-schedules/:id", async (req, res): Promise<void> => {
  if (!UUID_RE.test(req.params.id)) { badId(res); return; }
  const [row] = await db.delete(reportSchedulesTable).where(eq(reportSchedulesTable.id, req.params.id)).returning();
  if (!row) { res.status(404).json({ error: "Schedule not found" }); return; }
  await logActivity("report_schedule.delete", "reports", row.id, row.name, "Deleted report schedule", req);
  res.json({ ok: true });
});

// ── 5. Server-Side Anomaly Baseline ───────────────────────────────────────────
router.get("/assets/:assetId/baseline", async (req, res): Promise<void> => {
  const { assetId } = req.params;
  if (!UUID_RE.test(assetId)) { badId(res, "Invalid assetId"); return; }
  const days = Math.min(90, Math.max(1, Number(req.query.days ?? 7) || 7));
  const since = new Date(Date.now() - days * 86_400_000);
  const result = await db.execute<{
    metric: string;
    n: number;
    mean_val: string | null;
    stddev_val: string | null;
    p50: string | null;
    p95: string | null;
    min_val: string | null;
    max_val: string | null;
  }>(sql`
    SELECT
      metric,
      COUNT(*)::int AS n,
      AVG((value::text)::numeric) AS mean_val,
      STDDEV_SAMP((value::text)::numeric) AS stddev_val,
      PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY (value::text)::numeric) AS p50,
      PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY (value::text)::numeric) AS p95,
      MIN((value::text)::numeric) AS min_val,
      MAX((value::text)::numeric) AS max_val
    FROM telemetry
    WHERE asset_id = ${assetId}::uuid
      AND "timestamp" >= ${since}
      AND value::text ~ '^-?[0-9]+(\\.[0-9]+)?$'
    GROUP BY metric
    ORDER BY metric ASC
  `);
  res.json({
    assetId,
    windowDays: days,
    since: since.toISOString(),
    metrics: result.rows.map((r) => {
      const m = r.mean_val != null ? Number(r.mean_val) : null;
      const sd = r.stddev_val != null ? Number(r.stddev_val) : null;
      return {
        metric: r.metric,
        samples: r.n,
        mean: m,
        stddev: sd,
        p50: r.p50 != null ? Number(r.p50) : null,
        p95: r.p95 != null ? Number(r.p95) : null,
        min: r.min_val != null ? Number(r.min_val) : null,
        max: r.max_val != null ? Number(r.max_val) : null,
        recommendedWarnHigh: m != null && sd != null ? Number((m + 2 * sd).toFixed(3)) : null,
        recommendedCritHigh: m != null && sd != null ? Number((m + 3 * sd).toFixed(3)) : null,
      };
    }),
  });
});

export default router;
