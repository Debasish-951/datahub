# Security & Reliability Baseline Ledger

This document tracks **verified remediations**, **automated regression tests**, and **accepted architectural trade-offs** so future `Prompt.txt` audits focus only on genuinely new code or regressions instead of re-reporting closed items.

## Automated Regression Test Coverage

Run anytime with:
```bash
pnpm --filter @workspace/api-server run test
```

| Test File | What It Permanently Guards |
|---|---|
| `apps/api/src/tests/audit-fixes.test.ts` | Round 1 auth/session/CSRF/token hardening |
| `apps/api/src/tests/audit-remediation.test.ts` | `engineer` `*` scope ban, `approve_data_changes` gating, SQL `?host=`/`?hostaddr=` blocking, secret encryption |
| `apps/api/src/tests/p2-security.test.ts` | P2 security guards |
| `apps/api/src/tests/audit-round2.test.ts` | Round 2 SQL local file-read blocking (`sslkey`/`sslcert`/`sslrootcert`/`passfile`/`service`/`options`), numeric IPv4/IPv6 CIDR & hex IPv4-mapped SSRF blocking, `assertSelectOnly` comment/dollar-quote/PG function blocks, RBAC write/delete protection on operations routes, Drizzle `inArray()` check (no `ANY(${arr}::uuid[])`), MCP fail-closed `MCP_ALLOWED_PROJECTS`, frontend iframe/permission/`isSafeImageUrl`/`hasOwnProperty` invariants |

## Fixed in Round 2 (Dec 2026)

1. **CRITICAL — SQL connector local file read:** `parseSqlConnection()` allowlists only safe params (`sslmode`, `application_name`, `connect_timeout`, `client_encoding`) and passes explicit `PgPool` config fields (no raw `connectionString`).
2. **CRITICAL — Cross-project IDOR & broken `ANY(${arr}::uuid[])` SQL:** `operations.routes.ts` enforces `assetScope(req)` across all GET/POST/PUT/DELETE routes and uses Drizzle `inArray()`.
3. **CRITICAL — MCP project-scope bypass & fail-open startup:** `apps/api/src/mcp/server.ts` fails fast on invalid `MCP_ALLOWED_PROJECTS`, expands full recursive `assetSubtree`, enforces scope across all 4 tools, serializes requests, and sets `statement_timeout = 8000`.
4. **HIGH — RBAC write/delete bypass via simple modules:** `authorize.ts` requires explicit `manage_assets` / `manage_alarms` permissions on `shift-notes`, `work-orders`, and `report-schedules` mutations.
5. **HIGH — SSRF / DNS rebinding / TCP tarpit / error leakage:** `assertConnectorHost()` performs numeric IPv4/IPv6 CIDR checks and returns resolved IP for pinning; `POST /integration/connectors/probe` enforces 5s wall-clock deadline, per-user rate/concurrency limits (`15/min`, `2` concurrent), 2 MB REST cap, Modbus header/deadline checks, atomic `jsonb_set` watermark update, `runningIds` lock, and sanitized errors.
6. **Edge tools:** Both `tools/node-red-contrib-datahub/datahub-ingest.js` and `tools/edge/store-and-forward.mjs` use atomic temp+`fsync`+rename writes, private `0o600`/`0o700` dirs with symlink rejection, 25 MB spool caps, corrupt/poisoned record handling, `AbortSignal`/close cleanup, `res.body.cancel()`, backoff+jitter, and log token redaction.
7. **Frontend stability & safety:** `DataCollectorPanel.tsx` (URL validation, same-origin iframe block, `referrerPolicy="no-referrer"`, race guard, input validation), `AutoBuildDialog.tsx` + `useWidgetData.ts` (live metric filtering, clear stale `metricChoices`, alarm permission gate, partial-build invalidation), `Brokers.tsx` (token masking with Reveal, `api_clients` gate, delete confirm + `onError`, `copyToClipboard`, disabled `type` on edit), `TagTwinView.tsx` (twin-switch race fix), `FloorPlan` (`isSafeImageUrl`), `pro/index.tsx` (`hasOwnProperty` renderer lookup).
8. **Operations DB schema & migration:** `packages/db/src/schema/operations.ts` includes `CHECK` constraints, composite/lookup indexes, inferred types, and a matching Drizzle migration under `packages/db/migrations/`.
9. **Graceful shutdown:** `apps/api/src/index.ts` clears/unrefs the pruning timer and drains MQTT + request logs before `pool.end()`.

## Accepted / Intentional Design Choices (Do Not Re-Flag as Bugs)

- **Cross-origin Node-RED iframe (`allow-scripts allow-same-origin`):** Only allowed when `VITE_FLOW_BUILDER_URL` is a **different origin** from the app; same-origin URLs are explicitly rejected in code. Flow Builder is hidden by default (`FEATURES.flowBuilder`).
- **Private LAN IPs in pull connectors & probe:** Intentional — plant PLCs/historians live on RFC1918 LANs. Loopback, unspecified, link-local/cloud metadata (`169.254.0.0/16`), and NAT64 are always blocked.
- **Browser `localStorage` usage:** Stores only UI preferences, theme/language, last project ID, dashboard clipboard/templates, and local notification groups — no tokens, passwords, or API keys.
- **Static `<ChartStyle>` `dangerouslySetInnerHTML`:** Internal shadcn chart primitive (`apps/web/src/components/ui/chart.tsx`); receives developer-defined chart configs, not raw user HTML.
- **Single-click HTTP ingest token URLs (`/api/ingest/e/<token>/payload`):** Masked by default on `/brokers` with Reveal toggle; scoped strictly to `ingest:write`.
