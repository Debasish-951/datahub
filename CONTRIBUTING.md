# Contributing & Developer Guide

Developer setup, workspace commands, architecture conventions, and maintenance guidance for this repository.

## What this is

Integrated Suite — industrial IoT data acquisition + analytics platform. Ingests sensor telemetry (HTTP/MQTT/Azure IoT), evaluates alarm rules in real time, serves a configurable React dashboard. pnpm monorepo, self-hosted on a single Linux VM (nginx serves the built SPA and proxies `/api`; see `docs/operations/vm-deployment-checklist.md`).

## Commands

Run from repo root (`Nexus-IoT/`). All packages are named `@workspace/*`.

```bash
pnpm install                                    # native binaries resolved per-OS
pnpm run typecheck                              # libs (tsc --build) + artifacts; run before any PR
pnpm run build                                  # typecheck + recursive build

# Database (PostgreSQL via Drizzle) — needs .env at repo root with DATABASE_URL
pnpm --filter @workspace/db run push            # apply schema (push, NOT migrations)
pnpm --filter @workspace/db run push-force      # push with --force (destructive)
pnpm --filter @workspace/db run seed            # REQUIRED before UI is usable — see below

# Run services (separate terminals)
pnpm --filter @workspace/api-server run dev     # API  → http://localhost:8080/api
pnpm --filter @workspace/iot-platform run dev   # UI   → http://localhost:5173 (proxies /api → 8080)

# Regenerate API client/schemas after ANY OpenAPI spec change
pnpm --filter @workspace/api-spec run codegen
```

`typecheck` is the main gate. The API also has regression tests on Node's built-in runner (no database needed): `pnpm --filter @workspace/api-server run test`; CI runs both. To typecheck one package: `pnpm --filter @workspace/<name> run typecheck`.

Note: `api-server`'s `dev` does a full esbuild rebuild + start (no watch) — re-run it after server-side edits.

**Root `typecheck` can silently no-op.** When the repo path contains parentheses (e.g. an OneDrive path like `...WebSynergies(S) Pte Ltd...`), pnpm's `--filter "./apps/**"` fails to resolve, so `pnpm run typecheck` prints `No projects matched the filters` and exits 0 having only run `tsc --build` over `packages/` — a green result is not evidence `apps/*` compiles. If you see that message, typecheck each app directly instead:

```bash
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/iot-platform run typecheck
pnpm --filter @workspace/mockup-sandbox run typecheck
```

## Why seed is mandatory

There are no default credentials, so an empty database has nobody who can sign in. `seed` (`packages/db/src/seed.ts`, idempotent) creates:

- 3 users in `invited` status with **no password**: `admin` (admin), `jsmith` (engineer), `mwilson` (operator). For each account still without a password it prints a single-use activation link (`<AUTH_PUBLIC_URL>/activate?token=…`, default `http://localhost:5173`, valid `AUTH_ACTIVATION_TTL_HOURS`, default 72). Open a link to set the password; re-running `seed` issues fresh links and revokes the old ones. Legacy cleartext passwords from older seeds are cleared.
- A sample hierarchy with fixed ids: Demo Plant `00000010-0000-0000-0000-000000000001` (identifier `demo-plant-001`, a root asset and therefore a project) → Demo Pump `00000011-0000-0000-0000-000000000001` (identifier `demo-pump-001`).
- 2 alarm rules on Demo Pump: High Temperature (`temperature > 80`) and High Vibration (`vibration > 5`).
- API client `local-dev-client` with a **random** secret that is printed once, together with a sample `curl` ingest command. Only its SHA-256 is stored. If the client already exists the secret is not shown again; rotate it in Integration Hub → API Client.

## Architecture

