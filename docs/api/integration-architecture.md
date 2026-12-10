# Integration Architecture

**Confidence: High** — based on implemented broker, ingest, Integration Hub, webhook, and WebSocket code (`apps/api/src/modules/integration/`).

---

## Overview

Integrated Suite integrates with external systems in three directions:

1. **Inbound** — field devices push telemetry via MQTT or HTTP, or the platform polls REST / PostgreSQL / Modbus TCP sources via Pull Connectors
2. **Outbound** — alarm events and domain outbox events (`integration_events`) are pushed to rule webhooks and configured Destinations (`direct` or `queued` delivery with HMAC signing)
3. **Bidirectional** — external tools (Node-RED, SCADA, CMMS, MES, BI, ETL) authenticate via API Keys or OAuth 2.0 (`/api/oauth/token`) and read/write through `/api/v1/*` and `/api/export/*`

---

## Internal Integrations

### Ingest → Alarm Engine
The ingest pipeline (`processNormalised`) directly calls `evaluateAlarmRules()` after writing telemetry. This is a synchronous in-process call — alarm evaluation is part of the ingest transaction.

### Ingest → Expression Engine
After updating dynamic attributes, `evaluateRuntimeAttributes()` is called for the affected asset. It reads all numeric attribute values and re-evaluates all `runtime`-type attribute expressions using `expr-eval`.

### Alarm Engine → WebSocket Broadcaster
After evaluating rules, alarm events are broadcast via `broadcast("alarm", {...})`. The WebSocket broadcast iterates all open connections synchronously.

### MQTT Service → Ingest Pipeline
The MQTT subscriber service (`apps/api/src/modules/brokers/mqtt.service.ts`) calls `processNormalised()` directly after receiving and mapping a message. Up to 4 messages per broker run concurrently.

### Pull Connectors → Ingest Pipeline
`apps/api/src/modules/integration/connectors.service.ts` polls enabled connectors (`rest`, `sql` via read-only PostgreSQL transaction, and `modbus` TCP; `opcua` config is stored only) and feeds records through `processNormalised()`.

### Integration Outbox → Destinations
Business events (`alarm.*`, `asset.*`, `connector.error`) are written to `integration_events` via `emitLater()` (`apps/api/src/modules/integration/events.ts`) so outbox writes never fail ingest or asset edits.

---

## External Integrations

### MQTT Broker Integration

```mermaid
sequenceDiagram
    participant Broker as MQTT Broker (external)
    participant Sub as MQTT Subscriber
    participant DB as brokers table
    participant Ingest as Ingest Pipeline

    Note over Sub: Server startup
    Sub->>DB: SELECT brokers WHERE type='mqtt'
    loop Each broker config
        Sub->>Broker: CONNECT (host, port, clientId, username, password)
        Broker-->>Sub: CONNACK
        Sub->>Broker: SUBSCRIBE to mqttTopic
    end

    Broker->>Sub: PUBLISH message
    Sub->>Sub: Apply mappingRules (field renames on data object)
    Sub->>Ingest: processNormalised(normalised payload)
```

**Broker types supported:** `mqtt`, `rest`, `azure`  
**MQTT protocol:** MQTT 5 (via `mqtt` npm package v5)  
**Reconnect:** Automatic via mqtt package built-in reconnect logic

**Mapping Rules:**
```json
[
  { "from": "temp", "to": "temperature" },
  { "from": "rh", "to": "humidity" }
]
```
Applied to the `data` object of the payload before normalisation.

---

### REST Device Integration

Any HTTP client can push telemetry:

```bash
curl -X POST https://your-domain/api/ingest/payload \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <clientSecret>" \
  -d '{
    "deviceId": "sensor-001",
    "timestamp": "2025-01-14T10:00:00Z",
    "data": { "temperature": 25.3, "humidity": 62.1 }
  }'
```

Scope required: `ingest:write` (or empty scopes = super-key)

---

### Alarm Webhooks & Destinations Integration

When an alarm rule with `webhookEnabled: true` triggers or clears, or when domain events are routed to **Destinations**, the platform supports two outbound patterns (all outbound HTTP URLs are SSRF-validated via `checkOutboundUrl` / `safeFetch` in `apps/api/src/core/outbound-url.ts`):

1. **Alarm Rule Webhooks (`apps/api/src/modules/ingest/ingest.routes.ts`)**
   - Payload: `{ event: "triggered" | "cleared", alarmId, ruleName, metric, value, threshold, operator, severity, assetId, assetName, timestamp }`
   - 5 s timeout, fire-and-forget (`void fetch`), no retries.
