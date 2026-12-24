import net from "node:net";
import dns from "node:dns/promises";
import { eq, sql } from "drizzle-orm";
import { db, pullConnectorsTable, assetsTable, PgPool, type PullConnector } from "@workspace/db";
import { logger } from "../../core/logger";
import { safeFetch, checkOutboundUrl } from "../../core/outbound-url";
import { decryptSecret } from "../../core/secret-box";
import { assetSubtree } from "../assets/asset-subtree";
import { processNormalised, parseClock, type NormalisedPayload } from "../ingest/ingest.routes";
import { getCachedAssetParentMap } from "../assets/project-root";
import { emitLater } from "./events";

/**
 * Pull connectors: the platform fetches data on a schedule and feeds it through
 * the same pipeline as ingest (processNormalised), so attributes, calculated
 * values and alarm rules behave exactly as for pushed data.
 *
 *   rest    GET/POST a JSON endpoint; records found at a dot path.
 *   sql     a SELECT on an external PostgreSQL, with an optional watermark.
 *   modbus  Modbus TCP holding/input registers (function 3 / 4).
 *   opcua   saved, but NOT run yet: needs an OPC UA client library.
 *
 * Connectors are created disabled and run only after someone enables them, so
 * adding this service changes nothing for an installation that does not use it.
 */

export const CONNECTOR_TYPES = ["rest", "sql", "modbus", "opcua"] as const;
export type ConnectorType = (typeof CONNECTOR_TYPES)[number];
export const secretContext = (id: string) => `pull_connectors.${id}`;

export interface Reading { deviceId: string; timestamp?: Date; metrics: Record<string, unknown> }
export interface RunResult { ok: boolean; status: "ok" | "error" | "skipped"; records: number; stored: number; error?: string; preview?: Reading[] }

const MAX_RECORDS = 1000;

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Read `a.b.0.c` from an object. Empty path = the value itself. */
export function atPath(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  let cur: unknown = value;
  for (const part of path.split(".").filter(Boolean)) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Turn whatever the source returned into readings. */
export function toReadings(
  data: unknown,
  opts: { deviceId?: string; deviceIdField?: string; timestampField?: string; fields?: string[] },
): Reading[] {
  const list = Array.isArray(data) ? data : data && typeof data === "object" ? [data] : [];
  const out: Reading[] = [];
  for (const item of list.slice(0, MAX_RECORDS)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const deviceId = String((opts.deviceIdField ? atPath(row, opts.deviceIdField) : undefined) ?? opts.deviceId ?? "").trim();
    if (!deviceId) continue;
    const tsRaw = opts.timestampField ? atPath(row, opts.timestampField) : undefined;
    const ts = tsRaw instanceof Date ? parseClock(tsRaw.getTime()) : parseClock(tsRaw);
    const metrics: Record<string, unknown> = {};
    const keys = opts.fields?.length ? opts.fields : Object.keys(row);
    for (const k of keys) {
      if (k === opts.deviceIdField || k === opts.timestampField) continue;
      const v = atPath(row, k);
      if (v === null || typeof v === "boolean" || (typeof v === "string" && v.trim() !== "")) metrics[k] = v;
      else if (typeof v === "number") metrics[k] = Number.isFinite(v) ? v : null;
    }
    if (Object.keys(metrics).length) out.push({ deviceId, timestamp: ts, metrics });
  }
  return out;
}

/**
 * Numeric IPv4/IPv6 CIDR blocker that handles bracketed IPv6, IPv4-mapped IPv6
 * in both dotted (`::ffff:127.0.0.1`) and hex (`::ffff:7f00:1`) forms, NAT64
 * (`64:ff9b::/96`), IPv4-compatible (`::/96`), `0.0.0.0/8`, `127.0.0.0/8`,
 * `169.254.0.0/16`, `::/128`, `::1/128`, and `fe80::/10`.
 */
function parseIpv4Int(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let val = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    val = ((val << 8) | n) >>> 0;
  }
  return val;
}

function isDisallowedIpv4(ip4: number): boolean {
  const a = (ip4 >>> 24) & 0xff;
  const b = (ip4 >>> 16) & 0xff;
  return a === 0 || a === 127 || (a === 169 && b === 254);
}

