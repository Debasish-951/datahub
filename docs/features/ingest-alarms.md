# Telemetry Ingest & Alarms

Multi-format telemetry ingestion (`/api/ingest/*`), runtime expression evaluation, real-time threshold and rate-of-change alarm engine, alarm acknowledgement/history, webhooks, and CSV replay tooling.

## File Map (Read These Only)

| Layer | File | Responsibility |
|---|---|---|
| DB Schema | `packages/db/src/schema/{telemetry,alarms,alarm_rules,seen_devices}.ts` | Readings table, `alarms_one_open_per_rule_asset` index, `alarm_history`, `alarm_rules` |
| API Contract | `packages/api-spec/openapi.yaml` | `/ingest/*`, `/telemetry/*`, `/alarms*`, `/alarm-rules*`, `/assets/:id/health` |
| Ingest Module | `apps/api/src/modules/ingest/{ingest.routes.ts,ingest-rejections.service.ts}` | `normalise()`, `processNormalised()`, `extractFlatRowRecords()`, expressions, alarm rule evaluation, rejections |
| Alarms Module | `apps/api/src/modules/alarms/{alarms.routes.ts,alarm-rules.routes.ts,alarm-lifecycle.ts}` | List/ack alarms & history, rule CRUD, `maskWebhookUrl()`, `closeOpenAlarmsForRule()` |
| Outbound & Events | `apps/api/src/core/outbound-url.ts`, `modules/integration/{events,sandbox}.ts` | `assertSafeOutboundUrl`/`safeFetch`, `emitLater`, `sandboxIngest` |
| UI Module | `apps/web/src/modules/alarms/{Alarms,AlarmRules,AlarmHistory,IngestSimulator,NotificationGroups}.tsx` | Alarm triage, rule builder, history, dev simulator (`FEATURES.payloadSimulator`), local notif groups |
| UI Hooks/Banners | `apps/web/src/hooks/useOpenAlarms.ts`, `components/{CriticalAlarmBanner,NotificationBell}.tsx` | Global open alarms polling/WS state, critical alert banner |
| Python Tools | `tools/python/{csv_pusher,csv_replay}.py` | CSV ingest tools (`ENDPOINT`/`INGEST_BASE` overrideable to `/api/ingest/e/:token/...`) |
| Tests | `apps/api/src/tests/{p2-data,p3,audit-remediation}.test.ts` | Blank/numeric reading normalization, nested envelope flattening, attribute matching, webhook masking |

## Cross-Module Rules & Invariants

1. **Ingest Auth (`ingestAuth` in `ingest.routes.ts`)**: Accepts authenticated UI session (`req.principal`), URL-token (`/ingest/e/:token/{payload|batch|validate}` set by `attachApiClient`), or `X-API-Key` / Bearer key (`ingest:write` scope). Non-principal `/ingest/k/:clientId/*` enforces `req.apiClient.clientId === req.params.clientId`.
2. **Unified Payload & Nested JSON Flattening**: `/ingest/payload` (`/k/:clientId/payload`, `/e/:token/payload`) accepts flat objects, nested `metrics`/`data` envelopes, multi-machine trees, **and** JSON arrays `[...]` sequentially (`/batch` remains as a backwards-compatible alias). `normalise()` recursively calls `deepFlatten(..., false)` inside `body.metrics` and `body.data` so nested readings (e.g. `vibration.overall_velocity`) populate dotted attributes cleanly.
3. **Never Auto-Create Assets**: Unknown `deviceId` values are recorded in `seen_devices` and return `recordsWritten: 0, assetId: null`. Multi-claimant `deviceId`s partition metrics by `tagName`/`sourceMetric`.
4. **Out-of-Order, Deadlock & Clock Guards**: `parseClock()` drops timestamps `> 5 min` in the future (`MAX_CLOCK_AHEAD_MS = 300_000`) and falls back to server time. `writeAttributeValues()` and `evaluateRuntimeAttributes()` sort attribute UUIDs deterministically before `UPDATE` and retry PostgreSQL `40P01`/`40001` deadlocks up to 3 times (`withDeadlockRetry()`). `writeAttributeValues()` updates attributes only when `"timestamp" IS NULL OR "timestamp" <= ts`. Alarm evaluation ignores stale readings (`ts <= latest.ts`).
5. **Fast Telemetry Read Paths**:
   - `GET /api/telemetry/:assetId/metrics` uses a PostgreSQL `WITH RECURSIVE` loose index scan (skip-scan) over `idx_telemetry_asset_metric_ts (asset_id, metric, timestamp)` with `Cache-Control: private, max-age=15`.
   - `GET /api/telemetry/:assetId` clamps `limit` to `5000` and supports optional `?compact=1` returning `{ timestamp, value }` only for widget charts.
6. **Runtime Formulas**: `"runtime"` attributes evaluate via `expr-eval-fork` (`allowMemberAccess: false`) using current numeric attributes on the asset; failed/non-finite results set `quality = "bad"` and preserve prior value.
7. **Alarm Lifecycle & State**:
   - Rules cache (`RULE_CACHE_TTL_MS = 5_000`) and delay timers (`pendingOn`/`pendingOff`) live in process memory (`invalidateAlarmRuleCache`, `forgetRuleDelays`, `forgetAssetDelays`).
   - Assets with `maintenanceMode = true` skip alarm evaluation.
   - Disabling, deleting, or redefining (`assetId|alarmType|metric|operator|threshold`) a rule calls `closeOpenAlarmsForRule()` so orphaned open alarms don't stay stuck.
   - Only `status === "active"` alarms can be acknowledged (`409 alarm_not_active` otherwise). Alarm auto-clear uses an atomic `UPDATE ... WHERE status IN ('active','acknowledged') RETURNING id`.
   - Rule webhook URLs are masked (`WEBHOOK_MASK`) for callers without `manage_alarms`, masked in `fireWebhook` logs (`maskWebhookUrl`), and SSRF-checked via `checkOutboundUrl`/`safeFetch`.
8. **Current UI Notes**: `NotificationGroups.tsx` and rule recipients in `AlarmRules.tsx` persist in browser `localStorage` (`ws-notification-groups-v1`, `ws-alarm-recipients-v1`), and `email`/`sms`/`whatsapp` rule toggles are gated behind `FEATURES.notificationChannels`.
