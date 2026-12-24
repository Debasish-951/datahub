/**
 * Check TimescaleDB readiness and optionally convert `public.telemetry` into a
 * compressed TimescaleDB hypertable.
 *
 *   pnpm --filter @workspace/db run enable-timescaledb            # check only (safe, read-only)
 *   pnpm --filter @workspace/db run enable-timescaledb -- --yes   # enable extension + hypertable + compression
 *
 * See docs/operations/timescaledb-setup.md for installation instructions
 * (Docker, Homebrew, Ubuntu/Debian) and rollback guidance.
 */
import * as dotenv from "dotenv";
import pg from "pg";

dotenv.config({ path: "../../.env" });

const APPLY = process.argv.slice(2).includes("--yes");
const CHUNK_INTERVAL = process.env.TIMESCALE_CHUNK_INTERVAL ?? "1 month";
const COMPRESS_AFTER = process.env.TIMESCALE_COMPRESS_AFTER ?? "7 days";
const STATE = "telemetry_partitioning";

function log(msg: string): void {
  process.stdout.write(`${new Date().toISOString().slice(11, 19)}  ${msg}\n`);
}

function assertSafeInterval(raw: string, label: string): string {
  if (!/^\d+\s+(minute|minutes|hour|hours|day|days|week|weeks|month|months|year|years)$/i.test(raw.trim())) {
    throw new Error(`Invalid ${label} interval: "${raw}"`);
  }
  return raw.trim();
}

async function setState(c: pg.Client, value: Record<string, unknown>): Promise<void> {
  await c.query(
    `INSERT INTO job_state (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [STATE, JSON.stringify(value)],
  );
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const chunkInterval = assertSafeInterval(CHUNK_INTERVAL, "TIMESCALE_CHUNK_INTERVAL");
  const compressAfter = assertSafeInterval(COMPRESS_AFTER, "TIMESCALE_COMPRESS_AFTER");

  const c = new pg.Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 0 });
  await c.connect();
  try {
    const ver = await c.query<{ v: string }>(`SHOW server_version`);
    log(`PostgreSQL version: ${ver.rows[0]?.v}`);

    const avail = await c.query<{ name: string; default_version: string; installed_version: string | null }>(
      `SELECT name, default_version, installed_version FROM pg_available_extensions WHERE name = 'timescaledb'`,
    );
    const ext = avail.rows[0];
    if (!ext) {
      log("TimescaleDB extension is NOT installed on this PostgreSQL server.");
      log("Install it first using docs/operations/timescaledb-setup.md (Docker: timescale/timescaledb:latest-pg16).");
      process.exitCode = APPLY ? 1 : 0;
      return;
    }
    log(`TimescaleDB available: v${ext.default_version} (installed: ${ext.installed_version ?? "no"})`);

    const rel = await c.query<{ relkind: string; pretty: string; est: string }>(
      `SELECT relkind, pg_size_pretty(pg_total_relation_size(oid)) AS pretty, GREATEST(reltuples, 0)::bigint AS est
       FROM pg_class WHERE oid = to_regclass('public.telemetry')`,
    );
    if (!rel.rows[0]) throw new Error("public.telemetry table does not exist");
    log(`public.telemetry: relkind=${rel.rows[0].relkind}, ~${Number(rel.rows[0].est).toLocaleString()} rows, ${rel.rows[0].pretty}`);

    const pk = await c.query<{ conname: string; cols: string[] }>(
      `SELECT con.conname, array_agg(a.attname ORDER BY k.ord) AS cols
       FROM pg_constraint con
       JOIN unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
       JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
       WHERE con.conrelid = to_regclass('public.telemetry') AND con.contype = 'p'
       GROUP BY con.conname`,
    );
    const pkName = pk.rows[0]?.conname ?? null;
    const pkCols = pk.rows[0]?.cols ?? [];
    log(`public.telemetry PRIMARY KEY: ${pkName ?? "(none)"} (${pkCols.join(", ")})`);

    let alreadyHypertable = false;
    if (ext.installed_version) {
      const ht = await c.query<{ hypertable_name: string }>(
        `SELECT hypertable_name FROM timescaledb_information.hypertables
         WHERE hypertable_schema = 'public' AND hypertable_name = 'telemetry'`,
      );
      alreadyHypertable = ht.rows.length > 0;
    }

    if (rel.rows[0].relkind === "p" && !alreadyHypertable) {
      log("NOTE: public.telemetry is currently a native PostgreSQL partitioned table.");
      log("TimescaleDB hypertables replace native partitioning; roll back with `partition-telemetry -- --rollback` first or migrate into a fresh hypertable.");
      process.exitCode = APPLY ? 1 : 0;
      return;
    }

    if (!APPLY) {
      log(alreadyHypertable
        ? "public.telemetry is ALREADY a TimescaleDB hypertable. Pass --yes to ensure compression policy is active."
        : "check only. Re-run with --yes (after taking a backup) to enable TimescaleDB hypertable + compression.");
      return;
    }

    await setState(c, { inProgress: true, startedAt: new Date().toISOString(), step: "timescaledb" });
    try {
      if (!ext.installed_version) {
        log("Enabling timescaledb extension...");
        await c.query(`CREATE EXTENSION IF NOT EXISTS timescaledb CASCADE`);
      }

      if (!alreadyHypertable) {
        if (!pkCols.includes("timestamp")) {
          log("Updating PRIMARY KEY to (id, timestamp) (required by TimescaleDB)...");
          await c.query("BEGIN");
          try {
            await c.query(`SET LOCAL lock_timeout = '30s'`);
            if (pkName) await c.query(`ALTER TABLE public.telemetry DROP CONSTRAINT "${pkName}"`);
            await c.query(`ALTER TABLE public.telemetry ADD CONSTRAINT telemetry_pkey PRIMARY KEY (id, "timestamp")`);
            await c.query("COMMIT");
          } catch (err) {
            await c.query("ROLLBACK");
            throw err;
          }
        }
        log(`Converting public.telemetry to hypertable (chunk interval: ${chunkInterval})...`);
        await c.query(
          `SELECT create_hypertable('public.telemetry', by_range('timestamp', INTERVAL '${chunkInterval}'), migrate_data => true, if_not_exists => true)`,
        );
      }

      log(`Ensuring columnar compression (segmentby: asset_id, metric; orderby: timestamp DESC)...`);
      await c.query(`
        ALTER TABLE public.telemetry SET (
          timescaledb.compress,
          timescaledb.compress_segmentby = 'asset_id, metric',
          timescaledb.compress_orderby = '"timestamp" DESC'
        )
      `);
      await c.query(`SELECT add_compression_policy('public.telemetry', INTERVAL '${compressAfter}', if_not_exists => true)`);
      await setState(c, { inProgress: false, completedAt: new Date().toISOString(), engine: "timescaledb" });
      log("Done! TimescaleDB hypertable and compression policy are active on public.telemetry.");
    } catch (err) {
      await setState(c, { inProgress: false, failedAt: new Date().toISOString(), error: err instanceof Error ? err.message : String(err) }).catch(() => {});
      throw err;
    }
  } finally {
    await c.end();
  }
}

main().catch((err) => {
  process.stderr.write(`enable-timescaledb failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
