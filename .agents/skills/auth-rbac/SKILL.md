---
name: auth-rbac
description: >-
  Use when inspecting, debugging, or modifying authentication, sessions,
  passwords, users, Security Center, RBAC ROUTE_RULES, project scoping, or
  CSRF/rate-limiting in Nexus-IoT.
---

# Auth, RBAC & Project Scoping Skill

Follow this scoped workflow to save context tokens and avoid breaking platform security.

## 1. Context Loading Rule

1. Read [docs/features/auth-rbac.md](../../../docs/features/auth-rbac.md) first.
2. Open **only** the mapped files (`apps/api/src/modules/auth/`, `apps/api/src/core/middleware/`, `apps/web/src/modules/auth/`, `contexts/`, `components/{RouteGuard,RoleGuard}.tsx`, `lib/auth-api.ts`). Do **not** scan unrelated feature modules.

## 2. Change Checklist (Preserve Existing Behavior)

- **Route authorization:** Every new or moved `/api/*` route MUST have a matching entry in `ROUTE_RULES` in `apps/api/src/core/middleware/authorize.ts` (specific paths above `:id` paths).
- **Single RBAC catalog:** Update `apps/api/src/modules/auth/rbac.ts`; never hardcode a second role/module permission table in the frontend (`UserContext.tsx` reads `/api/security/rbac-catalog`).
- **Role ranking:** Preserve `refuseIfOutranked` checks so lower roles cannot invite, modify, or escalate users at or above their rank.
- **Project boundaries:** Check `apps/api/src/modules/auth/project-access.ts` (`PLATFORM_WIDE`, `DIRECT_ASSET`, `SHARED_CONFIG`, `FILTERED_LISTS`) when adding routes touching assets, dashboards, or global config.
- **CSRF & auth fetch:** Frontend state mutations must use Orval hooks or `apiFetch` (`apps/web/src/lib/auth-api.ts`), never bare `fetch(...)`.
- **Keep docs synced:** Update `docs/features/auth-rbac.md` if roles, middleware ordering, routes, or invariants change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
