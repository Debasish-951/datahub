import { decryptSecret } from "../../core/secret-box";
import { assertConnectorHost } from "../integration/connectors.service";
/**
 * MQTT Subscriber Service
 * Reads MQTT brokers from the database, subscribes to their configured topics,
 * and auto-ingests incoming payloads via the ingest pipeline.
 *
 * Azure IoT Hub / Event Hub brokers are stored by the broker routes but nothing
 * here connects to them; only `type = 'mqtt'` brokers are subscribed.
 */
import mqtt from "mqtt";
import { db, brokersTable, brokerEventsTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { normalise, processNormalised } from "../ingest/ingest.routes.js";
import { recordIngestRejection } from "../ingest/ingest-rejections.service.js";
import { broadcast } from "../../core/ws-broadcast.js";
import { checkJsonStructure } from "../../core/validation.js";
import { getCachedAssetParentMap } from "../assets/project-root.js";
import { assetSubtree } from "../assets/asset-subtree.js";

const MAX_MQTT_BYTES = 1_048_576;
const PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const RETRY_DELAYS_MS = [250, 750, 2000];
const COUNTER_FLUSH_MS = 5_000;

const activeClients: Map<string, ReturnType<typeof mqtt.connect>> = new Map();
const pendingCounters: Map<string, number> = new Map();
let counterTimer: NodeJS.Timeout | null = null;

/** Flush buffered MQTT request counts so high throughput never hammers the `brokers` row. */
async function flushBrokerCounters(): Promise<void> {
  if (pendingCounters.size === 0) return;
  const snapshot = [...pendingCounters.entries()];
  pendingCounters.clear();
  for (const [brokerId, inc] of snapshot) {
    if (inc <= 0) continue;
    try {
      await db.update(brokersTable)
        .set({ totalRequests: sql`${brokersTable.totalRequests} + ${inc}` })
        .where(eq(brokersTable.id, brokerId));
    } catch {
      pendingCounters.set(brokerId, (pendingCounters.get(brokerId) ?? 0) + inc);
    }
  }
}

function bumpBrokerCounter(brokerId: string): void {
  pendingCounters.set(brokerId, (pendingCounters.get(brokerId) ?? 0) + 1);
  if (!counterTimer) {
    counterTimer = setInterval(() => { void flushBrokerCounters(); }, COUNTER_FLUSH_MS);
    counterTimer.unref?.();
  }
}

/** Messages processed at once per broker. MQTT_MAX_INFLIGHT overrides; 1 keeps strict order. */
const MAX_INFLIGHT = (() => {
  const n = Number(process.env.MQTT_MAX_INFLIGHT);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 4;
})();

/**
 * Bounds how many messages one broker processes at once.
 * Holding `next` pushes back on the broker (QoS 1 unacknowledged) instead of
 * buffering without limit or losing messages.
 */
export class InflightGate {
  private inflight = 0;
  private waiting: (() => void) | null = null;

  constructor(readonly max: number) {}

  get active(): number { return this.inflight; }

  run(task: () => Promise<void>, next: () => void): void {
    this.inflight++;
    if (this.inflight < this.max) next();
    else this.waiting = next;
    void task().catch(() => { /* task handles retries/logging */ }).finally(() => {
      this.inflight--;
      const resume = this.waiting;
      this.waiting = null;
      resume?.();
    });
  }
}

/** Stable client id, so a persistent session (clean: false) is resumed after a reconnect. */
export function mqttClientIdFor(broker: { id: string; mqttClientId: string | null }): string {
  return broker.mqttClientId?.trim() || `iot-platform-${broker.id.slice(0, 8)}`;
}

/** Returns true for transient DB/infrastructure errors worth retrying before ACKing. */
export function isTransientIngestError(err: unknown): boolean {
  if (!err || err instanceof SyntaxError) return false;
  const code = (err as { code?: string; cause?: { code?: string } })?.code
    ?? (err as { cause?: { code?: string } })?.cause?.code;
  if (typeof code === "string") {
    if (["40P01", "40001", "53300", "57P01", "57P02", "57P03", "08000", "08003", "08006", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT"].includes(code)) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /connection terminated|timeout|pool|ECONN|deadlock|shutting down/i.test(msg);
}

/** Compute the project asset subtree scope for a broker, or null if unrestricted. */
async function resolveBrokerScope(projectId: string | null): Promise<Set<string> | null> {
  if (!projectId) return null;
  const parentMap = await getCachedAssetParentMap();
  const rows = [...parentMap.entries()].map(([id, parentId]) => ({ id, parentId }));
  return assetSubtree([projectId], rows);
}

function applyMappingRules(body: Record<string, unknown>, rules: Array<{ from: string; to: string }>): void {
  if (!rules.length) return;
  const targets: Record<string, unknown>[] = [];
  if (body.data && typeof body.data === "object" && !Array.isArray(body.data)) {
    targets.push(body.data as Record<string, unknown>);
  } else if (body.metrics && typeof body.metrics === "object" && !Array.isArray(body.metrics)) {
    targets.push(body.metrics as Record<string, unknown>);
  } else {
    targets.push(body);
  }
  for (const target of targets) {
    for (const rule of rules) {
      if (rule.from && rule.to && !PROTO_KEYS.has(rule.from) && !PROTO_KEYS.has(rule.to) && Object.hasOwn(target, rule.from)) {
        target[rule.to] = target[rule.from];
        delete target[rule.from];
      }
    }
  }
}

/** Start subscribers for MQTT brokers not already running. `onlyId` limits it to one broker. */
export async function startMqttSubscribers(onlyId?: string): Promise<void> {
  const brokers = await db.select().from(brokersTable)
    .where(onlyId
      ? and(eq(brokersTable.type, "mqtt"), eq(brokersTable.id, onlyId))
      : eq(brokersTable.type, "mqtt"));

  for (const broker of brokers) {
    if (!broker.endpoint || !broker.mqttTopic) continue;
    if (activeClients.has(broker.id)) continue;

    try {
      const options: mqtt.IClientOptions = {
        clientId: mqttClientIdFor(broker),
        clean: false,
      };
      if (broker.mqttUsername) options.username = broker.mqttUsername;
      // Fail closed if a stored MQTT password cannot be decrypted (never connect anonymously).
      if (broker.mqttPassword) {
        const password = decryptSecret(broker.mqttPassword, "brokers.mqttPassword");
        if (!password) {
          console.error(`[MQTT] Password for ${broker.name} could not be decrypted — refusing anonymous connection`);
          await db.update(brokersTable).set({ status: "error" }).where(eq(brokersTable.id, broker.id)).catch(() => {});
          continue;
        }
        options.password = password;
      }
      // Jittered reconnect period prevents lockstep reconnect storms across brokers.
      options.reconnectPeriod = 5000 + Math.floor(Math.random() * 2500);
      options.connectTimeout = 10000;

      let endpointUrl: URL;
      try { endpointUrl = new URL(broker.endpoint); } catch {
        console.error(`[MQTT] Skipping ${broker.name}: invalid endpoint URL`);
        continue;
      }
      if (!["mqtt:", "mqtts:", "ws:", "wss:"].includes(endpointUrl.protocol)) {
        console.error(`[MQTT] Skipping ${broker.name}: unsupported protocol ${endpointUrl.protocol}`);
        continue;
      }
      try {
        await assertConnectorHost(endpointUrl.hostname);
      } catch (err: any) {
        console.error(`[MQTT] Refusing unsafe host for ${broker.name}:`, err?.message ?? err);
        continue;
      }

      const client = mqtt.connect(broker.endpoint, options);
      activeClients.set(broker.id, client);

      const recordStatus = async (status: "connected" | "error" | "disconnected", message?: string): Promise<void> => {
        const ts = new Date();
        try {
          await db.update(brokersTable).set({ status }).where(eq(brokersTable.id, broker.id));
          await db.insert(brokerEventsTable).values({ brokerId: broker.id, brokerName: broker.name, status, message, timestamp: ts });
        } catch (err: any) {
          console.error(`[MQTT] Could not record "${status}" for ${broker.name}:`, err?.message ?? err);
        }
        broadcast("broker_status", { brokerId: broker.id, brokerName: broker.name, status, timestamp: ts.toISOString() });
      };

      client.on("connect", () => {
        client.subscribe(broker.mqttTopic!, { qos: 1 }, (err) => {
          if (err) console.error(`[MQTT] Subscribe error on ${broker.name}:`, err.message);
        });
        void recordStatus("connected");
      });

      const processMessage = async (payload: Buffer | string): Promise<void> => {
        const byteLen = typeof payload === "string" ? Buffer.byteLength(payload, "utf8") : payload.byteLength;
        if (byteLen > MAX_MQTT_BYTES) {
          recordIngestRejection({ source: "mqtt", route: `mqtt:${broker.name}`, status: 413, code: "payload_too_large", message: "MQTT message exceeded 1 MB limit.", client: broker.name });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(payload.toString()) as Record<string, unknown>;
        } catch (err: any) {
          recordIngestRejection({ source: "mqtt", route: `mqtt:${broker.name}`, status: 400, code: "invalid_json", message: err?.message ?? "Invalid JSON", client: broker.name });
          return;
        }
        const structCheck = checkJsonStructure(body);
        if (!structCheck.ok) {
          recordIngestRejection({ source: "mqtt", route: `mqtt:${broker.name}`, status: 400, code: "malformed_body", message: structCheck.error ?? "Malformed MQTT JSON payload.", client: broker.name });
          return;
        }
        applyMappingRules(body, (broker.mappingRules ?? []) as Array<{ from: string; to: string }>);
        if (!body.deviceId && broker.mqttClientId) body.deviceId = broker.mqttClientId;
        const n = normalise(body);
        if (!n) {
          recordIngestRejection({ source: "mqtt", route: `mqtt:${broker.name}`, status: 422, code: "no_readings", message: "The message held no readings that could be stored.", client: broker.name });
          return;
        }

        // Enforce broker project scope (QA-CRIT-01) and retry transient DB failures before ACKing (QA-CRIT-02).
        for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
          try {
            const scope = await resolveBrokerScope(broker.projectId ?? null);
            const result = await processNormalised(n, undefined, true, scope);
            if (result.outOfScope) {
              recordIngestRejection({ source: "mqtt", route: `mqtt:${broker.name}`, status: 403, code: "out_of_project_scope", message: `Device "${n.deviceId}" is outside this broker's assigned project.`, client: broker.name });
              return;
            }
            bumpBrokerCounter(broker.id);
            return;
          } catch (err: any) {
            if (isTransientIngestError(err) && attempt < RETRY_DELAYS_MS.length) {
              await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
              continue;
            }
            console.error(`[MQTT] Message error on ${broker.name} (attempt ${attempt + 1}):`, err?.message ?? err);
            recordIngestRejection({
              source: "mqtt", route: `mqtt:${broker.name}`, status: 500,
              code: "processing_failed", message: err?.message ?? String(err), client: broker.name,
            });
            return;
          }
        }
      };

      const gate = new InflightGate(MAX_INFLIGHT);
      client.handleMessage = (packet, done) => {
        gate.run(() => processMessage(packet.payload), () => done());
      };

      client.on("error", (err) => {
        console.error(`[MQTT] Connection error on ${broker.name}:`, err.message);
        void recordStatus("error", err.message);
      });

      client.on("close", () => {
        if (activeClients.get(broker.id) !== client) return;
        void recordStatus("disconnected");
      });

    } catch (err: any) {
      console.error(`[MQTT] Failed to start subscriber for ${broker.name}:`, err.message);
    }
  }
}

/** Stop every subscriber (awaiting clean close), or only the one for `onlyId`. */
export async function stopMqttSubscribers(onlyId?: string): Promise<void> {
  const closing: Promise<unknown>[] = [];
  for (const [id, client] of activeClients) {
    if (onlyId && id !== onlyId) continue;
    activeClients.delete(id);
    closing.push(
      typeof client.endAsync === "function"
        ? client.endAsync(true).catch(() => {})
        : new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 2000);
            client.end(true, () => { clearTimeout(t); resolve(); });
          }),
    );
  }
  await Promise.all(closing);
  if (!onlyId) {
    await flushBrokerCounters();
    if (counterTimer) { clearInterval(counterTimer); counterTimer = null; }
  }
}

/** Reconnect after a broker is created, edited or deleted. */
export async function refreshMqttSubscribers(onlyId?: string): Promise<void> {
  await stopMqttSubscribers(onlyId);
  await startMqttSubscribers(onlyId);
}
