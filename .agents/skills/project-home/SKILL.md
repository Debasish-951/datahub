---
name: project-home
description: >-
  Use when inspecting, debugging, or modifying Home / ProjectsHome, HomeOverview
  banded dashboards, legacy Dashboard, or /api/dashboard/* analytics endpoints
  in Nexus-IoT.
---

# Project Home & Dashboard Analytics Skill

Follow this scoped workflow to save context tokens and keep project scoping strict.

## 1. Context Loading Rule

1. Read [docs/features/project-home.md](../../../docs/features/project-home.md) first.
2. Open **only** the home/dashboard files needed:
   - Schema & Backend: `packages/db/src/schema/home_boards.ts`, `apps/api/src/modules/dashboard/`
   - Frontend: `apps/web/src/modules/home/`
   - Tests: `apps/api/src/tests/p2-data.test.ts` (`statusBucketSeconds`)

## 2. Change Checklist (Preserve Existing Behavior)

- **Project scoping:** `/dashboard/*` plant-wide endpoints are blocked for project-restricted users via `PLATFORM_WIDE` in `apps/api/src/modules/auth/project-access.ts`; `ProjectsHome` uses project-scoped asset lists (`useListAssets`).
- **Root-asset project model:** A project is strictly a root asset (`parentId IS NULL`); never add a second `projects` table.
- **Bounded analytics:** Keep `MAX_STATUS_BUCKETS` (`2016`), `OPEN_STATUSES` (`["active", "acknowledged"]`), and `PLANT_TIME_ZONE` boundaries in `dashboard.routes.ts`.
- **Keep docs synced:** Update `docs/features/project-home.md` if Home view selection, endpoints, or `home_boards` status changes.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
