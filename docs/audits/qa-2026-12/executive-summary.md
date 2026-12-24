# Executive Summary — Nexus-IoT / DataHub QA & Security Audit

**Audit Date:** 2026-12-24  
**Mode:** Read-only (no application source code modified; reports written to `/qa-audit/`)  
**Standards Applied:** OWASP Top 10, OWASP API Security Top 10, OWASP ASVS, OWASP IoT Top 10, ETSI EN 303 645, ISO/IEC 25010  
**Release Verdict (`Validation.txt`):** **No-Go (for multi-tenant / high-rate production)**  
**Production Readiness (`Prompt.txt`):** **NOT READY – CRITICAL REMEDIATION REQUIRED**

---

## 1. Overall Application Health

Nexus-IoT / DataHub is a thoughtfully engineered full-stack Industrial IoT platform (**React 19 + Vite**, **Node.js / Express 5**, **PostgreSQL / Drizzle ORM**) with strong security foundations (deny-by-default RBAC, timing-safe session-bound CSRF, `scrypt` hashing, hardened `expr-eval-fork`, AES-256-GCM AAD-bound secrets, CSV formula neutralization, and 145/145 passing API unit/regression tests).

However, **multi-tenant production release is currently blocked** by **2 Critical** and **19 High** findings discovered across MQTT ingest, data-ops/backups, telemetry integrity, alarm semantics, TimescaleDB compatibility, and security hygiene.

---

## 2. Top Critical & High Risks

| Priority | IDs | Summary |
|---|---|---|
| **P0 — Critical** | `QA-CRIT-01`, `QA-CRIT-02` | **MQTT `scope = null` cross-project spoofing** (any broker topic can write telemetry & trigger alarms in any project) and **MQTT PUBACK on transient DB errors** (permanent silent data loss during DB restarts). |
| **P0 — Multi-Tenant Isolation** | `QA-HIGH-01`, `QA-HIGH-02`, `QA-HIGH-03`, `QA-HIGH-04`, `QA-HIGH-05` | Non-unique `assets.identifier` fan-out across projects; `body.assetId` hint bypassing `deviceId` binding; post-`LIMIT` alarm filtering hiding active alerts; `GET /system/projects` enumerating other projects; `OR project_id = $2` leaking reparented asset history + stale `project-root.ts` cache. |
| **P0 — Data Integrity & Safeguards** | `QA-HIGH-06`, `QA-HIGH-07`, `QA-HIGH-08`, `QA-HIGH-09`, `QA-HIGH-10`, `QA-HIGH-11`, `QA-HIGH-12` | No telemetry dedup key (QoS 1/retry duplicates); keyset microsecond truncation in ZIP backups; `archiveDay()` unhandled stream errors/truncated promotion; `restoreArchive()` leaked legal holds; two-person approval bypass when rollups disabled/lagging; legal hold TOCTOU races; `executeRangeDelete` erasing pruned summaries. |
| **P1 — Reliability / Alarms / Ops** | `QA-HIGH-13`..`QA-HIGH-19` | Pull connectors bypassing `parseClock()` & advancing SQL watermark on failed writes; unimplemented `deviation`/`heartbeat`/`rocWindow`/`scanRate`/escalation; out-of-order alarm race & in-memory timers; `partition-telemetry --rollback` 24h window data loss & trigger locks; TimescaleDB breaking `drizzle.config.ts`/`telemetrySize()`/batch deletes; `DB_POOL_MAX=10` & uncached full scans/OOM exports; expired/over-broad `audit-allowlist.json` (`zod`). |

---

## 3. Baseline Checks Executed (REPRODUCED)

| Check | Result | Notes |
|---|---|---|
| `pnpm --filter @workspace/api-server run test` | **PASS (145/145, 0 fail)** | Duration 1.27 s; placeholder DB URL (no live Postgres). |
| `node scripts/scan-secrets.mjs` | **FAIL (exit 1)** | 15 placeholder DB URL hits in tests (`audit-remediation.test.ts`, `audit-round2.test.ts`) and UI placeholders (`ConnectionsHub.tsx:221`, `DataCollectorPanel.tsx:214`). No real credentials observed. |
| `node scripts/audit-ci.mjs --report` | **OFFLINE (0 advisories)** | Sandbox has no outbound internet access; live npm registry CVE scan remains **untested**. `audit-allowlist.json` entry `GHSA-mrhx-c7xc-m3w5` expired `2026-12-10` (14 days overdue). |

