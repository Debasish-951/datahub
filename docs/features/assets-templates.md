# Assets, Attributes & Templates

Hierarchical asset tree (`parentId` self-reference where root assets = projects), static/dynamic/metric/runtime attributes, reusable templates, maintenance mode, Excel/CSV import-export, and hierarchy auto-generation.

## File Map (Read These Only)

| Layer | File | Responsibility |
|---|---|---|
| DB Schema | `packages/db/src/schema/{assets,attributes,asset_templates,seen_devices}.ts` | Assets (`identifier` non-unique), attributes (`sortOrder`, `expression`), templates, seen devices |
| API Contract | `packages/api-spec/openapi.yaml` | `/assets*`, `/attributes*`, `/asset-templates*` (run `codegen` after edits) |
| Backend Module | `apps/api/src/modules/assets/{assets,attributes,templates}.routes.ts` | Asset/attr/template CRUD, `maintenance`, `apply-template`, bulk attrs, recursive delete |
| Backend Helpers | `apps/api/src/modules/assets/{seen-devices,asset-subtree}.ts` | `hasSeenDevice()`, `deviceClaimedOutsideScope()`, BFS subtree |
| UI Module | `apps/web/src/modules/assets/{AssetManagement,Assets,AssetDetails,CreateAssetWizard,AssetTemplates,AssetTemplateDetails,HierarchyGenerator}.tsx` | Tree/list views, details + trends, single-step wizard, payload-to-template extractor |
| UI Helpers | `apps/web/src/modules/assets/{assetShared.tsx,templateCsv.ts,xlsxIo.ts}` | `TrendsPanel`, `ExpressionEditor`, `STALE_AFTER_MS`, zero-dep XLSX/CSV parser & exporter |
| Tree UI | `apps/web/src/components/asset-tree/*`, `components/AssetScopePicker.tsx` | Shared tree components (`Assets.tsx` and `Visualization.tsx` both use `TreeNode`/`AssetTree`) |
| Python Tools | `tools/python/{assign_machine_devices,rollup_group_attributes}.py` | Pre-auth helper scripts targeting `localhost:8080/api` (send no session/CSRF headers) |

## Cross-Module Rules & Invariants

1. **Projects Are Root Assets**: There is no separate `projects` table. Root assets (`parentId IS NULL`) define project scope across `project-access.ts`, `Home`, `sites.ts`, and `viz_nodes`. Deleting a root asset on UI triggers `markProjectDeletedHere(id)`.
2. **Device Binding & Sharing**:
   - `identifier` is optional on assets (grouping/parent assets leave it null) and **non-unique** (multiple section assets can share one gateway `deviceId`; ingest partitions metrics by `tagName`/`sourceMetric`).
   - Creating/re-binding an `identifier` requires `hasSeenDevice(devId)` (`seen_devices`) and `!deviceClaimedOutsideScope(req, devId)`. Run `pnpm --filter @workspace/db run remap-children` only for legacy cleanup.
3. **Template Quirks**:
   - `POST /asset-templates` and `PUT /asset-templates/:id` read `deviceId` and `attributeDefinitions` directly from `req.body` (validated against `AttributeDefinitionsSchema` in `core/schemas/common.ts`) because they are not in the generated Orval body schemas.
   - `CreateAssetWizard` automatically applies the parent's `templateId` when adding a child asset.
4. **Shared Tree Components**: Editing `components/asset-tree/AssetTree.tsx` or `TreeNode.tsx` affects both Asset Management (`modules/assets/Assets.tsx`) and Visualization (`modules/visualization/Visualization.tsx`).
5. **Cascade Transaction & Cleanup**: `DELETE /assets/:id` checks `activeHolds()`/`holdOverlaps()` first (`409 hold_conflict`), walks a cycle-safe recursive CTE in a DB transaction to delete subtree `telemetry_rollups_15m`, `telemetry_rollups`, `attributes`, `alarms`, asset-bound `alarm_rules`, closes `alarm_history`, batches raw `telemetry` deletion (`5000` rows/batch via `ctid`) post-commit, then clears `forgetRuleDelays`, `invalidateAlarmRuleCache`, `removeSeenDevice`, `forgetAssetTree`, and emits `"asset.deleted"`.