```
apps/api/                Express 5 REST + WebSocket API (port 8080, path /api) — src/{core,modules,tests}
apps/web/                React 19 + Vite SPA (path /) — src/{components,contexts,hooks,lib,modules}
apps/mockup-sandbox/     UI prototyping sandbox
packages/api-spec/       OpenAPI 3.1 spec (openapi.yaml) + Orval codegen config
packages/api-client-react/ GENERATED TanStack Query hooks + fetch client
packages/api-zod/        GENERATED Zod schemas
packages/db/             Drizzle ORM schema (src/schema/, one file per table) + seed
tools/python/            CSV ingest & device assignment helper scripts
scripts/                 utility/preinstall/CI/ops scripts
docs/                    architecture/api/security/ops docs + concise feature maps (docs/features/)
.agents/skills/          progressive-disclosure module skills pointing to docs/features/
```

**Dependency rule:** `apps/*` are leaf nodes — they never import each other. The codegen chain is `packages/db` → `packages/api-spec` → `packages/api-zod` + `packages/api-client-react`. The API server imports `packages/db` and `packages/api-zod`; the frontend imports `packages/api-client-react`.

**Codegen is the source of truth for the API contract.** Editing a route means editing `packages/api-spec/openapi.yaml` then running codegen. Never hand-edit `src/generated/` files. `packages/api-zod/src/index.ts` must contain ONLY `export * from "./generated/api";` (the codegen script now restores it and formats the output). Orval is pinned to zod 3 output in `orval.config.ts`; change that only together with a zod 4 upgrade.

## Conventions that bite

