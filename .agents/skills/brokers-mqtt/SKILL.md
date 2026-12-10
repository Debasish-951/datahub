---
name: brokers-mqtt
description: >-
  Use when inspecting, debugging, or modifying Brokers, MQTT ingestion
  subscribers, broker status UI, or broker connection history in Nexus-IoT.
---

# Brokers & MQTT Module Skill

Follow this scoped workflow to save context tokens and avoid breaking unrelated modules.

## 1. Context Loading Rule

1. Read [docs/features/brokers-mqtt.md](../../../docs/features/brokers-mqtt.md) first.
2. Open **only** the files listed in its File Map (`apps/api/src/modules/brokers/`, `apps/web/src/modules/brokers/`, `packages/db/src/schema/brokers.ts`, `broker_events.ts`). Do **not** scan unrelated modules unless the change crosses into `modules/ingest/ingest.routes.ts` or `api-clients`.

## 2. Change Checklist (Preserve Existing Behavior)

- **Schema / API shape change:** Update `packages/db/src/schema/brokers.ts` (or `broker_events.ts`) and `packages/api-spec/openapi.yaml`, then run `pnpm --filter @workspace/api-spec run codegen`. Never hand-edit `src/generated/`.
- **Credential security:** Keep `mqttPassword` write-only via `toClient()` (`hasMqttPassword` only) and keep the exact AAD string `"brokers.mqttPassword"` matched between `brokers.routes.ts` and `mqtt.service.ts`.
- **RBAC & project scope:** Keep `/brokers*` mapped in `apps/api/src/core/middleware/authorize.ts` (`ROUTE_RULES`, module `"brokers"`) and listed in `SHARED_CONFIG` in `apps/api/src/modules/auth/project-access.ts`.
- **MQTT runtime safety:** Catch errors inside `mqtt.js` event handlers, preserve the `activeClients.get(broker.id) === client` check on `"close"`, and keep `InflightGate` backpressure active.
- **Header UI safety:** Keep `canModule("brokers")` gating `useListBrokers()` in `apps/web/src/modules/brokers/BrokerStatusBar.tsx`.
- **Audit trail:** Call `logActivity(..., req)` on every broker mutation.
- **Keep docs synced:** Update `docs/features/brokers-mqtt.md` in the same change if files, routes, or invariants change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
