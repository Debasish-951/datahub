#!/usr/bin/env node
/**
 * Lightweight zero-dependency Edge Store-and-Forward Agent for Nexus-IoT / DataHub.
 *
 * Queues telemetry JSON payloads to disk (NDJSON spool) when the network or API
 * is unreachable, then replays them sequentially in batches to the unified
 * `/api/ingest/e/:token/payload` endpoint so wake-up reconnects never drop data
 * or flood the database with parallel requests.
 *
 * Usage:
 *   INGEST_URL="http://localhost:5173/api/ingest/e/<token>/payload" node tools/edge/store-and-forward.mjs
 */
import fs from "node:fs";
import path from "node:path";

const INGEST_URL = process.env.INGEST_URL;
const SPOOL_FILE = path.resolve(process.env.SPOOL_FILE || "./edge-spool.ndjson");
const BATCH_SIZE = Math.max(1, Math.min(200, Number(process.env.BATCH_SIZE || 50)));
const FLUSH_INTERVAL_MS = Math.max(1000, Number(process.env.FLUSH_INTERVAL_MS || 5000));

if (!INGEST_URL) {
  console.error("Set INGEST_URL to your project's unified /api/ingest/e/<token>/payload URL.");
  process.exit(1);
}

export function enqueue(payload) {
  const line = `${JSON.stringify(payload)}\n`;
  fs.appendFileSync(SPOOL_FILE, line, "utf8");
}

let flushing = false;
export async function flushOnce() {
  if (flushing || !fs.existsSync(SPOOL_FILE)) return;
  flushing = true;
  try {
    const raw = fs.readFileSync(SPOOL_FILE, "utf8");
    const lines = raw.split("\n").filter((l) => l.trim().length > 0);
    if (!lines.length) return;
    const batchLines = lines.slice(0, BATCH_SIZE);
    const items = batchLines.map((l) => JSON.parse(l));
    const res = await fetch(INGEST_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(items.length === 1 ? items[0] : items),
    });
    if (!res.ok) {
      console.warn(`[edge] flush deferred (HTTP ${res.status}); keeping ${lines.length} queued`);
      return;
    }
    const remaining = lines.slice(batchLines.length);
    if (remaining.length) {
      fs.writeFileSync(SPOOL_FILE, `${remaining.join("\n")}\n`, "utf8");
    } else {
      fs.unlinkSync(SPOOL_FILE);
    }
    console.log(`[edge] flushed ${batchLines.length} record(s), ${remaining.length} remaining`);
  } catch (err) {
    console.warn(`[edge] offline/error: ${err?.message ?? err}`);
  } finally {
    flushing = false;
  }
}

setInterval(() => { void flushOnce(); }, FLUSH_INTERVAL_MS);
console.log(`[edge] store-and-forward active -> ${INGEST_URL} (spool: ${SPOOL_FILE})`);
