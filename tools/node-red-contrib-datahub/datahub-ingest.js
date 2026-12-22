"use strict";

/**
 * DataHub Ingest node for Node-RED.
 *
 * Replaces manual Buffer / Set / Get / remove / clear all / delay 1s / HTTP Request
 * chains with one reliable node:
 *  - Auto-attaches `deviceId` (when configured and missing on payload)
 *  - Auto-attaches `timestampUnix` (when missing)
 *  - Buffers offline/failed records to disk as NDJSON (survives Node-RED restarts)
 *  - Flushes sequentially in batches with exponential backoff (never floods DataHub)
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

module.exports = function (RED) {
  function DataHubIngestNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    const ingestUrl = String(config.ingestUrl || "").trim();
    const apiKey = String((node.credentials && node.credentials.apiKey) || "").trim();
    const defaultDeviceId = String(config.deviceId || "").trim();
    const batchSize = Math.max(1, Math.min(200, Number(config.batchSize) || 25));
    const maxBuffer = Math.max(10, Math.min(100000, Number(config.maxBuffer) || 5000));
    const baseFlushMs = Math.max(1000, (Number(config.flushSec) || 5) * 1000);
    const spoolFile = path.resolve(
      String(config.spoolFile || path.join(os.tmpdir(), `datahub-spool-${node.id}.ndjson`)),
    );

    let flushing = false;
    let backoffMs = 0;
    let nextFlushAt = 0;
    let closed = false;

    function readQueue() {
      try {
        if (!fs.existsSync(spoolFile)) return [];
        const raw = fs.readFileSync(spoolFile, "utf8");
        return raw.split("\n").filter((l) => l.trim().length > 0);
      } catch (err) {
        node.warn(`DataHub spool read failed: ${err.message}`);
        return [];
      }
    }

    function writeQueue(lines) {
      try {
        if (lines.length === 0) {
          if (fs.existsSync(spoolFile)) fs.unlinkSync(spoolFile);
          return;
        }
        const trimmed = lines.length > maxBuffer ? lines.slice(lines.length - maxBuffer) : lines;
        fs.writeFileSync(spoolFile, trimmed.join("\n") + "\n", "utf8");
      } catch (err) {
        node.warn(`DataHub spool write failed: ${err.message}`);
      }
    }

    function enqueue(item) {
      const lines = readQueue();
      lines.push(JSON.stringify(item));
      if (lines.length > maxBuffer) {
        node.warn(`Buffer full (${maxBuffer}); dropping oldest record.`);
      }
      writeQueue(lines);
      const count = Math.min(lines.length, maxBuffer);
      node.status({ fill: "yellow", shape: "ring", text: `buffered: ${count}` });
    }

    async function flushOnce() {
      if (closed || flushing || !ingestUrl) return;
      if (Date.now() < nextFlushAt) return;
      const lines = readQueue();
      if (lines.length === 0) {
        node.status({ fill: "green", shape: "dot", text: "ready (buffer: 0)" });
        return;
      }

      flushing = true;
      const batchLines = lines.slice(0, batchSize);
      const items = [];
      for (const l of batchLines) {
        try { items.push(JSON.parse(l)); } catch { /* skip corrupt line */ }
      }

      try {
        const headers = { "Content-Type": "application/json" };
        if (apiKey) headers["X-API-Key"] = apiKey;
        const body = items.length === 1 ? items[0] : items;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        const res = await fetch(ingestUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const remaining = readQueue().slice(batchLines.length);
        writeQueue(remaining);
        backoffMs = 0;
        nextFlushAt = 0;
        node.status({
          fill: "green",
          shape: "dot",
          text: remaining.length ? `sent ${items.length} · left ${remaining.length}` : `sent ${items.length} (ok)`,
        });
      } catch (err) {
        backoffMs = backoffMs ? Math.min(60000, backoffMs * 2) : 1000;
        nextFlushAt = Date.now() + backoffMs;
        const count = readQueue().length;
        node.status({
          fill: "red",
          shape: "ring",
          text: `retry in ${Math.round(backoffMs / 1000)}s (buf: ${count})`,
        });
        node.warn(`DataHub ingest deferred (${err.message}); retrying in ${Math.round(backoffMs / 1000)}s`);
      } finally {
        flushing = false;
      }
    }

    const interval = setInterval(() => { void flushOnce(); }, baseFlushMs);

    node.on("input", (msg, send, done) => {
      if (!ingestUrl) {
        node.status({ fill: "red", shape: "ring", text: "missing ingest URL" });
        const err = new Error("DataHub Ingest URL is not configured.");
        if (done) done(err); else node.error(err, msg);
        return;
      }

      if (msg.topic === "clear-buffer") {
        writeQueue([]);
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

      const records = Array.isArray(payload) ? payload : [payload];
      for (const raw of records) {
        if (!raw || typeof raw !== "object") continue;
        const rec = { ...raw };
        if (!rec.deviceId && defaultDeviceId) rec.deviceId = defaultDeviceId;
        if (rec.timestampUnix == null && rec.timestamp == null) rec.timestampUnix = Date.now();
        enqueue(rec);
      }

      void flushOnce();
      if (send) send(msg);
      if (done) done();
    });

    node.on("close", () => {
      closed = true;
      clearInterval(interval);
    });

    const initialCount = readQueue().length;
    if (!ingestUrl) {
      node.status({ fill: "red", shape: "ring", text: "missing ingest URL" });
    } else if (initialCount > 0) {
      node.status({ fill: "yellow", shape: "ring", text: `resuming (${initialCount} queued)` });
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