2. **Destinations (`direct` and `queued` modes)**
   - **Direct mode** (`deliveryMode: "direct"`): sends alarm raised/cleared directly from ingest (6 s timeout, supports Bearer, API Key, Basic, or None auth, plus optional HMAC signing).
   - **Queued mode** (`deliveryMode: "queued"`): queues `destination_deliveries` rows from `integration_events`; `delivery-worker.service.ts` polls every 5 s with a 10 s timeout, retries failed sends at `30 s, 2 min, 10 min, 30 min, 2 h, 6 h`, and parks dead rows after `maxAttempts` (default 6). Supports project filtering and wildcard/group event subscriptions (`*`, `alarm`, `asset`, `connector`, or exact event name).
   - **HMAC Signing** (opt-in via `signatureEnabled`): attaches `X-Nexus-Timestamp` and `X-Nexus-Signature: sha256=HMAC_SHA256(secret, timestamp + "." + rawBody)` (plus `X-Nexus-Event` and `X-Nexus-Delivery` for queued sends).

---

### Integration Guide & Third-Party API (`/api/v1`)

The platform ships a built-in **Integration Guide** (`apps/web/src/modules/integrations/GuideHub.tsx` + `NodeRedDocs.tsx` at `/node-red-docs`) with three tabs:
- **Guide** — payload formats, ingest URLs, and downloadable PDF/Word manuals
- **API v1 reference** — live OpenAPI specification from `GET /api/v1/openapi.json` (`apps/api/src/modules/integration/v1-openapi.ts`)
- **Webhook signatures** — Node.js / Python verification examples and live signature checker (`POST /api/integration/verify-signature`)

**Recommended external / Node-RED usage:**
```
[HTTP Request] → POST /api/ingest/payload (or /api/ingest/e/<token>/payload)
[OAuth Token]  → POST /api/oauth/token (grant_type=client_credentials → nxat_… token)
[V1 API]       → GET /api/v1/assets, /api/v1/assets/:id/telemetry, /api/v1/alarms, /api/v1/events
[Write Ops]    → POST /api/v1/alarms/:id/acknowledge, PUT /api/v1/assets/:id/attributes (with Idempotency-Key)
```

---

## Event Flows

### Real-Time Event Bus (WebSocket)

```mermaid
graph LR
    A[Telemetry Ingest] -->|broadcast| WS[WebSocket Server /api/ws]
    B[Alarm Engine] -->|broadcast| WS
    C[MQTT Subscriber] -->|broadcast| WS
    WS -->|push| D[Dashboard WidgetCards]
    WS -->|push| E[Live Feed Page]
    WS -->|push| F[Notification Bell]
    WS -->|push| G[Broker Status Bar]
```

**Event filtering:** Client-side only. The server broadcasts all events to all connected clients; the client filters by `type` and `assetId` as needed.

---

## API Client Scopes (`apps/api/src/modules/auth/rbac.ts`)

| Scope | Grants Access To |
|-------|------------------|
| `ingest:write` | `POST /api/ingest/*` |
| `read:assets` | `GET /api/export/assets`, `GET /api/v1/assets`, `GET /api/v1/assets/:id` |
| `read:telemetry` | `GET /api/export/telemetry`, `GET /api/v1/assets/:id/telemetry` |
| `read:alarms` | `GET /api/export/alarms`, `GET /api/v1/alarms` |
| `read:alarm-history` | `GET /api/export/alarm-history` |
| `read:alarm-rules` | `GET /api/v1/alarm-rules` |
| `read:events` | `GET /api/v1/events` |
| `write:alarms` | `POST /api/v1/alarms/:id/acknowledge` |
| `write:attributes` | `PUT /api/v1/assets/:id/attributes` |
| `write:maintenance` | `POST /api/v1/assets/:id/maintenance` |
| `*` (super-key) | Full API-key access across scoped routes |

> **Notes:**
> - Scope, project, asset allowlist (`allowed_asset_ids`), IP allowlist, row/range caps (`max_rows`, `max_range_days`), and `sandbox` dry-run mode are enforced by `apiKeyAuth()` (`apps/api/src/core/middleware/apiKeyAuth.ts`) across `/api/ingest/*`, `/api/export/*`, and `/api/v1/*`.
> - Empty scope arrays (`[]`) still act as legacy full access unless `API_KEY_EMPTY_SCOPES_DENY=true` is set.
> - See [Integration Hub Feature Map](../features/integration-hub.md) for the complete module inventory.
