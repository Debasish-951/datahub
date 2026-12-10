---
name: plant-twin
description: >-
  Use when inspecting, debugging, or modifying Live Twin, 3D Plant/Asset/Tag
  twins (three.js), Process P&ID twin, 2D Image twin, or Sites Map (/api/sites)
  in Nexus-IoT.
---

# Live Twin & Sites Map Skill

Follow this scoped workflow to save context tokens across the twin editors.

## 1. Context Loading Rule

1. Read [docs/features/plant-twin.md](../../../docs/features/plant-twin.md) first.
2. Open **only** the files for the active twin mode:
   - Schema & Backend: `packages/db/src/schema/plant_twins.ts`, `apps/api/src/modules/twins/`
   - Frontend: `apps/web/src/modules/twins/` (`LiveTwin.tsx`, `plantTwin/*`, `processTwin/*`, `imageTwin/*`, `sitesMap/*`)
   - Tests: `apps/api/src/tests/{p2-security,sites}.test.ts`

## 2. Change Checklist (Preserve Existing Behavior)

- **Twin type build switches:** Respect `FEATURES.plantTwin3d`, `FEATURES.liveTwinTabs`, `FEATURES.liveTwinClassic`, and `LIVE_TWIN_TYPES` (`VITE_LIVE_TWIN_TYPES`).
- **Route ownership & ACL:** Preserve owner / `super_admin` / `company_admin` delete checks and `projectId` scoping on `/api/plant-twins/*` and `/api/sites`.
- **SVG & upload sanitization:** Never bypass `sanitizeSvg` / `sanitizeSvgDocument` in `imageTwin` / `processTwin` or `CHUNKS` (`<= 90_000` chars) scene storage limits.
- **Lazy heavy chunks:** Keep `three.js` and Leaflet widgets lazy-loaded so login/home bundles stay small.
- **Keep docs synced:** Update `docs/features/plant-twin.md` when scene formats, twin modes, or endpoints change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
