---
name: data-management
description: >-
  Use when inspecting, debugging, or modifying Data Management tabs, telemetry
  rollups (15m/1h), partitioning, retention policies, legal holds, daily archives,
  backups, DB vacuum/health, system alerts, or bad-data deletion approvals in Nexus-IoT.
---

# Data Management, Rollups & Retention Skill

Follow this scoped workflow to save context tokens and protect stored telemetry.

## 1. Context Loading Rule

1. Read [docs/features/data-management.md](../../../docs/features/data-management.md) first.
2. Open **only** the relevant files:
   - Schema & Partitioning: `packages/db/src/schema/{telemetry_rollups,data_retention,data_ops}.ts`, `packages/db/src/partition-telemetry.ts`, `packages/db/drizzle.config.ts`
   - Backend: `apps/api/src/modules/data-ops/`, `apps/api/src/core/{data-settings,plant-time}.ts`, `apps/api/src/modules/ingest/ingest-rejections.service.ts`
   - Ops backup script: `scripts/ops/nexus-backup.sh`
   - Frontend: `apps/web/src/modules/data-management/`
   - Tests: `apps/api/src/tests/{data-management,data-ops,p2-data}.test.ts`

## 2. Change Checklist (Preserve Existing Behavior)

- **Pruning safety limits:** Never allow retention pruning past `min(rawPruneLimit(), archivedUntil())` or across active `data_holds`, or while `job_state` `'telemetry_partitioning'` is `inProgress`.
- **Two-person approval:** Keep `approvalRequired` (`202 pendingApproval`) and the `self_approval` 403 block on `/system/changes/:id/approve`.
- **Rollup invariants:** Keep the `EXCLUDED."rows" >= table."rows"` guard on routine `summarise` upserts (use `force: true` only after explicit range deletion).
- **Partition awareness:** When `public.telemetry` is partitioned (`relkind = 'p'`), keep `drizzle.config.ts` skipping `telemetry.ts` and preserve `ensureFuturePartitions()` / `dropExpiredPartitions()` hold checks.
- **Keep docs synced:** Update `docs/features/data-management.md` if settings, tiers, retention rules, or endpoints change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
