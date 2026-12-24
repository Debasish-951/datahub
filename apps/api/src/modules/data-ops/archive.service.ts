/**
 * Archive before delete: raw telemetry is written to one compressed file per
 * UTC day (JSON lines, gzip) before pruning may delete that day.
 *
 * Uses `stream.promises.pipeline()` + keyset pagination + unique temp file +
 * `fsync` before atomic `rename()` (QA-HIGH-08), UTC grace buffer for late
 * readings (QA-MED-19), and cleans up leaked legal holds if restore fails
 * before inserting any rows (QA-HIGH-09).
 */
import path from "node:path";
import { createGzip, createGunzip } from "node:zlib";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, rename, stat, unlink } from "node:fs/promises";
import { createInterface } from "node:readline";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pool, db, dataArchivesTable, dataHoldsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "../../core/logger";

const DAY = 86_400_000;
const PAGE_SIZE = 5_000;
/** Wait past UTC midnight so late-arriving gateway readings are captured before sealing the day. */
const ARCHIVE_GRACE_MS = 6 * 3_600_000;
const STATE_KEY = "telemetry_archive";

export function archiveRoot(): string {
  return path.resolve(process.env.ARCHIVE_DIR ?? path.resolve(process.cwd(), "var", "archives"));
}

export function dayString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dayStart(s: string): Date {
  return new Date(`${s}T00:00:00.000Z`);
}

export async function archivedUntil(): Promise<Date | null> {
  const r = await pool.query<{ value: { archivedUntil?: string } }>(`SELECT value FROM job_state WHERE key = $1`, [STATE_KEY]);
  const v = r.rows[0]?.value?.archivedUntil;
  return v ? new Date(v) : null;
}

