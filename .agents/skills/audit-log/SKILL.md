---
name: audit-log
description: >-
  Use when inspecting, debugging, or modifying the tamper-evident Audit Log,
  hash chain verification/pruning, sensitive audit alerts, audit safety-net
  middleware, CSV/PDF audit export, or ActivityLog UI in Nexus-IoT.
---

# Audit Log Module Skill

Follow this scoped workflow to save context tokens and protect the hash chain.

## 1. Context Loading Rule

1. Read [docs/features/audit-log.md](../../../docs/features/audit-log.md) first.
2. Open **only** the audit files:
   - Schema: `packages/db/src/schema/activity_logs.ts`
   - Backend: `apps/api/src/modules/audit/`, `apps/api/src/core/middleware/audit.ts`
   - Frontend: `apps/web/src/modules/audit/`
   - Tests: `apps/api/src/tests/{audit,audit-fixes}.test.ts`

## 2. Change Checklist (Preserve Existing Behavior)

- **Append-only chain:** Preserve `pg_advisory_xact_lock(727_274_001)` (`CHAIN_LOCK`) and the PostgreSQL `audit_logs_guard()` trigger (`42501` on external `UPDATE`/`DELETE`/`TRUNCATE`).
- **Retention & checkpoints:** Keep `effectiveAuditRetention()` >= `365` days (or `0` forever) and preserve `'audit_checkpoint'` updates when `pruneAuditLog()` removes contiguous oldest rows.
- **Redaction & safety net:** Keep `redactDeep` / `diffFields` masking secret-named fields and preserve `auditSafetyNet` (`markAudited()` skips noisy layout autosaves, `/ingest`, `/auth/`, 401/404/429).
- **Project scope:** Restricted users must only see audit entries touching their `assetIds` without exposing platform-wide `security_events`.
- **Keep docs synced:** Update `docs/features/audit-log.md` if rules, alerts, retention floors, or routes change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
