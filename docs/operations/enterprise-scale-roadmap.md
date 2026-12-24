# Enterprise Scale, Protocol & Compliance Blueprint (Phases 3–4)

This guide tracks the infrastructure items that require external services,
hardware PLCs, or scheduled database migrations beyond single-node code changes.

## 1. Real External Alert Channels (Email / SMS / WhatsApp)
- Server-backed `notification_groups` and `report_schedules` tables are implemented (`packages/db/src/schema/operations.ts`, `/api/notification-groups`, `/api/report-schedules`).
- Configure SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`) or Teams/Slack webhook URLs (SSRF-checked via `checkOutboundUrl()`).
- Wire `delivery-worker.service.ts` to fan out alarm events to matching `notification_groups` once provider credentials are provisioned.

## 2. OPC-UA & Sparkplug B Connectors (Phase 3 #12)
- Current active Pull Connectors cover HTTP, PostgreSQL SQL, and Modbus TCP (`apps/api/src/modules/integration/connectors.service.ts`), plus MQTT subscriber (`mqtt.service.ts`).
- Recommended path for Siemens / Rockwell / Schneider PLCs:
  1. **Sparkplug B**: decode `spBv1.0/<group_id>/DDATA/<edge_node_id>/<device_id>` protobuf payloads in `mqtt.service.ts` and feed directly into `normalise()` → `processNormalised()`.
  2. **OPC-UA**: add `node-opcua-client` behind a separate worker process that subscribes to configured NodeIds and posts normalized batches to `/api/ingest/e/:token/payload`.

## 3. True Multi-Tenancy (`tenant_id` + PostgreSQL RLS) (Phase 4 #16)
- Currently Nexus-IoT deploys **one PostgreSQL database per company** (documented in `CONTRIBUTING.md`).
- To move to shared SaaS multi-tenancy:
  1. Add `tenant_id uuid NOT NULL` to every table (`assets`, `telemetry`, `telemetry_rollups*`, `alarms`, `users`, `viz_nodes`, `activity_logs`, `uploads`, `api_clients`, `brokers`, `work_orders`, etc.).
  2. Enable PostgreSQL Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) with policy `tenant_id = current_setting('app.tenant_id')::uuid`.
  3. Set `SET LOCAL app.tenant_id = ...` inside every transaction from the verified session/API key.

## 4. Horizontal Scaling / HA (Phase 4 #17)
- Replace in-memory stores with Redis when running >1 API container:
  - `apps/api/src/core/rate-limit-store.ts`: swap in Redis `INCR` + `PEXPIRE` sliding counters.
  - `apps/api/src/core/ws-broadcast.ts`: attach Redis Pub/Sub so WebSocket broadcasts reach all replicas.
  - `apps/api/src/modules/brokers/mqtt.service.ts`: acquire a Redis leader lock (`SET NX PX`) or enable MQTT shared subscriptions (`$share/datahub/<topic>`) so messages are never double-ingested.
  - Hourly retention/rollup jobs: guard with PostgreSQL `pg_try_advisory_lock()`.

## 5. Compliance & Dependency Hygiene (Phase 4 #18)
- Run `scripts/sql/audit-role-hardening.sql` as database owner in production (`F-006`).
- Upgrade `zod` from `3.x` to `4.x` (`F-028`) once `orval.config.ts` and `drizzle-zod` schemas are migrated together.
