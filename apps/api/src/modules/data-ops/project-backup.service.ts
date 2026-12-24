/**
 * Customer-scoped Project Backup generator.
 *
 * Exports strictly ONE root project's subtree (assets, attributes, alarm rules,
 * alarms, alarm history, 15m/1h rollups, and raw telemetry) into a single `.zip`
 * containing gzip-compressed JSONL streams and a SHA-256 `manifest.json`.
 *
 * Never includes users, API keys, credentials, or any other project's data.
 */
import { createGzip } from "node:zlib";
import type { Writable } from "node:stream";
import { once } from "node:events";
import { pool } from "@workspace/db";
import { ZipWriter, type AddedEntryMeta } from "./zip-writer";

const PAGE_SIZE = 5_000;
/** Safety ceiling so a single synchronous HTTP download cannot exhaust disk/memory. */
const MAX_RAW_ROWS = Number(process.env.PROJECT_BACKUP_MAX_RAW_ROWS ?? 1_000_000);

export interface ProjectSummary {
  id: string;
  name: string;
  assetCount: number;
  createdAt: string;
}

export interface ProjectBackupOptions {
  projectId: string;
  from?: Date;
  to?: Date;
}

export interface ProjectBackupResult {
  projectName: string;
  filename: string;
  counts: Record<string, number>;
  truncatedRaw: boolean;
}

export async function listBackupProjects(): Promise<ProjectSummary[]> {
  const r = await pool.query<{ id: string; name: string; asset_count: string; created_at: Date }>(`
    WITH RECURSIVE tree AS (
      SELECT id, id AS root_id, ARRAY[id] AS path
      FROM assets
      WHERE parent_id IS NULL
      UNION ALL
      SELECT a.id, t.root_id, t.path || a.id
      FROM assets a
      JOIN tree t ON a.parent_id = t.id
      WHERE NOT a.id = ANY(t.path)
    )
    SELECT p.id, p.name, p.created_at, COUNT(t.id)::bigint AS asset_count
    FROM assets p
    LEFT JOIN tree t ON t.root_id = p.id
    WHERE p.parent_id IS NULL
    GROUP BY p.id, p.name, p.created_at
    ORDER BY p.name ASC
  `);
  return r.rows.map((row) => ({
    id: row.id,
    name: row.name,
    assetCount: Number(row.asset_count),
    createdAt: row.created_at.toISOString(),
  }));
}

async function resolveProjectTree(projectId: string): Promise<{ name: string; assetIds: string[] } | null> {
  const rootRes = await pool.query<{ id: string; name: string }>(
    `SELECT id, name FROM assets WHERE id = $1 AND parent_id IS NULL`,
    [projectId],
  );
  if (rootRes.rows.length === 0) return null;

  const treeRes = await pool.query<{ id: string }>(`
    WITH RECURSIVE tree AS (
      SELECT id, ARRAY[id] AS path FROM assets WHERE id = $1
      UNION ALL
      SELECT a.id, t.path || a.id
      FROM assets a
      JOIN tree t ON a.parent_id = t.id
      WHERE NOT a.id = ANY(t.path)
    )
    SELECT id FROM tree
  `, [projectId]);

  return {
    name: rootRes.rows[0].name,
    assetIds: treeRes.rows.map((r) => r.id),
  };
}

function slugifyName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "project";
}

async function gzipLines(writeBody: (writeLine: (obj: unknown) => Promise<void>) => Promise<number>): Promise<{ buf: Buffer; rows: number }> {
  const gzip = createGzip({ level: 6 });
  const chunks: Buffer[] = [];
  gzip.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = once(gzip, "end");

  const rows = await writeBody(async (obj) => {
    const line = `${JSON.stringify(obj)}\n`;
    if (!gzip.write(line)) {
      await once(gzip, "drain");
    }
  });
  gzip.end();
  await done;
  return { buf: Buffer.concat(chunks), rows };
}

