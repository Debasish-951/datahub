---
name: ingest-alarms
description: >-
  Use when inspecting, debugging, or modifying HTTP telemetry ingest, payload
  normalization, runtime attribute expressions, alarm rules, active/historical
  alarms, alarm webhooks, or CSV replay scripts in Nexus-IoT.
---

# Telemetry Ingest & Alarms Module Skill

Follow this scoped workflow to save context tokens and protect the hot ingest path.

## 1. Context Loading Rule

1. Read [docs/features/ingest-alarms.md](../../../docs/features/ingest-alarms.md) first.
2. Open **only** `apps/api/src/modules/ingest/`, `apps/api/src/modules/alarms/`, `apps/web/src/modules/alarms/`, `tools/python/`, or `packages/db/src/schema/{telemetry,alarms,alarm_rules,seen_devices}.ts`.

## 2. Change Checklist (Preserve Existing Behavior)

- **Clock & ordering guards:** Keep `MAX_CLOCK_AHEAD_MS` rejection (`parseClock`) and the `"timestamp" <= ts` attribute update guard intact.
- **Safe expressions:** Evaluate `"runtime"` expressions strictly through `exprParser` (`allowMemberAccess: false`) in `ingest.routes.ts`; preserve prior values with `quality = "bad"` on error.
- **Alarm state & concurrency:** Keep `alarms_one_open_per_rule_asset` conflict handling, `maintenanceMode` suppression, `invalidateAlarmRuleCache()`, `forgetRuleDelays()`, and `closeOpenAlarmsForRule()` on rule disable/edit/delete.
- **Atomic ack & outbound safety:** Keep `WHERE status = 'active'` check on acknowledge (`409 alarm_not_active`), keep webhook masking (`WEBHOOK_MASK`), and validate/send rule webhooks via `checkOutboundUrl` / `assertSafeOutboundUrl` + `safeFetch`.
- **Keep ingest non-blocking:** Never let `seen_devices`, WebSocket `broadcast()`, or `emitLater()` throw out of `processNormalised()`.
- **Keep docs synced:** Update `docs/features/ingest-alarms.md` if payload shapes, endpoints, or alarm state rules change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
