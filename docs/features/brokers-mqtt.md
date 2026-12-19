# Brokers & MQTT

Manages external broker configs (`brokers`), persistent MQTT ingestion (`mqtt.service.ts`), broker connection timelines (`broker_events`), live header status, and per-client HTTP ingest endpoint helpers.

## File Map (Read These Only)

| Layer | File | Responsibility |
|---|---|---|
| DB Schema | `packages/db/src/schema/brokers.ts` | `brokersTable`, `MappingRule`, `insertBrokerSchema` |
| DB Schema | `packages/db/src/schema/broker_events.ts` | `brokerEventsTable` (append-only status events) |
| API Contract | `packages/api-spec/openapi.yaml` | `/brokers`, `/brokers/{id}`, `/brokers/{id}/history`, `Broker*` schemas |
| Backend Module | `apps/api/src/modules/brokers/brokers.routes.ts` | `GET/POST /brokers`, `PUT/DELETE /brokers/:id`, password redaction & encryption |
| Backend Module | `apps/api/src/modules/brokers/broker-history.routes.ts` | `GET /brokers/:id/history` (newest-first, default limit `100`) |
| Backend Service | `apps/api/src/modules/brokers/mqtt.service.ts` | `startMqttSubscribers`, `stopMqttSubscribers`, `refreshMqttSubscribers`, `InflightGate`, `mqttClientIdFor` |
| UI Module | `apps/web/src/modules/brokers/Brokers.tsx` | `Brokers`, `IngestEndpointPanel`, Add dialog, expandable history |
| UI Header | `apps/web/src/modules/brokers/BrokerStatusBar.tsx` | Global header badge + dropdown (`useWsEvents` `broker_status`) |
| UI Widget | `apps/web/src/modules/brokers/BrokerHistoryTimeline.tsx` | Timeline rendering up to 50 events (`useGetBrokerHistory`) |
| Tests | `apps/api/src/tests/p2-data.test.ts` | Unit tests for `InflightGate` and `mqttClientIdFor` |
| Tests | `apps/api/src/tests/p2-security.test.ts` | AuthZ check on `/brokers/:id` |

## Runtime Flow & Cross-Module Links

1. **CRUD & Credential Encryption (`brokers.routes.ts`)**:
   - Passwords are encrypted at rest with `encryptSecret(..., "brokers.mqttPassword")` (`MQTT_CREDENTIAL_AAD`) and **never returned** (`toClient()` exposes `hasMqttPassword` boolean + `connectionNote`).
   - On `PUT /brokers/:id`, omitted `mqttPassword` preserves the stored ciphertext; empty string or `null` clears it.
   - Every create/update/delete calls `logActivity` (with `diffFields`) and triggers fire-and-forget `refreshMqttSubscribers(broker.id)`.
2. **MQTT Ingestion (`mqtt.service.ts`)**:
   - Started non-blocking at boot in `apps/api/src/index.ts`; stopped on `SIGTERM`/`SIGINT`.
   - Subscribes **only** `type === "mqtt"` brokers with both `endpoint` and `mqttTopic` (`clean: false`, QoS `1`, `reconnectPeriod: 5000`, `connectTimeout: 10000`, client ID via `mqttClientIdFor()`).
   - Decrypts password using exact AAD `"brokers.mqttPassword"`.
   - `InflightGate(MAX_INFLIGHT = process.env.MQTT_MAX_INFLIGHT || 4)` holds `client.handleMessage` `done()` callbacks to backpressure the broker.
   - Validates broker URLs via `validateMqttEndpoint()` (`mqtt`/`mqtts`/`ws`/`wss` + `assertConnectorHost`) on save and before `mqtt.connect()`.
   - Incoming JSON: enforces `1 MB` payload limit and `checkJsonStructure()` from `core/validation.ts`, applies `mappingRules` on `body.data` if `body.data` is an object (ignoring prototype-pollution keys), falls back `body.deviceId = broker.mqttClientId` if missing, delegates to `normalise()` + `processNormalised()` in `modules/ingest/ingest.routes.ts`, increments `brokers.totalRequests`, and logs invalid/empty payloads via `recordIngestRejection({ source: "mqtt", ... })`.
   - Status changes update `brokers.status`, insert into `broker_events`, and broadcast WS `"broker_status"`. `"close"` checks `activeClients.get(broker.id) === client` before writing `"disconnected"`.
3. **RBAC & Scoping**:
   - `core/middleware/authorize.ts` `ROUTE_RULES`: reads require module `"brokers"`; writes/deletes require `permission: "manage_brokers"` + `module: "brokers"`.
   - `modules/auth/project-access.ts` `SHARED_CONFIG`: project-restricted users can `GET /brokers*` but get `403 project_forbidden` on `POST`/`PUT`/`DELETE` (brokers are global across projects).
   - `BrokerStatusBar.tsx` checks `canModule("brokers")` before querying `useListBrokers()` to avoid generating `403` `security_events` on every page load.
4. **Retention**: `modules/data-ops/system.routes.ts` prunes `broker_events` older than `RETENTION_BROKER_EVENTS_DAYS` (default `90`).

## Current Implementation Notes / Known Mismatches

- `azure_iot` and `azure_event_hub` rows are passive metadata only (no consumer connects; `connectionNote` explains to use HTTP ingest).
- `Brokers.tsx` Add dialog lists `http_api` and renders `httpMethod`/`httpAuthHeader`/`httpApiKey` inputs, but `onSubmit` does not send them and `openapi.yaml` `CreateBrokerBody.type` only allows `[mqtt, rest_api, azure_iot, azure_event_hub]`. Active HTTP/SQL/Modbus polling lives in Integration Hub (`/api/integration/connectors`).
- `Brokers.tsx` `IngestEndpointPanel` displays one unified `.../payload` URL per project (the `Single | Batch` toggle was removed because `/payload` accepts flat JSON, nested JSON, and arrays).
- `Brokers.tsx` currently supports Create, Delete, and `IngestEndpointPanel` (`GET /api/api-clients`); editing an existing broker, configuring `mappingRules`, and wiring the `Refresh` button (`Brokers.tsx:353`) are not implemented in the UI yet.