export async function streamProjectBackupZip(
  out: Writable,
  opts: ProjectBackupOptions,
): Promise<ProjectBackupResult> {
  const tree = await resolveProjectTree(opts.projectId);
  if (!tree) {
    throw Object.assign(new Error("Project not found"), { status: 404 });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19) + "Z";
  const filename = `project-backup-${slugifyName(tree.name)}-${stamp}.zip`;
  const zip = new ZipWriter(out);
  const files: AddedEntryMeta[] = [];
  const counts: Record<string, number> = {};
  const assetIds = tree.assetIds;

  const [assetsRes, attrsRes, rulesRes, alarmsRes, historyRes] = await Promise.all([
    pool.query(`SELECT * FROM assets WHERE id = ANY($1::uuid[]) ORDER BY created_at ASC`, [assetIds]),
    pool.query(`SELECT * FROM attributes WHERE asset_id = ANY($1::uuid[]) ORDER BY asset_id, name`, [assetIds]),
    pool.query(`SELECT * FROM alarm_rules WHERE asset_id = ANY($1::uuid[]) ORDER BY created_at ASC`, [assetIds]),
    pool.query(`SELECT * FROM alarms WHERE asset_id = ANY($1::uuid[]) ORDER BY triggered_at DESC`, [assetIds]),
    pool.query(`SELECT * FROM alarm_history WHERE asset_id = ANY($1::uuid[]) ORDER BY triggered_at DESC`, [assetIds]),
  ]);

  const jsonSections: Array<[string, string, unknown[]]> = [
    ["assets.json", "assets", assetsRes.rows],
    ["attributes.json", "attributes", attrsRes.rows],
    ["alarm_rules.json", "alarmRules", rulesRes.rows],
    ["alarms.json", "alarms", alarmsRes.rows],
    ["alarm_history.json", "alarmHistory", historyRes.rows],
  ];

  for (const [fileName, key, rows] of jsonSections) {
    counts[key] = rows.length;
    files.push(await zip.addBuffer(fileName, Buffer.from(JSON.stringify(rows, null, 2), "utf8")));
  }

  const timeRangeParams: unknown[] = [assetIds, opts.projectId];
  let timeWhere = "";
  if (opts.from) { timeRangeParams.push(opts.from); timeWhere += ` AND "timestamp" >= $${timeRangeParams.length}`; }
  if (opts.to) { timeRangeParams.push(opts.to); timeWhere += ` AND "timestamp" <= $${timeRangeParams.length}`; }

  const bucketParams: unknown[] = [assetIds, opts.projectId];
  let bucketWhere = "";
  if (opts.from) { bucketParams.push(opts.from); bucketWhere += ` AND bucket >= $${bucketParams.length}`; }
  if (opts.to) { bucketParams.push(opts.to); bucketWhere += ` AND bucket <= $${bucketParams.length}`; }

  // 1-hour & 15-minute rollups (strictly scoped to projectId or subtree assetIds).
  for (const [table, fileName, key] of [
    ["telemetry_rollups", "telemetry_rollups_1h.jsonl.gz", "telemetryRollups1h"],
    ["telemetry_rollups_15m", "telemetry_rollups_15m.jsonl.gz", "telemetryRollups15m"],
  ] as const) {
    const gz = await gzipLines(async (writeLine) => {
      let count = 0;
      let lastBucket: Date | null = null;
      let lastAsset: string | null = null;
      let lastMetric: string | null = null;
      for (;;) {
        const params = [...bucketParams];
        let cursor = "";
        if (lastBucket && lastAsset && lastMetric !== null) {
          params.push(lastBucket, lastAsset, lastMetric);
          cursor = ` AND (bucket, asset_id, metric) > ($${params.length - 2}, $${params.length - 1}, $${params.length})`;
        }
        const r = await pool.query(
          `SELECT asset_id, project_id, metric, bucket, "rows", n, sum, min, max
           FROM ${table}
           WHERE (asset_id = ANY($1::uuid[]) OR project_id = $2::uuid)${bucketWhere}${cursor}
           ORDER BY bucket ASC, asset_id ASC, metric ASC
           LIMIT ${PAGE_SIZE}`,
          params,
        );
        if (r.rows.length === 0) break;
        for (const row of r.rows) {
          await writeLine(row);
          count++;
        }
        const last = r.rows[r.rows.length - 1];
        lastBucket = new Date(last.bucket);
        lastAsset = String(last.asset_id);
        lastMetric = String(last.metric);
        if (r.rows.length < PAGE_SIZE) break;
      }
      return count;
    });
    counts[key] = gz.rows;
    files.push(await zip.addBuffer(fileName, gz.buf, { store: true }));
  }

  // Raw telemetry (keyset paginated on (timestamp, id); capped by MAX_RAW_ROWS).
  let truncatedRaw = false;
  const rawGz = await gzipLines(async (writeLine) => {
    let count = 0;
    let lastTs: Date | null = null;
    let lastId: string | null = null;
    while (count < MAX_RAW_ROWS) {
      const remaining = Math.min(PAGE_SIZE, MAX_RAW_ROWS - count);
      const params = [...timeRangeParams];
      let cursor = "";
      if (lastTs && lastId) {
        params.push(lastTs, lastId);
        cursor = ` AND ("timestamp", id) > ($${params.length - 1}, $${params.length})`;
      }
      const r = await pool.query(
        `SELECT id, asset_id, project_id, device_id, metric, value, quality, "timestamp"
         FROM telemetry
         WHERE (asset_id = ANY($1::uuid[]) OR project_id = $2::uuid)${timeWhere}${cursor}
         ORDER BY "timestamp" ASC, id ASC
         LIMIT ${remaining}`,
        params,
      );
      if (r.rows.length === 0) break;
      for (const row of r.rows) {
        await writeLine(row);
        count++;
      }
      if (r.rows.length < remaining) break;
      const last = r.rows[r.rows.length - 1];
      lastTs = new Date(last.timestamp);
      lastId = String(last.id);
      if (count >= MAX_RAW_ROWS) truncatedRaw = true;
    }
    return count;
  });
  counts.telemetryRaw = rawGz.rows;
  files.push(await zip.addBuffer("telemetry_raw.jsonl.gz", rawGz.buf, { store: true }));

  const manifest = {
    format: "datahub-project-backup-v1",
    projectId: opts.projectId,
    projectName: tree.name,
    exportedAt: new Date().toISOString(),
    range: {
      from: opts.from?.toISOString() ?? null,
      to: opts.to?.toISOString() ?? null,
    },
    counts,
    truncatedRaw,
    ...(truncatedRaw
      ? { note: `Raw telemetry reached ${MAX_RAW_ROWS.toLocaleString()} rows limit. Narrow from/to dates or use scripts/ops/export-project.sh for full history.` }
      : {}),
    files,
  };
  await zip.addBuffer("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));
  await zip.finalize();

  return { projectName: tree.name, filename, counts, truncatedRaw };
}
