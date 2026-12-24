/**
 * Customer-scoped Project Backup generator.
 *
 * - Runs on a single `REPEATABLE READ READ ONLY` PostgreSQL snapshot for
 *   cross-table consistency (QA-MED-24).
 * - Streams compressed `.jsonl.gz` entries directly into the ZIP (no 1M-row RAM
 *   buffering or synchronous `deflateRawSync`, QA-HIGH-18).
 * - Uses exact `timestamptz::text` cursors to preserve microsecond precision
 *   (fixes duplicate rows / stalled pages at page boundaries, QA-HIGH-07).
 * - Scopes strictly to the project's live asset subtree (no `OR project_id = $2`
 *   leakage after reparenting, QA-HIGH-05).
 */
import { createGzip } from "node:zlib";
import { Readable, type Writable } from "node:stream";
import { pool } from "@workspace/db";
import { ZipWriter, type AddedEntryMeta } from "./zip-writer";

const PAGE_SIZE = 5_000;
const rawMaxEnv = Number(process.env.PROJECT_BACKUP_MAX_RAW_ROWS);
const MAX_RAW_ROWS = Number.isFinite(rawMaxEnv) && rawMaxEnv >= 1 ? Math.floor(rawMaxEnv) : 1_000_000;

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
  signal?: AbortSignal;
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

function slugifyName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "project";
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw Object.assign(new Error("Project backup aborted by client"), { status: 499 });
  }
}