- **Express 5**: async handlers typed `Promise<void>`; use `res.status(x).json(data); return;` (don't `return res.json(...)`). Wildcard routes use `/{*splat}`.
- **RBAC is enforced on both sides.** The server is authoritative: `core/middleware/authorize.ts` holds a deny-by-default route table (an unmapped route is refused), applied once in `app.ts` alongside session auth, CSRF and API-key auth, with every denial written to `security_events`. The frontend's `RoleGuard`/`UserContext.tsx` (`can(permission)` against `ROLE_PERMISSIONS`) mirrors those rules so the UI is coherent — it is not the control. Adding a route therefore means adding a rule to `ROUTE_RULES`, or it 403s. `AUTH_ENFORCE=false` disables enforcement and is a documented rollback-only escape hatch that logs loudly.
- **Writes need CSRF.** Cookie-authenticated POST/PUT/PATCH/DELETE are rejected without an `x-csrf-token` header. In the frontend use `apiFetch` from `@/lib/auth-api`, never bare `fetch` — the generated API client already handles it.
- **WebSocket** lives at `/api/ws` (same proxy as REST). `broadcast(type, data)` in `core/ws-broadcast.ts` fans out to all clients — no pub/sub.
- **Adding dependencies**: workspace pins `minimumReleaseAge: 1440` (24h) — brand-new package versions are rejected. Shared versions are pinned in the `catalog:` block of `pnpm-workspace.yaml`; prefer `catalog:` references over raw versions.
- **Activity logging**: write operations should call `logActivity(action, category, targetId, targetName, detail, req)` from `modules/audit/activity-log.routes.ts`.

## Ingest pipeline (apps/api `modules/ingest/ingest.routes.ts`)

`normalise(body)` → `processNormalised(n)`: recursively deep-flattens nested objects/arrays inside root, `metrics`, and `data` envelopes (`deepFlatten`), accepts single objects or JSON arrays on the unified `/ingest/payload` endpoint (`/batch` stays as a backwards-compatible alias), writes telemetry, updates dynamic attributes in sorted UUID order with `40P01`/`40001` deadlock retry (`withDeadlockRetry`), evaluates runtime expressions (`expr-eval-fork`, variables auto-populated from numeric attrs on the asset), evaluates alarm rules (threshold + rate-of-change), fires webhooks (fire-and-forget `safeFetch` with 5s timeout). Telemetry is attributed by matching payload `deviceId` to an asset's `identifier` (exact, case-sensitive). Assets in maintenance mode suppress alarm evaluation. `GET /api/telemetry/:assetId/metrics` uses a PostgreSQL `WITH RECURSIVE` loose index scan, and `GET /api/telemetry/:assetId` supports `?compact=1` for chart widgets.

The MQTT subscriber (`modules/brokers/mqtt.service.ts`) and the hourly retention pruner both start non-blocking in `src/index.ts`.

## Visualization owns its own hierarchy

`Visualization.tsx` does **not** mirror the asset tree. It has its own user-created hierarchy stored on the server in `viz_nodes` (via `modules/visualization/dashboards/vizStore.ts` / `useVizHierarchy()`) — assets created in Asset Management don't appear there, and users freely create/rename/delete viz nodes. Each viz node keeps one dashboard in its `widgets` column. Each node has an owner: users see only what they own or were granted in `viz_node_shares` by a Super Admin or Company Admin, and access is inherited by nested nodes (`modules/visualization/viz-access.ts` in the API decides, in the route rather than in `ROUTE_RULES`). Older browsers upload their `wsviz:*` localStorage once via `migrateLocalDashboards`. The link to real assets survives only per-widget: `WidgetConfigPanel` has an asset dropdown plus a metric dropdown (`useMetricChoices(assetId)`) unioning live telemetry tags with asset attributes. `WidgetPanel.tsx` offers a 3-tab library (`Essentials`, `Industry`, `All`) with 127 expanded Pro/telemetry widgets (`pro/telemetry/*`); 9 superseded legacy types stay registered for saved dashboards but are hidden from the sidebar via `LIBRARY_HIDDEN_TYPES`. `useWidgetData.ts` shares an in-flight/short-TTL `seriesCache` and requests `?compact=1` on short ranges. Don't reintroduce asset→viz tree mirroring — the shared `AssetTree`/`TreeNode` components are also used by `Assets.tsx` for the real hierarchy, so changes to those components affect both screens.

## AI Reports

AI Reports (`/api/ai/report`) are built from the database only, never from Visualization or dashboard data: facts computed in code (`modules/ai/ai-report.ts`) are the trusted base, then the model investigates the database through the AI Advisor's read-only tools kept to the report's scope, period and the caller's modules (`modules/ai/ai-report-agent.ts`), then writes. Keep that order and its fallbacks (single call from the facts, then facts only); see `docs/features/ai-report.md`.

## Integration Hub

Additive by design: the original API Client / Destinations / Connections / Guide pages are the first tab of each screen (`modules/integrations/*Hub.tsx`), `/ingest` and `/export` are unchanged, and existing destinations stay in `direct` mode. New: outbox `integration_events` + delivery worker for `queued` destinations (retries, signing), third-party API `/api/v1` + `/api/oauth/token` (contract in `modules/integration/v1-openapi.ts`, NOT `openapi.yaml`), per-client limits/sandbox/grace rotation, request log, pull connectors. Emit business events with `emitLater(type, …)` from `modules/integration/events.ts`; it never throws. See `docs/features/integration-hub.md`.

## Projects and Home

A **project is a root-level asset**, nothing else; don't add a second project table. Home (`modules/home/ProjectsHome.tsx`) lists the projects a user may open. Project Managers see all, Team Leads and Developers only `users.access_overrides.allowedProjects`, and other roles follow their per-user setting (`projectRule` in `modules/auth/rbac.ts`). `modules/auth/project-access.ts` enforces this on the server after `authorize` (direct ids, filtered lists, and a refusal on plant-wide endpoints such as `/dashboard/*`). A top-level Visualization node can carry `project_id`; unassigned nodes show in every project. See `docs/features/project-home.md`.

## Docs

`docs/` is comprehensive and kept current — start at `docs/README.md` before large changes. `docs/architecture/technical-reference.md` has the most detailed per-table / per-route reference. `docs/operations/vm-deployment-checklist.md` is the deployment guide, and `docs/operations/new-company-installation.md` covers giving each company its own installation (the app has no separation between companies inside one database, so never share one). `docs/operations/database-migrations.md` describes the prepared (not yet default) migration workflow. `docs/operations/backup-restore.md` is the backup and restore procedure (database, uploads folder and `SECRETS_ENC_KEY` together). ADRs in `docs/adr/` explain key choices (Express 5, Drizzle, OpenAPI codegen, frontend RBAC, cohosted WebSocket, pnpm monorepo) — note that ADR-004 and ADR-007 are historical records written when the platform ran on a hosted preview environment, and describe behaviour that has since changed.
