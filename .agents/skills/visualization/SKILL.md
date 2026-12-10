---
name: visualization
description: >-
  Use when inspecting, debugging, or modifying Visualization dashboards,
  viz_nodes/viz_node_shares, standard or Pro widgets, Data Explorer, or
  Dashboard Templates in Nexus-IoT.
---

# Visualization & Dashboards Module Skill

Follow this scoped workflow to save context tokens and keep dashboard contracts intact.

## 1. Context Loading Rule

1. Read [docs/features/visualization.md](../../../docs/features/visualization.md) (and [docs/features/pro-widgets.md](../../../docs/features/pro-widgets.md) when touching Pro widgets) first.
2. Open **only** `apps/api/src/modules/visualization/` or `apps/web/src/modules/visualization/` (`dashboards/*`). Do **not** scan `AnalyticsKpi.tsx` (`2,770` lines, unrouted legacy) unless explicitly working on legacy code.

## 2. Change Checklist (Preserve Existing Behavior)

- **No asset mirroring:** Keep `viz_nodes` as its own user-created hierarchy; never mirror `assets` into `viz_nodes`.
- **Dashboard ACL & locking:** Preserve `modules/visualization/viz-access.ts` permission checks, `projectId` inheritance, and HTTP `409` optimistic concurrency (`expectedUpdatedAt` / `VizConflictError`).
- **Telemetry query threshold:** Remember short queries fetch `/api/telemetry/:id` while `> 120` min or bucketed queries use `/api/system/aggregate` (which requires `assetId` for project-restricted users).
- **Adding Pro widgets:** Add new widgets under `apps/web/src/modules/visualization/dashboards/pro/` (`defs.ts` / `equip/defs.ts`), respecting `FEATURES.proWidgets` rather than growing `registry.tsx`.
- **Keep docs synced:** Update `docs/features/visualization.md` or `docs/features/pro-widgets.md` when widget categories, routes, or storage rules change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
