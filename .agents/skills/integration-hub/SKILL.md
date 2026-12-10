---
name: integration-hub
description: >-
  Use when inspecting, debugging, or modifying Integration Hub, API Clients,
  OAuth /api/oauth/token, third-party /api/v1 routes, /api/export/*, outbound
  Destinations, delivery-worker retries, or Pull Connectors in Nexus-IoT.
---

# Integration Hub & Third-Party API Skill

Follow this scoped workflow to save context tokens and keep integrations additive.

## 1. Context Loading Rule

1. Read [docs/features/integration-hub.md](../../../docs/features/integration-hub.md) first.
2. Open **only** the relevant integration files:
   - Backend: `apps/api/src/modules/integration/`, `apps/api/src/core/{outbound-url,secret-box}.ts`, `packages/db/src/schema/{api_clients,destinations,integrations}.ts`
   - Frontend: `apps/web/src/modules/integrations/` (includes `NodeRedDocs.tsx` and `docs/`)
   - Tests: `apps/api/src/tests/{integration-hub,export-scope,p2-data}.test.ts`

## 2. Change Checklist (Preserve Existing Behavior)

- **Additive rule:** Keep classic tabs (`ApiClients`, `Destinations`, `IntegrationHub`), `direct` destinations, and `/ingest/*` & `/export/*` behavior intact (`FEATURES.classicIntegrationHub`).
- **`/api/v1` contract:** `/api/v1` specs live in `apps/api/src/modules/integration/v1-openapi.ts` (NOT `openapi.yaml`); preserve `machineOnly`, `reach()`, `Idempotency-Key`, and `sandbox` dry-run responses.
- **Security & SSRF:** Encrypt secrets with `secret-box.ts`, validate outbound URLs via `checkOutboundUrl` / `safeFetch` (and `assertConnectorHost` for SQL/Modbus connectors), enforce `ungrantableScopes`, and preserve HMAC `X-Nexus-Signature` format.
- **Outbox safety:** Use `emitLater()` (`apps/api/src/modules/integration/events.ts`) so outbox issues never break ingest or asset writes.
- **Keep docs synced:** Update `docs/features/integration-hub.md` when routes, connector types, or event types change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
