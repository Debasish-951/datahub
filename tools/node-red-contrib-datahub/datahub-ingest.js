"use strict";

/**
 * DataHub Ingest node for Node-RED.
 *
 * Replaces manual Buffer / Set / Get / remove / clear all / delay 1s / HTTP Request
 * chains with one reliable node:
 *  - Auto-attaches `deviceId` (when configured and missing on payload)
 *  - Auto-attaches `timestampUnix` (when missing)
 *  - Persists offline/failed records atomically to a private NDJSON spool file
 *  - Tracks queue generation/IDs so concurrent enqueues & clears never lose records
 *  - Flushes sequentially in batches with capped exponential backoff + jitter
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const MAX_SPOOL_BYTES = 25 * 1024 * 1024; // 25 MB safety cap

function isLocalhostUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1";
  } catch {
    return false;
  }
}

function rejectSymlink(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink()) {
      throw new Error("Spool file path must not be a symbolic link.");
    }
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw err;
  }
}

module.exports = function (RED) {
  function DataHubIngestNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    const ingestUrl = String(config.ingestUrl || "").trim();
    const apiKey = String((node.credentials && node.credentials.apiKey) || "").trim();
    const defaultDeviceId = String(config.deviceId || "").trim();
    const batchSize = Math.max(1, Math.min(200, Number(config.batchSize) || 25));
    const maxBuffer = Math.max(10, Math.min(100000, Number(config.maxBuffer) || 5000));
    // Clamp upper bound to prevent Node 32-bit setInterval overflow.
    const baseFlushMs = Math.min(300000, Math.max(1000, (Number(config.flushSec) || 5) * 1000));

    const defaultSpoolDir = path.join(
      (RED.settings && RED.settings.userDir) || os.homedir(),
      ".datahub-spools",
    );
    const safeNodeId = String(node.id || "default").replace(/[^a-zA-Z0-9._-]/g, "_");
    const requestedSpool = String(config.spoolFile || "").trim();
    const spoolFile = path.resolve(requestedSpool || path.join(defaultSpoolDir, `datahub-spool-${safeNodeId}.ndjson`));

    try {
      fs.mkdirSync(path.dirname(spoolFile), { recursive: true, mode: 0o700 });
      rejectSymlink(spoolFile);
    } catch (err) {
      node.warn(`DataHub spool path warning: ${err.message}`);
    }

    if (ingestUrl && /^http:\/\//i.test(ingestUrl) && !isLocalhostUrl(ingestUrl)) {
      node.warn("DataHub Ingest URL uses plaintext http:// for a non-localhost host; use https:// in production.");
    }

    let queue = []; // { id: string, raw: string }[]
    let flushing = false;
    let backoffMs = 0;
    let nextFlushAt = 0;
    let closed = false;
    let activeController = null;

    function nextEntryId() {
      return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
    }

    function loadQueueFromDisk() {
      try {
        if (!fs.existsSync(spoolFile)) return [];
        rejectSymlink(spoolFile);
        const st = fs.statSync(spoolFile);
        if (st.size > MAX_SPOOL_BYTES) {
          node.warn(`Spool file exceeded ${MAX_SPOOL_BYTES} bytes; truncating oldest records.`);
        }
        const raw = fs.readFileSync(spoolFile, "utf8");
        const lines = raw.split("\n").filter((l) => l.trim().length > 0);
        const trimmed = lines.length > maxBuffer ? lines.slice(lines.length - maxBuffer) : lines;
        return trimmed.map((line) => ({ id: nextEntryId(), raw: line }));
      } catch (err) {
        node.warn(`DataHub spool read failed: ${err.message}`);
        return [];
      }
    }

    function persistQueue() {
      try {
        rejectSymlink(spoolFile);
        if (queue.length === 0) {
          if (fs.existsSync(spoolFile)) fs.unlinkSync(spoolFile);
          return;
        }
        if (queue.length > maxBuffer) {
          queue = queue.slice(queue.length - maxBuffer);
        }
        let body = queue.map((e) => e.raw).join("\n") + "\n";
        while (Buffer.byteLength(body, "utf8") > MAX_SPOOL_BYTES && queue.length > 1) {
          queue.shift();
          body = queue.map((e) => e.raw).join("\n") + "\n";
        }
        const tmpFile = `${spoolFile}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
        const fd = fs.openSync(tmpFile, "w", 0o600);
        try {
          fs.writeFileSync(fd, body, "utf8");
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        fs.renameSync(tmpFile, spoolFile);
      } catch (err) {
        node.warn(`DataHub spool write failed: ${err.message}`);
      }
    }

    function enqueueMany(items) {
      let dropped = 0;
      for (const item of items) {
        const serialized = JSON.stringify(item);
        queue.push({ id: nextEntryId(), raw: serialized });
      }
      if (queue.length > maxBuffer) {
        dropped = queue.length - maxBuffer;
        queue = queue.slice(dropped);
        node.warn(`Buffer full (${maxBuffer}); dropped ${dropped} oldest record(s).`);
      }
      persistQueue();
      node.status({ fill: "yellow", shape: "ring", text: `buffered: ${queue.length}` });
    }

    async function flushOnce() {
      if (closed || flushing || !ingestUrl) return;
      if (Date.now() < nextFlushAt) return;
      if (queue.length === 0) {
        node.status({ fill: "green", shape: "dot", text: "ready (buffer: 0)" });
        return;
      }

      flushing = true;
      const batch = queue.slice(0, batchSize);
      const sentIds = new Set(batch.map((b) => b.id));
      const items = [];
      for (const entry of batch) {
        try {
          items.push(JSON.parse(entry.raw));
        } catch {
          // Corrupt line will be discarded with sentIds.
        }
      }

      // Drop all-corrupt batch immediately without hitting the API.
      if (items.length === 0) {
        queue = queue.filter((e) => !sentIds.has(e.id));
        persistQueue();
        flushing = false;
        node.warn(`Discarded ${batch.length} corrupt spool record(s).`);
        return;
      }

      let res = null;
      try {
        const headers = { "Content-Type": "application/json" };
        if (apiKey) headers["X-API-Key"] = apiKey;
        const body = items.length === 1 ? items[0] : items;
        const controller = new AbortController();
        activeController = controller;
        const timer = setTimeout(() => controller.abort(), 10000);
        res = await fetch(ingestUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));

        if (!res.ok) {
          // Permanent client errors (except 429 rate limit) would deadlock the queue forever.
          if (res.status === 400 || res.status === 413 || res.status === 422) {
            if (!closed) {
              queue = queue.filter((e) => !sentIds.has(e.id));
              persistQueue();
              node.warn(`Dropped ${batch.length} record(s) permanently rejected by server (HTTP ${res.status}).`);
            }
            return;
          }
          throw new Error(`HTTP ${res.status}`);
        }

        if (closed) return;
        queue = queue.filter((e) => !sentIds.has(e.id));
        persistQueue();
        backoffMs = 0;
        nextFlushAt = 0;
        node.status({
          fill: "green",
          shape: "dot",
          text: queue.length ? `sent ${items.length} · left ${queue.length}` : `sent ${items.length} (ok)`,
        });
      } catch (err) {
        if (closed) return;
        backoffMs = backoffMs ? Math.min(60000, backoffMs * 2) : 1000;
        const jitter = Math.floor(Math.random() * 500);
        nextFlushAt = Date.now() + backoffMs + jitter;
        node.status({
          fill: "red",
          shape: "ring",
          text: `retry in ${Math.round(backoffMs / 1000)}s (buf: ${queue.length})`,
        });
        node.warn(`DataHub ingest deferred (${err.message}); retrying in ${Math.round(backoffMs / 1000)}s`);
      } finally {
        if (res && res.body) {
          await res.body.cancel().catch(() => {});
        }
        activeController = null;
        flushing = false;
      }
    }

    queue = loadQueueFromDisk();
    const interval = setInterval(() => { void flushOnce(); }, baseFlushMs);
    if (interval.unref) interval.unref();

    node.on("input", (msg, send, done) => {
      if (!ingestUrl) {
        node.status({ fill: "red", shape: "ring", text: "missing ingest URL" });
        const err = new Error("DataHub Ingest URL is not configured.");
        if (done) done(err); else node.error(err, msg);
        return;
      }

      if (msg.topic === "clear-buffer") {
        queue = [];
        persistQueue();
        backoffMs = 0;
        nextFlushAt = 0;
        node.status({ fill: "green", shape: "dot", text: "buffer cleared" });
        if (done) done();
        return;
      }

      const payload = msg.payload;
      if (payload == null || typeof payload !== "object") {
        const err = new Error("msg.payload must be a JSON object or array.");
        if (done) done(err); else node.error(err, msg);
        return;
      }

      try {
        const records = Array.isArray(payload) ? payload : [payload];
        const prepared = [];
        for (const raw of records) {
          if (!raw || typeof raw !== "object") continue;
          const rec = { ...raw };
          if (!rec.deviceId && defaultDeviceId) rec.deviceId = defaultDeviceId;
          if (rec.timestampUnix == null && rec.timestamp == null) rec.timestampUnix = Date.now();
          prepared.push(rec);
        }
        if (prepared.length > 0) enqueueMany(prepared);
      } catch (err) {
        if (done) done(err); else node.error(err, msg);
        return;
      }

      void flushOnce();
      if (send) send(msg);
      if (done) done();
    });

    node.on("close", (done) => {
      closed = true;
      clearInterval(interval);
      if (activeController) {
        try { activeController.abort(); } catch { /* ignore */ }
      }
      if (done) done();
    });

    if (!ingestUrl) {
      node.status({ fill: "red", shape: "ring", text: "missing ingest URL" });
    } else if (queue.length > 0) {
      node.status({ fill: "yellow", shape: "ring", text: `resuming (${queue.length} queued)` });
    } else {
      node.status({ fill: "green", shape: "dot", text: "ready (buffer: 0)" });
    }
  }

  RED.nodes.registerType("datahub-ingest", DataHubIngestNode, {
    credentials: {
      apiKey: { type: "password" },
    },
  });
};