async function setArchivedUntil(d: Date): Promise<void> {
  await pool.query(
    `INSERT INTO job_state (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [STATE_KEY, JSON.stringify({ archivedUntil: d.toISOString() })],
  );
}

let lastError: string | null = null;
export function archiveError(): string | null { return lastError; }

/** Write one UTC day to a gzipped JSONL file safely with pipeline() + fsync + atomic rename. */
export async function archiveDay(day: string): Promise<typeof dataArchivesTable.$inferSelect> {
  const start = dayStart(day);
  const end = new Date(start.getTime() + DAY);
  const rel = path.join("telemetry", day.slice(0, 4), day.slice(5, 7), `${day}.jsonl.gz`);
  const file = path.join(archiveRoot(), rel);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.partial`;
  const gzip = createGzip({ level: 6 });
  const hash = createHash("sha256");
  const hasher = new PassThrough();
  hasher.on("data", (chunk: Buffer) => hash.update(chunk));
  const out = createWriteStream(tmp, { mode: 0o640 });
  let rows = 0;

  const lineStream = Readable.from((async function* () {
    let lastTs: string | null = null;
    let lastId: string | null = null;
    for (;;) {
      const params: unknown[] = [start.toISOString(), end.toISOString()];
      let cursor = "";
      if (lastTs !== null && lastId !== null) {
        params.push(lastTs, lastId);
        cursor = ` AND ("timestamp", id) > ($3::timestamptz, $4::uuid)`;
      }
      const r = await pool.query(
        `SELECT id, asset_id, project_id, device_id, metric, value, quality, "timestamp", "timestamp"::text AS ts_cursor
         FROM telemetry
         WHERE "timestamp" >= $1::timestamptz AND "timestamp" < $2::timestamptz${cursor}
         ORDER BY "timestamp" ASC, id ASC
         LIMIT ${PAGE_SIZE}`,
        params,
      );
      if (r.rows.length === 0) break;
      for (const row of r.rows) {
        const { ts_cursor: _c, ...clean } = row;
        yield `${JSON.stringify(clean)}\n`;
        rows++;
      }
      if (r.rows.length < PAGE_SIZE) break;
      const last = r.rows[r.rows.length - 1];
      lastTs = String(last.ts_cursor);
      lastId = String(last.id);
    }
  })());

  try {
    await pipeline(lineStream, gzip, hasher, out);
    // Flush file contents to durable storage before promoting via atomic rename.
    const fh = await open(tmp, "r");
    try { await fh.sync(); } finally { await fh.close(); }
    await rename(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }

  const bytes = (await stat(file)).size;
  const values = { day, path: rel, rows, bytes, sha256: hash.digest("hex"), createdAt: new Date() };
  const [row] = await db.insert(dataArchivesTable).values(values)
    .onConflictDoUpdate({ target: dataArchivesTable.day, set: values }).returning();
  return row;
}

let running = false;

export async function archiveUntil(until: Date): Promise<Date | null> {
  if (running) return archivedUntil();
  running = true;
  try {
    let done = await archivedUntil();
    if (!done) {
      const first = await pool.query<{ ts: Date | null }>(`SELECT min("timestamp") AS ts FROM telemetry WHERE "timestamp" >= '2000-01-01T00:00:00Z'`);
      if (!first.rows[0]?.ts) return null;
      done = dayStart(dayString(new Date(first.rows[0].ts)));
    }
    const untilDayEnd = new Date(dayStart(dayString(until)).getTime() + (until.getTime() % DAY === 0 ? 0 : DAY));
    const safeToday = dayStart(dayString(new Date(Date.now() - ARCHIVE_GRACE_MS)));
    const limit = untilDayEnd < safeToday ? untilDayEnd : safeToday;
    while (done < limit) {
      const day = dayString(done);
      const r = await archiveDay(day);
      logger.info({ day, rows: r.rows, bytes: r.bytes }, "Telemetry day archived");
      done = new Date(done.getTime() + DAY);
      await setArchivedUntil(done);
    }
    lastError = null;
    return done;
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    logger.warn({ err }, "Archiving failed; pruning waits for it");
    return archivedUntil();
  } finally {
    running = false;
  }
}

export function archiveFilePath(rel: string): string {
  const root = archiveRoot();
  const full = path.resolve(root, rel);
  if (!full.startsWith(root + path.sep)) throw new Error("Archive path outside the archive folder");
  return full;
}

export async function restoreArchive(id: string, by: string): Promise<{ inserted: number; holdId: string }> {
  const [a] = await db.select().from(dataArchivesTable).where(eq(dataArchivesTable.id, id));
  if (!a) throw Object.assign(new Error("Archive not found"), { status: 404 });
  const file = archiveFilePath(a.path);
  try {
    await stat(file);
  } catch {
    throw Object.assign(new Error("The archive file is no longer in the archive folder."), { status: 410, code: "archive_file_missing" });
  }

  if (a.sha256) {
    const hash = createHash("sha256");
    const hasher = new PassThrough();
    hasher.on("data", (chunk: Buffer) => hash.update(chunk));
    await pipeline(createReadStream(file), hasher);
    if (hash.digest("hex") !== a.sha256) {
      throw Object.assign(new Error("Archive checksum mismatch — file may be corrupt or tampered with."), { status: 422, code: "archive_checksum_mismatch" });
    }
  }

  const start = dayStart(a.day);
  const [hold] = await db.insert(dataHoldsTable).values({
    name: `Restored archive ${a.day}`,
    reason: "Readings restored from the archive. Release this hold to let pruning delete them again.",
    fromTs: start, toTs: new Date(start.getTime() + DAY - 1), createdBy: by,
  }).returning();

  const gunzip = createGunzip();
  const src = createReadStream(file);
  const pass = new PassThrough();
  const pipeDone = pipeline(src, gunzip, pass);
  const rl = createInterface({ input: pass, crlfDelay: Infinity });
  let batch: Array<Record<string, unknown>> = [];
  let inserted = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    const values: unknown[] = [];
    const rows = batch.map((r, i) => {
      values.push(r.id, r.asset_id, r.project_id ?? null, r.device_id ?? null, r.metric, JSON.stringify(r.value ?? null), r.quality ?? null, r.timestamp);
      const b = i * 8;
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}::jsonb, $${b + 7}, $${b + 8})`;
    });
    const res = await pool.query(`INSERT INTO telemetry (id, asset_id, project_id, device_id, metric, value, quality, "timestamp")
      VALUES ${rows.join(", ")} ON CONFLICT DO NOTHING`, values);
    inserted += res.rowCount ?? 0;
    batch = [];
  };
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      batch.push(JSON.parse(line));
      if (batch.length >= 1000) await flush();
    }
    await pipeDone;
    await flush();
  } catch (err) {
    rl.close();
    src.destroy();
    gunzip.destroy();
    await pipeDone.catch(() => {});
    // Avoid leaving an orphaned legal hold if nothing was inserted (QA-HIGH-09).
    if (inserted === 0) {
      await db.delete(dataHoldsTable).where(eq(dataHoldsTable.id, hold.id)).catch(() => {});
    } else {
      await db.update(dataHoldsTable)
        .set({ reason: `PARTIAL RESTORE (${inserted} rows inserted before error — inspect before releasing).` })
        .where(eq(dataHoldsTable.id, hold.id)).catch(() => {});
    }
    throw err;
  }
  await db.update(dataArchivesTable).set({ restoredAt: new Date(), restoredBy: by, restoredRows: inserted }).where(eq(dataArchivesTable.id, id));
  return { inserted, holdId: hold.id };
}
