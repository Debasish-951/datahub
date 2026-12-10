---
name: assets-templates
description: >-
  Use when inspecting, debugging, or modifying assets, hierarchical asset trees,
  attributes, asset templates, maintenance mode, Excel/CSV template import-export,
  or Hierarchy Generator in Nexus-IoT.
---

# Assets & Templates Module Skill

Follow this scoped workflow to save context tokens and avoid breaking downstream modules.

## 1. Context Loading Rule

1. Read [docs/features/assets-templates.md](../../../docs/features/assets-templates.md) first.
2. Open **only** `apps/api/src/modules/assets/`, `apps/web/src/modules/assets/`, `apps/web/src/components/asset-tree/`, or `packages/db/src/schema/{assets,attributes,asset_templates,seen_devices}.ts`.

## 2. Change Checklist (Preserve Existing Behavior)

- **Root asset = project:** Root assets (`parentId IS NULL`) define project scope across the entire app; never introduce a separate `projects` table.
- **Shared device IDs:** Keep `assets.identifier` optional and non-unique; validate via `hasSeenDevice()` and `deviceClaimedOutsideScope()` when changing bindings.
- **OpenAPI vs raw template fields:** If modifying generated asset/attribute/template schemas, update `packages/api-spec/openapi.yaml` and run `pnpm --filter @workspace/api-spec run codegen`. Note `deviceId` and `attributeDefinitions` on templates are validated manually via `AttributeDefinitionsSchema`.
- **Shared tree components:** Editing `components/asset-tree/AssetTree.tsx` or `TreeNode.tsx` impacts both Asset Management (`modules/assets/Assets.tsx`) and Visualization (`modules/visualization/Visualization.tsx`).
- **Cascade delete cleanup:** Keep `DELETE /assets/:id` wrapped in a single transaction with post-commit cleanup (`forgetRuleDelays`, `invalidateAlarmRuleCache`, `removeSeenDevice`, `forgetAssetTree`, `emitLater`).
- **Keep docs synced:** Update `docs/features/assets-templates.md` if files, routes, or rules change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