---

## 4. Scorecard (out of 10)

| Quality Attribute | Score | Rationale |
|---|---|---|
| **Functionality** | **6.5 / 10** | Rich end-to-end feature set (assets, twins, dashboards, AI advisor, data-ops, exports), but `heartbeat`/`deviation`/`rocWindow`/escalation rules are saved as enabled without executing, and `/export/*` refuses human sessions despite RBAC comments. |
| **Reliability** | **5.0 / 10** | Good deadlock retries and persistent MQTT sessions, but MQTT PUBACKs DB errors (data loss), SQL watermark advances past failed writes, alarm delay timers are in-memory, `archiveDay()` lacks `pipeline()`/`fsync`, and `partition-telemetry --rollback` drops data older than 24 h. |
| **Performance** | **5.5 / 10** | Loose index scan for metrics and 15m/1h rollups are strong, but `DB_POOL_MAX=10` is uncoordinated, API-key ingest & nested payloads scan `assets`, batch loops run sequentially, `project-backup.service.ts` buffers up to 1M rows in RAM with `deflateRawSync`, and `/export/assets` & `/telemetry/:id/export` buffer full datasets. |
| **Security** | **6.0 / 10** | Strong auth/CSRF/scrypt/RBAC/AST-guard baseline, pulled down by Critical MQTT `scope = null`, cross-project asset reparenting & `GET /system/projects` leakage, DNS-rebinding TOCTOU in `safeFetch`/MQTT, `isSafeImageUrl` backslash bypass, `users.routes.ts` missing `restrictProjects` on reads, lockout race, and expired/over-broad `audit-allowlist.json`. |
| **Usability** | **6.5 / 10** | Clean white-label UI and clear Data Management layout, but blocked pinch-to-zoom (`maximum-scale=1`), non-responsive sidebar on `< 768px`, missing `aria-expanded`/skip link, inconsistent credential navigation hints, and `viewer`/`operator` seeing plant-wide Governance → Data Management. |
| **Maintainability** | **7.0 / 10** | Clean monorepo (`apps/`, `packages/`), strict TS, 145 passing regression tests, good documentation. Docked for missing `0003_snapshot.json` Drizzle snapshot, TimescaleDB/Drizzle mismatch, and minor validation parity drift between `apps/web/src/lib/validation.ts` and `apps/api/src/core/validation.ts`. |

---

## 5. Architecture & Data Flow Map (Verified from Code)

```text
Edge Devices / Node-RED / MQTT Brokers / Pull Connectors
  │
  ├── HTTP: POST /api/ingest/{payload,batch,k/:clientId/*,e/:token/*}
  │     app.ts: ingestRejectionRecorder → floodGuard → json(1mb) → requestGuard
  │           → attachPrincipal → attachApiClient → stripForgedActorHeaders
  │           → csrfGuard → authorize → projectScopeGuard → apiRateLimit
  │           → ingest.routes.ts: normalise() → deepFlatten() → processNormalised()
  │
  ├── MQTT: mqtt.service.ts (QoS 1, clean:false, scope=null [CRIT-01])
  │     → processNormalised() [acks on DB errors — CRIT-02]
  │
  └── Pull: connectors.service.ts (PG/Modbus/REST)
        → processNormalised() [bypasses parseClock — HIGH-13]

processNormalised()
  → resolveProjectId() (30s cached parent map)
  → INSERT INTO telemetry (no dedup key — HIGH-06)
  → writeAttributeValues() (deadlock-retried, ts-guarded)
  → evaluateRuntimeAttributes() (no ts guard — MED-09)
  → evaluateAlarmRules() (threshold + RoC only — HIGH-14)
  → ws-broadcast.ts (telemetry / alarm)
  → fireWebhook() (no retry) / destinations outbox

Background / Ops (PostgreSQL)
  → rollups.service.ts (15m + 1h summaries)
  → archive.service.ts (daily UTC .jsonl.gz)
  → system.routes.ts (hourly retention pruning + holds)
  → project-backup.service.ts (ZIP export) / scripts/ops/{nexus-backup,export-project}.sh
  → React 19 UI (apps/web) via TanStack Query + WebSocket
```