export async function streamProjectBackupZip(
  out: Writable,
  opts: ProjectBackupOptions,
): Promise<ProjectBackupResult> {
  const client = await pool.connect();
  let rollbackNeeded = false;
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    rollbackNeeded = true;
    await client.query("SET LOCAL statement_timeout = 300000");

    const rootRes = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM assets WHERE id = $1 AND parent_id IS NULL`,
      [opts.projectId],
    );
    if (rootRes.rows.length === 0) {
      throw Object.assign(new Error("Project not found"), { status: 404 });
    }
    const projectName = rootRes.rows[0].name;

    const treeRes = await client.query<{ id: string }>(`
      WITH RECURSIVE tree AS (
        SELECT id, ARRAY[id] AS path FROM assets WHERE id = $1
        UNION ALL
        SELECT a.id, t.path || a.id
        FROM assets a
        JOIN tree t ON a.parent_id = t.id
        WHERE NOT a.id = ANY(t.path)
      )
      SELECT id FROM tree
    `, [opts.projectId]);
    const assetIds = treeRes.rows.map((r) => r.id);

    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19) + "Z";
    const filename = `project-backup-${slugifyName(projectName)}-${stamp}.zip`;
    const zip = new ZipWriter(out);
    const files: AddedEntryMeta[] = [];
    const counts: Record<string, number> = {};

    // Metadata sections streamed directly via async generator into ZipWriter (no full JSON.stringify array).
    const jsonTables: Array<[string, string, string]> = [
      ["assets.json", "assets", `SELECT * FROM assets WHERE id = ANY($1::uuid[]) ORDER BY created_at ASC`],
      ["attributes.json", "attributes", `SELECT * FROM attributes WHERE asset_id = ANY($1::uuid[]) ORDER BY asset_id, name`],
      ["alarm_rules.json", "alarmRules", `SELECT * FROM alarm_rules WHERE asset_id = ANY($1::uuid[]) ORDER BY created_at ASC`],
      ["alarms.json", "alarms", `SELECT * FROM alarms WHERE asset_id = ANY($1::uuid[]) ORDER BY triggered_at DESC`],
      ["alarm_history.json", "alarmHistory", `SELECT * FROM alarm_history WHERE asset_id = ANY($1::uuid[]) ORDER BY triggered_at DESC`],
    ];

    for (const [fileName, key, query] of jsonTables) {
      assertNotAborted(opts.signal);
      let rowCount = 0;
      const stream = Readable.from((async function* () {
        const res = await client.query(query, [assetIds]);
        yield "[\n";
        for (let i = 0; i < res.rows.length; i++) {
          assertNotAborted(opts.signal);
          yield `${i > 0 ? ",\n" : ""}${JSON.stringify(res.rows[i])}`;
          rowCount++;
        }
        yield "\n]\n";
      })());
      files.push(await zip.addStream(fileName, stream, { store: false }));
      counts[key] = rowCount;
    }

    const bucketParams: unknown[] = [assetIds];
    let bucketWhere = "";
    if (opts.from) { bucketParams.push(opts.from.toISOString()); bucketWhere += ` AND bucket >= $${bucketParams.length}::timestamptz`; }
    if (opts.to) { bucketParams.push(opts.to.toISOString()); bucketWhere += ` AND bucket <= $${bucketParams.length}::timestamptz`; }

    // 1h and 15m rollups (exact text cursor preserves microsecond precision).
    for (const [table, fileName, key] of [
      ["telemetry_rollups", "telemetry_rollups_1h.jsonl.gz", "telemetryRollups1h"],
      ["telemetry_rollups_15m", "telemetry_rollups_15m.jsonl.gz", "telemetryRollups15m"],
    ] as const) {
      assertNotAborted(opts.signal);
      let rowCount = 0;
      const gzip = createGzip({ level: 6 });
      const producer = (async () => {
        try {
          let lastBucket: string | null = null;
          let lastAsset: string | null = null;
          let lastMetric: string | null = null;
          for (;;) {
            assertNotAborted(opts.signal);
            const params = [...bucketParams];
            let cursor = "";
            if (lastBucket !== null && lastAsset !== null && lastMetric !== null) {
              params.push(lastBucket, lastAsset, lastMetric);
              cursor = ` AND (bucket, asset_id, metric) > ($${params.length - 2}::timestamptz, $${params.length - 1}::uuid, $${params.length})`;
            }
            const r = await client.query(
              `SELECT asset_id, project_id, metric, bucket, bucket::text AS bucket_cursor, "rows", n, sum, min, max
               FROM ${table}
               WHERE asset_id = ANY($1::uuid[])${bucketWhere}${cursor}
               ORDER BY bucket ASC, asset_id ASC, metric ASC
               LIMIT ${PAGE_SIZE}`,
              params,
            );
            if (r.rows.length === 0) break;
            for (const row of r.rows) {
              const { bucket_cursor: _c, ...clean } = row;
              if (!gzip.write(`${JSON.stringify(clean)}\n`)) await new Promise<void>((res) => gzip.once("drain", res));
              rowCount++;
            }
            if (r.rows.length < PAGE_SIZE) break;
            const last = r.rows[r.rows.length - 1];
            lastBucket = String(last.bucket_cursor);
            lastAsset = String(last.asset_id);
            lastMetric = String(last.metric);
          }
          gzip.end();
        } catch (err) {
          gzip.destroy(err instanceof Error ? err : new Error(String(err)));
        }
      })();
      files.push(await zip.addStream(fileName, gzip, { store: true }));
      await producer;
      counts[key] = rowCount;
    }

    // Raw telemetry (exact timestamptz::text cursor + lookahead 1 row to avoid off-by-one truncatedRaw).
    const timeParams: unknown[] = [assetIds];
    let timeWhere = "";
    if (opts.from) { timeParams.push(opts.from.toISOString()); timeWhere += ` AND "timestamp" >= $${timeParams.length}::timestamptz`; }
    if (opts.to) { timeParams.push(opts.to.toISOString()); timeWhere += ` AND "timestamp" <= $${timeParams.length}::timestamptz`; }

    let rawCount = 0;
    let truncatedRaw = false;
    const rawGzip = createGzip({ level: 6 });
    const rawProducer = (async () => {
      try {
        let lastTs: string | null = null;
        let lastId: string | null = null;
        while (rawCount < MAX_RAW_ROWS) {
          assertNotAborted(opts.signal);
          const remaining = Math.min(PAGE_SIZE, MAX_RAW_ROWS - rawCount);
          const fetchLimit = remaining + 1; // +1 detects exact truncation without false positives
          const params = [...timeParams];
          let cursor = "";
          if (lastTs !== null && lastId !== null) {
            params.push(lastTs, lastId);
            cursor = ` AND ("timestamp", id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
          }
          const r = await client.query(
            `SELECT id, asset_id, project_id, device_id, metric, value, quality, "timestamp", "timestamp"::text AS ts_cursor
             FROM telemetry
             WHERE asset_id = ANY($1::uuid[])${timeWhere}${cursor}
             ORDER BY "timestamp" ASC, id ASC
             LIMIT ${fetchLimit}`,
            params,
          );
          if (r.rows.length === 0) break;
          const hasMore = r.rows.length > remaining;
          const page = hasMore ? r.rows.slice(0, remaining) : r.rows;
          for (const row of page) {
            const { ts_cursor: _c, ...clean } = row;
            if (!rawGzip.write(`${JSON.stringify(clean)}\n`)) await new Promise<void>((res) => rawGzip.once("drain", res));
            rawCount++;
          }
          if (!hasMore) break;
          if (rawCount >= MAX_RAW_ROWS) { truncatedRaw = true; break; }
          const last = page[page.length - 1];
          lastTs = String(last.ts_cursor);
          lastId = String(last.id);
        }
        rawGzip.end();
      } catch (err) {
        rawGzip.destroy(err instanceof Error ? err : new Error(String(err)));
      }
    })();
    files.push(await zip.addStream("telemetry_raw.jsonl.gz", rawGzip, { store: true }));
    await rawProducer;
    counts.telemetryRaw = rawCount;

    const manifest = {
      format: "datahub-project-backup-v1",
      projectId: opts.projectId,
      projectName,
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

    await client.query("COMMIT");
    rollbackNeeded = false;
    return { projectName, filename, counts, truncatedRaw };
  } finally {
    if (rollbackNeeded) {
      await client.query("ROLLBACK").catch(() => {});
    }
    client.release();
  }
}
