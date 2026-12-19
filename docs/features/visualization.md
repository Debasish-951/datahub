# Dashboards, Visualization & Explorer

User-owned Visualization dashboard tree (`viz_nodes`) with share ACLs (`viz_node_shares`), widget editor & 127 expanded Pro/telemetry widgets (see `docs/features/pro-widgets.md`), time-range aggregation, Data Explorer, and legacy dashboard compatibility.

## File Map (Read These Only)

| Layer | File | Responsibility |
|---|---|---|
| DB Schema | `packages/db/src/schema/{viz_nodes,viz_dashboards}.ts` | `vizNodesTable`, `vizNodeSharesTable` (ACL), legacy `vizDashboardsTable` |
| Backend Module | `apps/api/src/modules/visualization/{viz-nodes.routes.ts,viz-dashboards.routes.ts,viz-access.ts,viz-tags.ts}` | Node/share CRUD, 409 `expectedUpdatedAt` conflict check, inherited share/project ACL |
| Telemetry Agg | `apps/api/src/modules/data-ops/{telemetry-aggregate.ts,system.routes.ts}`, `modules/ingest/ingest.routes.ts` | Short-range raw queries + long-range rollup blending (`>= 15m`) |
| UI Pages | `apps/web/src/modules/visualization/{Visualization,DashboardTemplates,DataExplorer,DataExplorerHome,AnalyticsKpi}.tsx` | Workspace + dashboard grid, templates, multi-series explorer, unrouted legacy analytics |
| Dashboard Core | `apps/web/src/modules/visualization/dashboards/{vizStore.ts,vizHierarchy.ts,useDashboards.ts,AssetVizPanel.tsx,DashboardCanvas.tsx,DashboardExplorer.tsx,ShareDashboardDialog.tsx}` | Server persistence + 409 retry handling, legacy `wsviz:*` migration, grid editor |
| Widgets & Data | `apps/web/src/modules/visualization/dashboards/{registry.tsx,WidgetPanel.tsx,WidgetConfigPanel.tsx,useWidgetData.ts,types.ts,layout.ts,timeRange.ts,pro/*,pro/telemetry/*}` | Standard + 127 Pro/telemetry widgets, 3-tab library sidebar, `LIBRARY_HIDDEN_TYPES`, `seriesCache`, `useMetricChoices`, `fetchSeriesRaw` |
| Shared Tree | `apps/web/src/components/asset-tree/*` | Tree UI shared with `modules/assets/Assets.tsx` |
| Feature Doc | `docs/features/pro-widgets.md` | Full catalog & binding modes for the 104 Pro widgets |

## Cross-Module Rules & Invariants

1. **Visualization Owns Its Own Tree (`viz_nodes`)**: Do **not** mirror `assets` into `viz_nodes`. Users create/rename/move dashboard nodes independently; widgets link to assets individually (`assetId` + `tag` via `useMetricChoices`).
2. **Authorization Lives in `viz-access.ts` (Not Just `ROUTE_RULES`)**: Top-level nodes can carry optional `projectId` (`null` = visible in every project). Non-owners see only nodes they own or inherit via `viz_node_shares` (granted by `super_admin` / `company_admin`). Route guards verify permissions inside `viz-nodes.routes.ts`.
3. **Optimistic Concurrency**: Saving a dashboard sends `expectedUpdatedAt`; concurrent edits return HTTP `409` (`VizConflictError` in `vizStore.ts`). Explicit Save (`saveNow`) updates widgets rather than noisy audit-logged autosaves.
4. **Telemetry Query Split & Caching (`useWidgetData.ts`)**: Short ranges (`<= 120` min without custom granularity/aggregation) fetch `/api/telemetry/:assetId?limit=500&compact=1` (returning `{ timestamp, value }` only); longer/bucketed ranges call `/api/system/aggregate` (which reads `telemetry_rollups_15m` and `telemetry_rollups`). Remember `projectScopeGuard` rejects `/system/aggregate` calls without an `assetId`. `fetchSeriesRaw()` shares a bounded (`300` entries), per-user (`onUserReset`-cleared) in-flight & short-TTL cache (`seriesCache`) quantized to TTL buckets so sibling widgets share one request; `sameSeries()` performs a direct O(n) equality check instead of `JSON.stringify()`.
5. **Widget Library Deduplication & 3-Tab UX**: `LIBRARY_HIDDEN_TYPES` in `registry.tsx` hides 9 superseded legacy types (`line`, `bar`, `stackarea`, `donut`, `gauge`, `thermometer`, `tank`, `table`, `sitemap`) from `WIDGET_CATEGORIES` / the Add Widget sidebar when `FEATURES.proWidgets` is enabled, while keeping them registered so saved dashboards render unchanged (`WidgetConfigPanel.tsx` marks them `(legacy)` if edited). `WidgetPanel.tsx` groups widgets into `Essentials`, `Industry`, and `All` tabs with collapsible categories.
6. **Legacy `viz_dashboards`**: `GET /api/viz-dashboards` stays read-only (`id`, `name` only) solely because `modules/auth/Users.tsx` Access Control still reads it. Pro widgets are gated by `FEATURES.proWidgets` (`VITE_DISABLE_PRO_WIDGETS=true`).
7. **Large-File Caution**: `registry.tsx` (`~1,215` lines) and unrouted `AnalyticsKpi.tsx` (`2,770` lines) are large — keep new widget implementations inside `modules/visualization/dashboards/pro/*`.