---

## 6. Fix Roadmap

- **P0 — Immediately (Before any multi-tenant / production deployment):**
  1. Add `projectId` to `brokersTable` & enforce scope in `mqtt.service.ts` (`QA-CRIT-01`).
  2. Retry/pause/DLQ transient DB errors in `mqtt.service.ts` instead of PUBACKing (`QA-CRIT-02`).
  3. Fix `assetId` hint validation & non-unique `identifier` cross-project fan-out (`QA-HIGH-01`, `QA-HIGH-02`).
  4. Apply SQL-level project scoping before `LIMIT` on alarms/rules/history (`QA-HIGH-03`).
  5. Filter `GET /system/projects` by `assetScope(req)` (`QA-HIGH-04`) and fix reparenting leakage + `invalidateProjectRootCache()` (`QA-HIGH-05`).
  6. Fail closed on two-person retention approval when rollups disabled/incomplete (`QA-HIGH-10`) and re-check legal holds inside delete/drop loops (`QA-HIGH-11`).
  7. Fix `audit-allowlist.json` expiry/OR-matching (`QA-HIGH-19`) and `scan-secrets.mjs` CI false positives (`QA-MED-23`).

- **P1 — Before Production Release:**
  - Fix keyset microsecond cursor (`QA-HIGH-07`), streaming `ZipWriter` + abort cancellation (`QA-HIGH-18`), `archiveDay()` `pipeline()`/`fsync` (`QA-HIGH-08`), `restoreArchive()` hold cleanup (`QA-HIGH-09`), `executeRangeDelete` pruned-summary guard (`QA-HIGH-12`), telemetry dedup key (`QA-HIGH-06`), pull connector `parseClock()` + watermark safety (`QA-HIGH-13`), unsupported alarm types (`QA-HIGH-14`), concurrent out-of-order alarm guard (`QA-HIGH-15`), `partition-telemetry --rollback` safety (`QA-HIGH-16`), and TimescaleDB/Drizzle integration (`QA-HIGH-17`).
  - Fix `isSafeImageUrl` backslash bypass (`QA-MED-01`), `safeFetch`/MQTT DNS-rebinding pinning (`QA-MED-02`), `GET /users*` `restrictProjects` check (`QA-MED-03`), `registerFailedLogin` race (`QA-MED-04`), and `ensureFuturePartitions()` alerting (`QA-MED-16`).

- **P2 / P3 — Hardening & Enhancements (Next Releases):**
  - Shared asset-tree cache, batched ingest loops, `DB_POOL_MAX`/PgBouncer sizing, streaming CSV exports, `0003_snapshot.json` generation, `nexus-backup.sh` & `export-project.sh` hardening, multi-replica advisory locks, validation parity, mobile drawer & WCAG a11y fixes, and PO UX polish.

---

## 7. Untested Areas (Honest Gaps)
- Live PostgreSQL / TimescaleDB runtime migration, backfill, `partition-telemetry`, compression, and `EXPLAIN ANALYZE` query plans (no Postgres binary/live DB accessible from sandbox).
- Live MQTT broker TLS/mTLS, QoS 1 reconnect storm, and broker restart tests.
- Online npm registry vulnerability scan (`audit-ci.mjs` ran offline with no network).
- Load / spike / soak benchmarks (`k6` / replay) against target VM hardware.
- Browser end-to-end rendering, mobile viewports, and screen-reader testing (Chrome DevTools remote debugging unavailable; user runs Brave).
- Multi-replica horizontal scaling & rolling upgrade behavior.
