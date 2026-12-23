#!/usr/bin/env node
/**
 * Lightweight zero-dependency Edge Store-and-Forward Agent for Nexus-IoT / DataHub.
 *
 * Queues telemetry JSON payloads to a private NDJSON spool file when the network
 * or API is unreachable, then replays them sequentially in batches to the unified
 * `/api/ingest/e/:token/payload` endpoint with timeouts, atomic writes, corruption
 * handling, and capped exponential backoff.
 *
 * Usage:
 *   INGEST_URL="http://localhost:5173/api/ingest/e/<token>/payload" node tools/edge/store-and-forward.mjs
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const INGEST_URL = process.env.INGEST_URL;
const SPOOL_FILE = path.resolve(process.env.SPOOL_FILE || "./edge-spool.ndjson");
const BATCH_SIZE = Math.max(1, Math.min(200, Number(process.env.BATCH_SIZE || 50)));
const FLUSH_INTERVAL_MS = Math.min(300_000, Math.max(1000, Number(process.env.FLUSH_INTERVAL_MS || 5000)));
const FETCH_TIMEOUT_MS = Math.min(60_000, Math.max(2000, Number(process.env.FETCH_TIMEOUT_MS || 10_000)));
const MAX_SPOOL_BYTES = Math.max(64 * 1024, Number(process.env.MAX_SPOOL_BYTES || 25 * 1024 * 1024));

function redactUrl(raw) {
  if (!raw) return "";
  try {
    const u = new URL(raw);
    u.search = "";
    u.username = "";
    u.password = "";
    u.pathname = u.pathname.replace(/\/e\/[^/]+/g, "/e/***");
    return u.toString();
  } catch {
    return raw.replace(/\/e\/[^/]+/g, "/e/***").split("?")[0];
  }
}

function rejectSymlink(filePath) {
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      throw new Error("Spool file must not be a symbolic link.");
    }
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw err;
  }
}

function writeAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  rejectSymlink(filePath);
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  const fd = fs.openSync(tmpFile, "w", 0o600);
  try {
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpFile, filePath);
}

export function enqueue(payload) {
  if (payload === undefined) throw new TypeError("payload must not be undefined");
  const line = `${JSON.stringify(payload)}\n`;
  fs.mkdirSync(path.dirname(SPOOL_FILE), { recursive: true, mode: 0o700 });
  rejectSymlink(SPOOL_FILE);
  try {
    const st = fs.statSync(SPOOL_FILE);
    if (st.size + Buffer.byteLength(line, "utf8") > MAX_SPOOL_BYTES) {
      throw new Error(`Spool file reached MAX_SPOOL_BYTES (${MAX_SPOOL_BYTES}); refusing new record.`);
    }
  } catch (err) {
    if (!(err && err.code === "ENOENT")) throw err;
  }
  const fd = fs.openSync(SPOOL_FILE, "a", 0o600);
  try {
    fs.writeFileSync(fd, line, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

let flushing = false;
let backoffMs = 0;
let nextFlushAt = 0;
let activeFlush = null;

function readFirstLines(filePath, maxLines) {
  if (!fs.existsSync(filePath)) return { batch: [], bytesConsumed: 0 };
  rejectSymlink(filePath);
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(Math.min(512 * 1024, fs.fstatSync(fd).size));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const slice = buf.subarray(0, n);
    const batch = [];
    let offset = 0;
    while (batch.length < maxLines && offset < slice.length) {
      const nl = slice.indexOf(0x0a, offset);
      if (nl === -1) {
        if (n < fs.fstatSync(fd).size) break; // partial line at buffer boundary
        const tail = slice.subarray(offset).toString("utf8").trim();
        if (tail) batch.push(tail);
        offset = slice.length;
        break;
      }
      const line = slice.subarray(offset, nl).toString("utf8").trim();
      if (line) batch.push(line);
      offset = nl + 1;
    }
    return { batch, bytesConsumed: offset };
  } finally {
    fs.closeSync(fd);
  }
}

function dropLeadingBytes(filePath, bytesConsumed) {
  if (bytesConsumed <= 0 || !fs.existsSync(filePath)) return 0;
  rejectSymlink(filePath);
  const st = fs.statSync(filePath);
  if (bytesConsumed >= st.size) {
    fs.unlinkSync(filePath);
    return 0;
  }
  const fd = fs.openSync(filePath, "r");
  const remaining = Buffer.alloc(st.size - bytesConsumed);
  try {
    fs.readSync(fd, remaining, 0, remaining.length, bytesConsumed);
  } finally {
    fs.closeSync(fd);
  }
  writeAtomic(filePath, remaining.toString("utf8"));
  return remaining.length;
}

export async function flushOnce() {
  if (!INGEST_URL || flushing || Date.now() < nextFlushAt || !fs.existsSync(SPOOL_FILE)) return;
  flushing = true;
  let res = null;
  const run = (async () => {
    try {
      const { batch, bytesConsumed } = readFirstLines(SPOOL_FILE, BATCH_SIZE);
      if (!batch.length) return;
      const items = [];
      for (const l of batch) {
        try {
          items.push(JSON.parse(l));
        } catch {
          // Corrupt line discarded when bytesConsumed is dropped.
        }
      }
      if (!items.length) {
        dropLeadingBytes(SPOOL_FILE, bytesConsumed);
        console.warn(`[edge] dropped ${batch.length} corrupt record(s) from spool`);
        return;
      }
      res = await fetch(INGEST_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(items.length === 1 ? items[0] : items),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        if (res.status === 400 || res.status === 413 || res.status === 422) {
          dropLeadingBytes(SPOOL_FILE, bytesConsumed);
          console.warn(`[edge] dropped ${batch.length} permanently rejected record(s) (HTTP ${res.status})`);
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const leftBytes = dropLeadingBytes(SPOOL_FILE, bytesConsumed);
      backoffMs = 0;
      nextFlushAt = 0;
      console.log(`[edge] flushed ${items.length} record(s), ${leftBytes} byte(s) remaining`);
    } catch (err) {
      backoffMs = backoffMs ? Math.min(60_000, backoffMs * 2) : 1000;
      nextFlushAt = Date.now() + backoffMs + Math.floor(Math.random() * 500);
      console.warn(`[edge] offline/error (${err?.message ?? err}); retrying in ${Math.round(backoffMs / 1000)}s`);
    } finally {
      if (res && res.body) {
        await res.body.cancel().catch(() => {});
      }
      flushing = false;
      activeFlush = null;
    }
  })();
  activeFlush = run;
  return run;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  if (!INGEST_URL) {
    console.error("Set INGEST_URL to your project's unified /api/ingest/e/<token>/payload URL.");
    process.exit(1);
  }
  const timer = setInterval(() => { void flushOnce(); }, FLUSH_INTERVAL_MS);
  console.log(`[edge] store-and-forward active -> ${redactUrl(INGEST_URL)} (spool: ${SPOOL_FILE})`);
  const shutdown = () => {
    clearInterval(timer);
    Promise.resolve(activeFlush).finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