function expandIpv6(raw: string): number[] | null {
  const zoneIdx = raw.indexOf("%");
  const clean = (zoneIdx >= 0 ? raw.slice(0, zoneIdx) : raw).toLowerCase();
  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const ip4 = parseIpv4Int(tok);
        if (ip4 === null) return null;
        out.push((ip4 >>> 16) & 0xffff, ip4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parseSide(halves[0]!);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(halves[1]!);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isDisallowedConnectorIp(raw: string): boolean {
  const ip = raw.trim().replace(/^\[|\]$/g, "");
  const ip4 = parseIpv4Int(ip);
  if (ip4 !== null) return isDisallowedIpv4(ip4);

  const v6 = expandIpv6(ip);
  if (!v6) return true; // fail closed on unparseable address
  const allZeroHead5 = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0;
  // ::/128 or ::1/128
  if (allZeroHead5 && v6[5] === 0 && v6[6] === 0 && (v6[7] === 0 || v6[7] === 1)) return true;
  // fe80::/10 link-local
  if ((v6[0]! & 0xffc0) === 0xfe80) return true;
  // ::ffff:0:0/96 (IPv4-mapped) or ::/96 (IPv4-compatible)
  if (allZeroHead5 && (v6[5] === 0xffff || v6[5] === 0)) {
    return isDisallowedIpv4(((v6[6]! << 16) | v6[7]!) >>> 0);
  }
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0) {
    return isDisallowedIpv4(((v6[6]! << 16) | v6[7]!) >>> 0);
  }
  return false;
}

/**
 * Field devices (PLCs, databases) normally live on the plant network, so
 * private addresses are allowed for Modbus and SQL. Loopback, link-local
 * (cloud metadata) and unspecified addresses are always refused.
 * Returns the validated resolved IP so callers can pin connections (no DNS rebinding).
 */
export async function assertConnectorHost(host: string): Promise<{ address: string; family: 4 | 6 }> {
  const normalized = host.trim().replace(/^\[|\]$/g, "");
  if (!normalized) throw new Error("A connector host is required.");
  const ipKind = net.isIP(normalized);
  const looked = ipKind
    ? [{ address: normalized, family: ipKind as 4 | 6 }]
    : await dns.lookup(normalized, { all: true });
  if (!looked.length) throw new Error("Could not resolve connector host.");
  for (const entry of looked) {
    if (isDisallowedConnectorIp(entry.address)) {
      throw new Error("Target address is not allowed for a connector (loopback, unspecified, or link-local).");
    }
  }
  const first = looked[0]!;
  return { address: first.address, family: (first.family === 6 ? 6 : 4) };
}

// ── REST ─────────────────────────────────────────────────────────────────────

async function readRest(c: PullConnector, secret: string | null): Promise<Reading[]> {
  const cfg = c.config as Record<string, any>;
  const url = String(cfg.url ?? "");
  const check = checkOutboundUrl(url);
  if (!check.ok) throw new Error(check.error);
  const headers: Record<string, string> = { Accept: "application/json" };
  for (const [k, v] of Object.entries((cfg.headers ?? {}) as Record<string, unknown>)) if (typeof v === "string") headers[k] = v;
  if (cfg.authType === "bearer" && secret) headers.Authorization = `Bearer ${secret}`;
  if (cfg.authType === "api_key" && secret) headers[String(cfg.apiKeyHeader || "X-API-Key")] = secret;
  if (cfg.authType === "basic" && cfg.basicUser) headers.Authorization = `Basic ${Buffer.from(`${cfg.basicUser}:${secret ?? ""}`).toString("base64")}`;
  const method = cfg.method === "POST" ? "POST" : "GET";
  if (method === "POST") headers["Content-Type"] = "application/json";
  const r = await safeFetch(url, { method, headers, body: method === "POST" ? String(cfg.body ?? "{}") : undefined, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) {
    await r.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${r.status}`);
  }
  const MAX_REST_BYTES = 2 * 1024 * 1024;
  const reader = r.body?.getReader();
  let text = "";
  if (reader) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_REST_BYTES) {
          await reader.cancel().catch(() => {});
          throw new Error("REST response exceeded 2 MB limit.");
        }
        chunks.push(value);
      }
      text = Buffer.concat(chunks).toString("utf8");
    } finally {
      reader.releaseLock();
    }
  } else {
    text = await r.text();
    if (Buffer.byteLength(text, "utf8") > MAX_REST_BYTES) throw new Error("REST response exceeded 2 MB limit.");
  }
  const json = JSON.parse(text);
  return toReadings(atPath(json, cfg.recordsPath), {
    deviceId: cfg.deviceId, deviceIdField: cfg.deviceIdField, timestampField: cfg.timestampField, fields: cfg.fields,
  });
}

// ── PostgreSQL ───────────────────────────────────────────────────────────────

export function assertSelectOnly(query: string): void {
  const q = query.trim().replace(/;\s*$/, "");
  if (!/^(select|with)\b/i.test(q)) throw new Error("The query must start with SELECT or WITH.");
  // Strip SQL comments, dollar-quoted strings, and single-quoted literals before checking keywords/semicolons.
  const stripped = q
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)?\$[\s\S]*?\$\1\$/g, "''")
    .replace(/'(?:''|[^'])*'/g, "''");
  if (stripped.includes(";")) throw new Error("Only one statement is allowed.");
  if (/\b(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|copy|call|into|pg_read_file|pg_read_binary_file|pg_ls_dir|dblink|pg_sleep|lo_import|lo_export)\b/i.test(stripped)) {
    throw new Error("Only read-only SELECT queries are permitted.");
  }
}

const ALLOWED_SQL_PARAMS = new Set(["sslmode", "application_name", "connect_timeout", "client_encoding"]);

function parseSqlConnection(secret: string): {
  host: string; port: number; user?: string; password?: string; database?: string; ssl?: { rejectUnauthorized: boolean; servername?: string } | false;
} {
  let u: URL;
  try { u = new URL(secret); } catch { throw new Error("Invalid PostgreSQL connection string."); }
  if (!["postgres:", "postgresql:"].includes(u.protocol)) {
    throw new Error("SQL connector URL must start with postgres:// or postgresql://.");
  }
  // Reject file-reading / override query parameters (e.g. sslkey, sslcert, sslrootcert, host, hostaddr, passfile, service, options).
  for (const key of u.searchParams.keys()) {
    if (!ALLOWED_SQL_PARAMS.has(key.toLowerCase())) {
      throw new Error(`Connection string query parameter "${key}" is not permitted.`);
    }
  }
  const decodedHost = (() => {
    try { return decodeURIComponent(u.hostname); } catch { return u.hostname; }
  })().replace(/^\[|\]$/g, "").trim();
  if (!decodedHost || decodedHost.includes(",") || decodedHost.startsWith("/")) {
    throw new Error("Connection string must specify a single TCP hostname or IP.");
  }
  const port = u.port ? Number(u.port) : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid PostgreSQL port.");
  }
  const sslMode = (u.searchParams.get("sslmode") ?? "").toLowerCase();
  const ssl = sslMode === "disable"
    ? false
    : sslMode === "verify-full" || sslMode === "verify-ca"
      ? { rejectUnauthorized: true, servername: net.isIP(decodedHost) ? undefined : decodedHost }
      : sslMode === "require" || sslMode === "prefer"
        ? { rejectUnauthorized: false, servername: net.isIP(decodedHost) ? undefined : decodedHost }
        : undefined;
  return {
    host: decodedHost,
    port,
    user: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    database: u.pathname && u.pathname !== "/" ? decodeURIComponent(u.pathname.slice(1)) : undefined,
    ssl,
  };
}

export function parseSqlConnectionHost(secret: string): string {
  return parseSqlConnection(secret).host;
}

async function readSql(c: PullConnector, secret: string | null): Promise<{ readings: Reading[]; watermark?: unknown }> {
  const cfg = c.config as Record<string, any>;
  if (!secret) throw new Error("No connection string is stored for this connector.");
  const query = String(cfg.query ?? "").trim().replace(/;\s*$/, "");
  assertSelectOnly(query);
  const conn = parseSqlConnection(secret);
  const resolved = await assertConnectorHost(conn.host);
  // Build explicit config without passing raw connectionString so pg-connection-string
  // cannot read local files via sslcert/sslkey/sslrootcert, and pin host to validated IP.
  const pool = new PgPool({
    host: resolved.address,
    port: conn.port,
    user: conn.user,
    password: conn.password,
    database: conn.database,
    ssl: conn.ssl,
    max: 1,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 1_000,
  });
  pool.on("error", (err) => {
    logger.warn({ connectorId: c.id, err: err.message }, "External SQL connector pool error");
  });
  try {
    const client = await pool.connect();
    let failed = false;
    try {
      // Read-only transaction with a time limit: a connector can never change the source.
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = 15000");
      const params = query.includes("$1") ? [cfg.watermark ?? null] : [];
      const cappedQuery = `SELECT * FROM (${query}) AS _nx_sub LIMIT ${MAX_RECORDS}`;
      const result = await client.query(cappedQuery, params);
      await client.query("COMMIT");
      const rows = result.rows.slice(0, MAX_RECORDS) as Record<string, unknown>[];
      const readings = toReadings(rows, { deviceId: cfg.deviceId, deviceIdField: cfg.deviceIdColumn, timestampField: cfg.timestampColumn, fields: cfg.fields });
      const lastRow = rows[rows.length - 1];
      const wm = cfg.watermarkColumn && lastRow && Object.hasOwn(lastRow, String(cfg.watermarkColumn))
        ? lastRow[String(cfg.watermarkColumn)]
        : undefined;
      return { readings, watermark: wm instanceof Date ? wm.toISOString() : wm };
    } catch (err) {
      failed = true;
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release(failed);
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

// ── Modbus TCP ───────────────────────────────────────────────────────────────

export interface ModbusRegister { name: string; address: number; function?: "holding" | "input"; type?: "uint16" | "int16" | "uint32" | "int32" | "float32"; scale?: number; wordOrder?: "big" | "little" }

const WORDS: Record<string, number> = { uint16: 1, int16: 1, uint32: 2, int32: 2, float32: 2 };

/** Decode registers (big-endian bytes; word order selectable for 32-bit values). */
export function decodeRegisters(words: number[], type: ModbusRegister["type"] = "uint16", wordOrder: "big" | "little" = "big"): number {
  const buf = Buffer.alloc(4);
  if ((WORDS[type] ?? 1) === 1) {
    buf.writeUInt16BE(words[0]! & 0xffff, 0);
    return type === "int16" ? buf.readInt16BE(0) : buf.readUInt16BE(0);
  }
  const [hi, lo] = wordOrder === "little" ? [words[1]!, words[0]!] : [words[0]!, words[1]!];
  buf.writeUInt16BE(hi & 0xffff, 0); buf.writeUInt16BE(lo & 0xffff, 2);
  return type === "int32" ? buf.readInt32BE(0) : type === "float32" ? buf.readFloatBE(0) : buf.readUInt32BE(0);
}

/** One Modbus TCP request/response on an open socket. */
function modbusRead(socket: net.Socket, txId: number, unitId: number, fn: 3 | 4, address: number, count: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const req = Buffer.alloc(12);
    req.writeUInt16BE(txId & 0xffff, 0); req.writeUInt16BE(0, 2); req.writeUInt16BE(6, 4);
    req.writeUInt8(unitId & 0xff, 6); req.writeUInt8(fn, 7); req.writeUInt16BE(address & 0xffff, 8); req.writeUInt16BE(count & 0xffff, 10);
    let chunks = Buffer.alloc(0);
    const MAX_FRAME_BYTES = 1024;
    const timer = setTimeout(() => { cleanup(); reject(new Error("Modbus device did not answer within 5 s")); }, 5_000);
    const onData = (d: Buffer) => {
      try {
        chunks = Buffer.concat([chunks, d]);
        if (chunks.length > MAX_FRAME_BYTES) {
          cleanup(); reject(new Error("Modbus frame exceeded maximum size")); return;
        }
        if (chunks.length < 9) return;
        const len = chunks.readUInt16BE(4);
        if (len < 3 || len > MAX_FRAME_BYTES - 6) {
          cleanup(); reject(new Error(`Invalid Modbus MBAP length: ${len}`)); return;
        }
        if (chunks.length < 6 + len) return;
        cleanup();
        const respTxId = chunks.readUInt16BE(0);
        const respUnit = chunks.readUInt8(6);
        const code = chunks.readUInt8(7);
        if (respTxId !== (txId & 0xffff) || respUnit !== (unitId & 0xff)) {
          reject(new Error("Modbus response header did not match request.")); return;
        }
        if (code & 0x80) { reject(new Error(`Modbus exception ${chunks.readUInt8(8)} at address ${address}`)); return; }
        if (code !== fn) { reject(new Error(`Unexpected Modbus function code ${code}`)); return; }
        const bytes = chunks.readUInt8(8);
        if (bytes % 2 !== 0 || bytes !== len - 3 || chunks.length < 9 + bytes) {
          reject(new Error(`Malformed Modbus response length (bytes=${bytes}, mbapLen=${len}, buf=${chunks.length})`));
          return;
        }
        const words: number[] = [];
        for (let i = 0; i < bytes / 2; i++) words.push(chunks.readUInt16BE(9 + i * 2));
        resolve(words);
      } catch (err) {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    const onError = (e: Error) => { cleanup(); reject(e); };
    const onClose = () => { cleanup(); reject(new Error("Modbus connection closed before response.")); };
    function cleanup() { clearTimeout(timer); socket.off("data", onData); socket.off("error", onError); socket.off("end", onClose); socket.off("close", onClose); }
    socket.on("data", onData); socket.on("error", onError); socket.once("end", onClose); socket.once("close", onClose);
    try { socket.write(req); } catch (e) { cleanup(); reject(e instanceof Error ? e : new Error(String(e))); }
  });
}

async function readModbus(c: PullConnector, opts: { dryRun?: boolean } = {}): Promise<Reading[]> {
  const cfg = c.config as Record<string, any>;
  const host = String(cfg.host ?? "");
  const port = Number(cfg.port ?? 502);
  const unitId = Number(cfg.unitId ?? 1);
  const registers = (Array.isArray(cfg.registers) ? cfg.registers : []) as ModbusRegister[];
  if (!host || !registers.length) throw new Error("Set a host and at least one register.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Modbus port must be 1..65535.");
  if (!Number.isInteger(unitId) || unitId < 0 || unitId > 255) throw new Error("Modbus unitId must be 0..255.");
  for (const reg of registers) {
    if (!Number.isInteger(reg.address) || reg.address < 0 || reg.address > 65535) {
      throw new Error(`Invalid Modbus register address: ${reg.address}`);
    }
  }
  if (!cfg.deviceId) throw new Error("Set the device id (the asset identifier) the readings belong to.");
  const resolved = await assertConnectorHost(host);
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ host: resolved.address, port, timeout: 5_000 });
    const onConnect = () => { s.setTimeout(0); s.off("error", onErr); s.off("timeout", onTo); resolve(s); };
    const onErr = (err: Error) => { s.off("timeout", onTo); s.destroy(); reject(err); };
    const onTo = () => { s.off("error", onErr); s.destroy(); reject(new Error(`Could not connect to Modbus host within 5 s`)); };
    s.once("connect", onConnect);
    s.once("error", onErr);
    s.once("timeout", onTo);
  });
  try {
    const metrics: Record<string, unknown> = {};
    const maxRegs = opts.dryRun ? 10 : 200;
    const deadline = Date.now() + (opts.dryRun ? 10_000 : 30_000);
    let tx = 1;
    for (const reg of registers.slice(0, maxRegs)) {
      if (Date.now() > deadline) throw new Error("Modbus read exceeded time budget.");
      const count = WORDS[reg.type ?? "uint16"] ?? 1;
      const words = await modbusRead(socket, tx++, unitId, reg.function === "input" ? 4 : 3, Number(reg.address), count);
      const value = decodeRegisters(words, reg.type, reg.wordOrder);
      const scaled = reg.scale != null ? value * reg.scale : value;
      metrics[reg.name] = Number.isFinite(scaled) ? scaled : null;
    }
    return [{ deviceId: String(cfg.deviceId), timestamp: new Date(), metrics }];
  } finally {
    socket.destroy();
  }
}

// ── Run one connector ────────────────────────────────────────────────────────

export async function runConnector(c: PullConnector, opts: { dryRun?: boolean } = {}): Promise<RunResult> {
  if (c.type === "opcua") {
    return { ok: false, status: "skipped", records: 0, stored: 0, error: "OPC UA connectors are saved but do not run yet. An OPC UA client library still has to be added to the server." };
  }
  let secret: string | null = null;
  try { secret = decryptSecret(c.secretEnc, secretContext(c.id)); } catch { return { ok: false, status: "error", records: 0, stored: 0, error: "Stored secret could not be decrypted" }; }

  let readings: Reading[] = [];
  let watermark: unknown;
  try {
    if (c.type === "rest") readings = await readRest(c, secret);
    else if (c.type === "sql") ({ readings, watermark } = await readSql(c, secret));
    else if (c.type === "modbus") readings = await readModbus(c, opts);
    else return { ok: false, status: "error", records: 0, stored: 0, error: `Unknown connector type ${c.type}` };
  } catch (err) {
    return { ok: false, status: "error", records: 0, stored: 0, error: (err as Error).message?.slice(0, 500) ?? "Read failed" };
  }
  if (opts.dryRun) return { ok: true, status: "ok", records: readings.length, stored: 0, preview: readings.slice(0, 5) };

  let scope: Set<string> | null = null;
  if (c.projectId) {
    const parentMap = await getCachedAssetParentMap();
    const assets = [...parentMap.entries()].map(([id, parentId]) => ({ id, parentId }));
    scope = assetSubtree([c.projectId], assets);
  }
  let stored = 0;
  let failed = false;
  for (const r of readings) {
    const n: NormalisedPayload = { deviceId: r.deviceId, timestamp: r.timestamp, metrics: r.metrics, payloadFormat: "flat" };
    try {
      const result = await processNormalised(n, undefined, true, scope);
      stored += result.recordsWritten;
    } catch (err) {
      failed = true;
      logger.warn({ connectorId: c.id, err: (err as Error).message }, "Connector reading could not be stored — halting watermark advance");
      break;
    }
  }
  // Only advance SQL watermark when every fetched reading succeeded (QA-HIGH-13).
  if (c.type === "sql" && watermark !== undefined && !failed) {
    await db
      .update(pullConnectorsTable)
      .set({
        config: sql`jsonb_set(COALESCE(${pullConnectorsTable.config}, '{}'::jsonb), '{watermark}', ${JSON.stringify(watermark)}::jsonb, true)`,
      })
      .where(eq(pullConnectorsTable.id, c.id));
  }
  if (failed) return { ok: false, status: "error", records: readings.length, stored, error: "Stopped early after a storage error; watermark was not advanced." };
  return { ok: true, status: "ok", records: readings.length, stored };
}

async function recordRun(c: PullConnector, r: RunResult): Promise<void> {
  await db.update(pullConnectorsTable).set({
    lastRunAt: new Date(), lastStatus: r.status, lastError: r.error ?? null,
    ...(r.ok ? { lastSuccessAt: new Date() } : {}),
    runCount: sql`${pullConnectorsTable.runCount} + 1`,
    recordsRead: sql`${pullConnectorsTable.recordsRead} + ${r.records}`,
  }).where(eq(pullConnectorsTable.id, c.id));
  // Report a connector that starts failing once, not on every run.
  if (!r.ok && r.status === "error" && c.lastStatus !== "error") {
    emitLater("connector.error", { projectId: c.projectId, payload: { connectorId: c.id, name: c.name, type: c.type, error: r.error } });
  }
}

export async function runAndRecord(c: PullConnector): Promise<RunResult> {
  if (runningIds.has(c.id)) {
    return { ok: false, status: "skipped", records: 0, stored: 0, error: "Connector is already running." };
  }
  runningIds.add(c.id);
  try {
    const r = await runConnector(c);
    await recordRun(c, r).catch((err) => logger.warn({ err: (err as Error).message }, "Connector run not recorded"));
    return r;
  } finally {
    runningIds.delete(c.id);
  }
}

// ── Scheduler ────────────────────────────────────────────────────────────────

const runningIds = new Set<string>();
let timer: NodeJS.Timeout | null = null;
let lastFailureLog = 0;

async function tick(): Promise<void> {
  let list: PullConnector[];
  try {
    list = await db.select().from(pullConnectorsTable).where(eq(pullConnectorsTable.enabled, true));
  } catch (err) {
    if (Date.now() - lastFailureLog > 300_000) { lastFailureLog = Date.now(); logger.warn({ err: (err as Error).message }, "Connector scheduler could not load connectors"); }
    return;
  }
  const now = Date.now();
  for (const c of list) {
    if (c.type === "opcua" || runningIds.has(c.id)) continue;
    const interval = Math.min(86_400, Math.max(5, c.intervalSec)) * 1000;
    if (c.lastRunAt && now - c.lastRunAt.getTime() < interval) continue;
    void runAndRecord(c);
  }
}

export function startConnectorScheduler(): void {
  if (timer) return;
  timer = setInterval(() => { void tick(); }, 5_000);
  timer.unref();
}

export function stopConnectorScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
