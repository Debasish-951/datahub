/**
 * Standalone Read-Only MCP Server (stdio JSON-RPC 2.0) for Nexus-IoT / DataHub.
 *
 * Exposes safe, read-only tools for external AI assistants (Claude Desktop,
 * Cursor, Antigravity) by wrapping existing PostgreSQL tables with strict read
 * bounds and optional project scoping via `MCP_ALLOWED_PROJECTS` (comma-separated UUIDs).
 *
 * Run:
 *   DATABASE_URL=postgres://... npx tsx apps/api/src/mcp/server.ts
 */
import readline from "node:readline";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db, assetsTable, alarmsTable, telemetryTable } from "@workspace/db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const allowedProjects = (process.env.MCP_ALLOWED_PROJECTS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => UUID_RE.test(s));

const TOOLS = [
  {
    name: "list_assets",
    description: "List assets (id, name, identifier, parentId, maintenanceMode).",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
  {
    name: "get_open_alarms",
    description: "List active or acknowledged alarms across allowed assets.",
    inputSchema: { type: "object", properties: { assetId: { type: "string" }, limit: { type: "number" } } },
  },
  {
    name: "get_recent_telemetry",
    description: "Fetch compact recent telemetry points for an asset and optional metric.",
    inputSchema: {
      type: "object",
      required: ["assetId"],
      properties: {
        assetId: { type: "string" },
        metric: { type: "string" },
        hours: { type: "number" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "get_asset_baseline",
    description: "Compute server-side mean, stddev, P50, P95 baseline stats for an asset.",
    inputSchema: {
      type: "object",
      required: ["assetId"],
      properties: { assetId: { type: "string" }, days: { type: "number" } },
    },
  },
];

async function callTool(name: string, args: Record<string, any>): Promise<unknown> {
  if (name === "list_assets") {
    const lim = Math.min(200, Math.max(1, Number(args.limit ?? 50) || 50));
    const cond = allowedProjects.length
      ? sql`${assetsTable.id} = ANY(${allowedProjects}::uuid[]) OR ${assetsTable.parentId} = ANY(${allowedProjects}::uuid[])`
      : undefined;
    return db
      .select({
        id: assetsTable.id,
        name: assetsTable.name,
        identifier: assetsTable.identifier,
        parentId: assetsTable.parentId,
        maintenanceMode: assetsTable.maintenanceMode,
      })
      .from(assetsTable)
      .where(cond)
      .limit(lim);
  }
  if (name === "get_open_alarms") {
    const lim = Math.min(100, Math.max(1, Number(args.limit ?? 50) || 50));
    const conds = [sql`${alarmsTable.status} IN ('active', 'acknowledged')`];
    if (args.assetId && UUID_RE.test(args.assetId)) conds.push(eq(alarmsTable.assetId, args.assetId));
    return db
      .select()
      .from(alarmsTable)
      .where(and(...conds))
      .orderBy(desc(alarmsTable.triggeredAt))
      .limit(lim);
  }
  if (name === "get_recent_telemetry") {
    if (!args.assetId || !UUID_RE.test(args.assetId)) throw new Error("Valid assetId UUID required");
    const hours = Math.min(168, Math.max(1, Number(args.hours ?? 24) || 24));
    const lim = Math.min(500, Math.max(1, Number(args.limit ?? 100) || 100));
    const since = new Date(Date.now() - hours * 3_600_000);
    const conds = [eq(telemetryTable.assetId, args.assetId), gte(telemetryTable.timestamp, since)];
    if (typeof args.metric === "string" && args.metric.trim()) conds.push(eq(telemetryTable.metric, args.metric.trim()));
    return db
      .select({
        metric: telemetryTable.metric,
        value: telemetryTable.value,
        timestamp: telemetryTable.timestamp,
      })
      .from(telemetryTable)
      .where(and(...conds))
      .orderBy(desc(telemetryTable.timestamp))
      .limit(lim);
  }
  if (name === "get_asset_baseline") {
    if (!args.assetId || !UUID_RE.test(args.assetId)) throw new Error("Valid assetId UUID required");
    const days = Math.min(90, Math.max(1, Number(args.days ?? 7) || 7));
    const since = new Date(Date.now() - days * 86_400_000);
    const res = await db.execute(sql`
      SELECT metric, COUNT(*)::int AS n,
             AVG((value::text)::numeric) AS mean,
             STDDEV_SAMP((value::text)::numeric) AS stddev,
             PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY (value::text)::numeric) AS p50,
             PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY (value::text)::numeric) AS p95
      FROM telemetry
      WHERE asset_id = ${args.assetId}::uuid
        AND "timestamp" >= ${since}
        AND value::text ~ '^-?[0-9]+(\\.[0-9]+)?$'
      GROUP BY metric
      ORDER BY metric ASC
    `);
    return res.rows;
  }
  throw new Error(`Unknown tool: ${name}`);
}

const send = (msg: unknown) => process.stdout.write(`${JSON.stringify(msg)}\n`);

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req: any;
  try { req = JSON.parse(line); } catch { return; }
  const { id, method, params } = req;
  try {
    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "nexus-iot-readonly-mcp", version: "1.0.0" },
        },
      });
    } else if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    } else if (method === "tools/call") {
      const out = await callTool(params?.name, params?.arguments ?? {});
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] } });
    } else if (id !== undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (err: any) {
    if (id !== undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32000, message: err?.message ?? String(err) } });
    }
  }
});
