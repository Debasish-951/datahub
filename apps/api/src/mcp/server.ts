/**
 * Standalone Read-Only MCP Server (stdio JSON-RPC 2.0) for Nexus-IoT / DataHub.
 *
 * Exposes safe, read-only tools for external AI assistants (Claude Desktop,
 * Cursor, Antigravity) by wrapping existing PostgreSQL tables with strict read
 * bounds and fail-closed project scoping via `MCP_ALLOWED_PROJECTS` (comma-separated UUIDs).
 *
 * Run:
 *   DATABASE_URL=postgres://... npx tsx apps/api/src/mcp/server.ts
 */
import readline from "node:readline";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db, assetsTable, alarmsTable, telemetryTable } from "@workspace/db";
import { assetSubtree } from "../modules/assets/asset-subtree";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const rawAllowedEnv = (process.env.MCP_ALLOWED_PROJECTS ?? "").trim();
let allowedProjects: string[] = [];
if (rawAllowedEnv) {
  const parts = rawAllowedEnv.split(",").map((s) => s.trim()).filter(Boolean);
  const invalid = parts.filter((s) => !UUID_RE.test(s));
  if (invalid.length > 0 || parts.length === 0) {
    process.stderr.write("[mcp] Invalid MCP_ALLOWED_PROJECTS configuration; expected comma-separated UUIDs.\n");
    process.exit(1);
  }
  allowedProjects = parts;
}

async function getAllowedAssetIds(): Promise<Set<string> | null> {
  if (allowedProjects.length === 0) return null;
  const allAssets = await db
    .select({ id: assetsTable.id, parentId: assetsTable.parentId })
    .from(assetsTable);
  return assetSubtree(allowedProjects, allAssets);
}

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
  const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const allowedIds = await getAllowedAssetIds();

  if (name === "list_assets") {
    const lim = Math.min(200, Math.max(1, Number(safeArgs.limit ?? 50) || 50));
    if (allowedIds !== null && allowedIds.size === 0) return [];
    const cond = allowedIds !== null ? inArray(assetsTable.id, [...allowedIds]) : undefined;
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
    const lim = Math.min(100, Math.max(1, Number(safeArgs.limit ?? 50) || 50));
    const conds = [inArray(alarmsTable.status, ["active", "acknowledged"])];
    if (safeArgs.assetId !== undefined && safeArgs.assetId !== null && safeArgs.assetId !== "") {
      if (typeof safeArgs.assetId !== "string" || !UUID_RE.test(safeArgs.assetId)) {
        throw new Error("Invalid assetId UUID");
      }
      if (allowedIds !== null && !allowedIds.has(safeArgs.assetId)) {
        throw new Error("Asset is outside allowed project scope");
      }
      conds.push(eq(alarmsTable.assetId, safeArgs.assetId));
    } else if (allowedIds !== null) {
      if (allowedIds.size === 0) return [];
      conds.push(inArray(alarmsTable.assetId, [...allowedIds]));
    }
    return db
      .select()
      .from(alarmsTable)
      .where(and(...conds))
      .orderBy(desc(alarmsTable.triggeredAt))
      .limit(lim);
  }
  if (name === "get_recent_telemetry") {
    if (typeof safeArgs.assetId !== "string" || !UUID_RE.test(safeArgs.assetId)) {
      throw new Error("Valid assetId UUID required");
    }
    if (allowedIds !== null && !allowedIds.has(safeArgs.assetId)) {
      throw new Error("Asset is outside allowed project scope");
    }
    const hours = Math.min(168, Math.max(1, Number(safeArgs.hours ?? 24) || 24));
    const lim = Math.min(500, Math.max(1, Number(safeArgs.limit ?? 100) || 100));
    const since = new Date(Date.now() - hours * 3_600_000);
    const conds = [eq(telemetryTable.assetId, safeArgs.assetId), gte(telemetryTable.timestamp, since)];
    if (typeof safeArgs.metric === "string" && safeArgs.metric.trim()) conds.push(eq(telemetryTable.metric, safeArgs.metric.trim()));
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
    if (typeof safeArgs.assetId !== "string" || !UUID_RE.test(safeArgs.assetId)) {
      throw new Error("Valid assetId UUID required");
    }
    if (allowedIds !== null && !allowedIds.has(safeArgs.assetId)) {
      throw new Error("Asset is outside allowed project scope");
    }
    const days = Math.min(90, Math.max(1, Number(safeArgs.days ?? 7) || 7));
    const since = new Date(Date.now() - days * 86_400_000);
    const res = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = 8000`);
      return tx.execute(sql`
        SELECT metric, COUNT(*)::int AS n,
               AVG((value::text)::numeric) AS mean,
               STDDEV_SAMP((value::text)::numeric) AS stddev,
               PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY (value::text)::numeric) AS p50,
               PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY (value::text)::numeric) AS p95
        FROM telemetry
        WHERE asset_id = ${safeArgs.assetId}::uuid
          AND "timestamp" >= ${since}
          AND value::text ~ '^-?[0-9]+(\\.[0-9]+)?$'
        GROUP BY metric
        ORDER BY metric ASC
      `);
    });
    return res.rows;
  }
  throw new Error("Unknown tool");
}

const send = (msg: unknown) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const PUBLIC_ERRORS = new Set([
  "Invalid assetId UUID",
  "Valid assetId UUID required",
  "Asset is outside allowed project scope",
  "Unknown tool",
]);

let queue: Promise<void> = Promise.resolve();

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  queue = queue.then(async () => {
    let req: any;
    try {
      req = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    if (!req || typeof req !== "object" || Array.isArray(req)) {
      send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
      return;
    }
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
        const out = await callTool(String(params?.name ?? ""), params?.arguments ?? {});
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] } });
      } else if (id !== undefined) {
        send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
      }
    } catch (err: any) {
      const rawMsg = err?.message ?? String(err);
      process.stderr.write(`[mcp] tool error: ${rawMsg}\n`);
      if (id !== undefined) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: PUBLIC_ERRORS.has(rawMsg) ? rawMsg : "Internal server error" },
        });
      }
    }
  }).catch(() => {});
});
