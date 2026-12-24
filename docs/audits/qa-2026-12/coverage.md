# Audit Coverage Matrix — Nexus-IoT / DataHub

**Last Updated:** 2026-12-24  
*(Read-only static audit + offline test execution; no live DB/broker/browser runtime tests executed in this environment.)*

| Module | Static Code Audit | Automated Tests | Live Runtime Test | Status & Notes |
|---|---|---|---|---|
| **Auth, Sessions, Passwords, RBAC, CSRF** | Checked | Checked (`audit-fixes`, `p2-security`) | Untested | Found lockout race, 2× identifier rate-limit budget, `GET /users*` missing `restrictProjects`, dead branch. |
| **Input Validation (`apps/web/src/lib/validation.ts` vs API)** | Checked | Partial (no web unit tests) | Untested | Found `isSafeImageUrl` backslash bypass, parity gaps (`username` min 2 vs 3, email TLD, `CONTROL_CHARS`). |
| **Frontend Entry, Branding & Vite Config** | Checked | Build verified previously | Untested (no Chrome DevTools) | Found `allowedHosts: true` / `0.0.0.0`, unfiltered `branding/` emit, symlink follow, `maximum-scale=1`, mobile sidebar, a11y gaps. |
| **HTTP Telemetry Ingest & Normalization** | Checked | Checked (`ingest` tests) | Untested | Found `assetId` hint bypass, non-unique `identifier` fan-out, no dedup key, dropped `null` readings, sequential batch loops, uncached `assets` scan. |
| **MQTT Brokers & Subscriber** | Checked | Partial | Untested (no live broker) | Found Critical `scope = null` spoofing & PUBACK on DB errors, DNS-rebinding TOCTOU, fixed 5s reconnect, missing TLS cert options. |
| **Alarms, Rules & Lifecycle** | Checked | Partial | Untested | Found post-`LIMIT` filtering, unimplemented `deviation`/`heartbeat`/`rocWindow`/escalation, out-of-order race, in-memory timers, non-atomic ack. |
| **Integration Hub, Exports, Connectors & Delivery Worker** | Checked | Checked (`audit-round2`) | Untested | Found pull connectors bypassing `parseClock()` & advancing watermark on failure, DNS-rebinding in `safeFetch`, missing `SKIP LOCKED`, `/export/*` human-auth mismatch, OOM exports. |
| **Data Ops: Backups, Project ZIP, Archives, Rollups, Partitions, TimescaleDB** | Checked | Checked (`project-backup-zip.test.ts`) | Untested (no live PG/TimescaleDB) | Found `GET /system/projects` leak, reparenting leakage, OOM/sync-zip buffering, microsecond cursor bug, `archiveDay` stream errors, `restoreArchive` hold leak, approval bypass, hold TOCTOU, TimescaleDB/Drizzle drift, `0003_snapshot.json` missing. |
| **Ops Scripts (`nexus-backup.sh`, `export-project.sh`, `scan-secrets.mjs`, `audit-ci.mjs`)** | Checked | `scan-secrets` & `audit-ci` run | Untested (offline / no PG) | `scan-secrets.mjs` exited 1 (15 placeholder hits); `audit-allowlist.json` expired `2026-12-10` & over-broad OR matching; online CVE scan untested. |
| **WebSocket Broadcast** | Checked | Checked (`p2-security`) | Untested | Strong auth/backpressure; minor `broker_status` RBAC omission & pre-check `JSON.stringify`. |
| **AI Advisor / Copilot / AI Reports** | Previously tested (not re-audited deep this pass) | Checked (`ai-report`, `ai-agent`) | Untested | Queue for next focused audit pass. |
| **Visualization Dashboards / Widgets / Auto-Build** | Not deep-audited this pass | Build verified | Untested (browser) | Queue for next focused audit pass. |
| **Live Twin (3D Plant / P&ID / 2D Image / Sites Map)** | Not deep-audited this pass | Sites tests pass | Untested (browser) | Queue for next focused audit pass. |
| **Media Library / Uploads & ClamAV** | Previously tested (`upload-glb`) | Checked | Untested | Check clipboard copy feedback (`MediaLibrary.tsx:183-185`). |
| **Audit Log & Hash Chain** | Not deep-audited this pass | Checked | Untested | Queue for next focused audit pass. |
| **Operations (`shift-notes`, `work-orders`, `report-schedules`)** | Previously tested (`audit-round2`) | Checked | Untested | Queue for live DB CRUD & migration test. |
