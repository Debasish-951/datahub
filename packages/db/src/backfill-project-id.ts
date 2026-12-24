/**
 * Backfill `project_id` on historical rows in `telemetry`, `telemetry_rollups`,
 * and `telemetry_rollups_15m` in safe batches.
 *
 *   pnpm --filter @workspace/db run backfill-project-id            # dry-run counts only
 *   pnpm --filter @workspace/db run backfill-project-id -- --yes   # perform backfill
 *
 * New writes automatically populate `project_id` once the API is updated; this
 * script fills in rows written prior to migration 0003.
 */
import * as dotenv from "dotenv";
import pg from "pg";

dotenv.config({ path: "../../.env" });

const APPLY = process.argv.slice(2).includes("--yes");
const BATCH_SIZE = 50_000;

function log(msg: string): void {
  process.stdout.write(`${new Date().toISOString().slice(11, 19)}  ${msg}\n`);
}

async function resolveProjectMap(c: pg.Client): Promise<Map<string, string>> {
  const r = await c.query<{ id: string; project_id: string }>(`
    WITH RECURSIVE tree AS (
      SELECT id, id AS project_id, ARRAY[id] AS path
      FROM assets
      WHERE parent_id IS NULL
      UNION ALL
      SELECT a.id, t.project_id, t.path || a.id
      FROM assets a
      JOIN tree t ON a.parent_id = t.id
      WHERE NOT a.id = ANY(t.path)
    )
    SELECT id, project_id FROM tree
  `);
  const map = new Map<string, string>();
  for (const row of r.rows) map.set(row.id, row.project_id);
  return map;
}

async function backfillTableByAsset(
  c: pg.Client,
  table: string,
  map: Map<string, string>,
  hasIdPk: boolean,
): Promise<void> {
  const missing = await c.query<{ asset_id: string; n: string }>(
    `SELECT asset_id, COUNT(*)::bigint AS n FROM ${table} WHERE project_id IS NULL GROUP BY asset_id`,
  );
  if (missing.rows.length === 0) {
    log(`${table}: no rows missing project_id`);
    return;
  }
  const totalMissing = missing.rows.reduce((acc, r) => acc + Number(r.n), 0);
  log(`${table}: ${totalMissing.toLocaleString()} row(s) missing project_id across ${missing.rows.length} asset(s)`);
  if (!APPLY) return;

  let updated = 0;
  for (const row of missing.rows) {
    const projectId = map.get(row.asset_id);
    if (!projectId) {
      log(`  skipping orphan asset ${row.asset_id} (${row.n} rows)`);
      continue;
    }
    if (hasIdPk) {
      for (;;) {
        const res = await c.query(
          `WITH batch AS (
             SELECT id, "timestamp" FROM ${table}
             WHERE asset_id = $1 AND project_id IS NULL
             LIMIT $3
           )
           UPDATE ${table} t SET project_id = $2
           FROM batch b
           WHERE t.id = b.id AND t."timestamp" = b."timestamp"`,
          [row.asset_id, projectId, BATCH_SIZE],
        );
        const count = res.rowCount ?? 0;
        updated += count;
        if (count < BATCH_SIZE) break;
      }
    } else {
      const res = await c.query(
        `UPDATE ${table} SET project_id = $2 WHERE asset_id = $1 AND project_id IS NULL`,
        [row.asset_id, projectId],
      );
      updated += res.rowCount ?? 0;
    }
  }
  log(`${table}: updated ${updated.toLocaleString()} row(s)`);
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 0 });
  await c.connect();
  try {
    const map = await resolveProjectMap(c);
    log(`loaded ${map.size} asset -> project mappings`);
    await backfillTableByAsset(c, "public.telemetry", map, true);
    await backfillTableByAsset(c, "public.telemetry_rollups_15m", map, false);
    await backfillTableByAsset(c, "public.telemetry_rollups", map, false);
    if (!APPLY) log("dry-run only. Pass --yes to apply updates.");
  } finally {
    await c.end();
  }
}

main().catch((err) => {
  process.stderr.write(`backfill-project-id failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
