# Auth, RBAC, Users & Project Scoping

Server-authoritative authentication (opaque session cookies + CSRF + API keys), 9-role RBAC (`ROUTE_RULES`), project-subtree isolation (`projectScopeGuard`), user lifecycle, and Security Center.

## File Map (Read These Only)

| Layer | File | Responsibility |
|---|---|---|
| DB Schema | `packages/db/src/schema/{users,sessions,auth_tokens,security_events}.ts` | Users, `accessOverrides`, sessions, activation/reset tokens, security log |
| DB CLIs | `packages/db/src/{bootstrap-owner,set-password,migrate-auth,seed}.ts` | Owner bootstrap, break-glass password CLI, dev seed |
| API App & Core | `apps/api/src/app.ts`, `core/middleware/*`, `core/client-ip.ts`, `core/ws-broadcast.ts` | `/api` security chain, CSRF, rate limits, WS auth |
| Auth Module | `apps/api/src/modules/auth/{auth,users,security}.routes.ts` | Login/logout/MFA/activation/reset, user CRUD, `/security/rbac-catalog` |
| Auth Module | `apps/api/src/modules/auth/{rbac,sessions,password,auth-config,project-access,security-log,ingest-token,public-api-key}.ts` | `ROLE_RANK`, `resolveAccess`, `rbacCatalog`, `scrypt` hashing, `projectScopeGuard` |
| Frontend Core | `apps/web/src/contexts/{UserContext,ProjectContext}.tsx`, `App.tsx`, `components/Layout.tsx` | Session state, `can`/`canModule`/`canAction`, `/p/:projectId` routing |
| Frontend Guards | `apps/web/src/components/{RouteGuard,RoleGuard,UserProfileTopMenu}.tsx` | Route/action guards, forced password change |
| Frontend Auth | `apps/web/src/lib/{auth-api,roleRank,opaqueLocation,routeSlugs,session-events,user-scoped-state}.ts` | `apiFetch` (CSRF + 403), opaque URLs, cross-tab logout |
| Frontend Client | `packages/api-client-react/src/custom-fetch.ts` | Orval fetcher (handles 401 + CSRF) |
| UI Pages | `apps/web/src/modules/auth/{Login,Activate,ResetPassword,ForcePasswordChange,AuthShell,Users,SecurityCenter,Settings}.tsx` | Auth flows, Access Control editor, Security Center |
| Tests | `apps/api/src/tests/{p2-security,p3,export-scope}.test.ts` | RBAC, IP allowlists, login limits, WS origins |

## Cross-Module Rules & Invariants

1. **Middleware Order (`apps/api/src/app.ts`)**: `ingestRejectionRecorder` → `floodGuard` (`1200/60s` IP) → `attachPrincipal` → `attachApiClient` → `stripForgedActorHeaders` → `auditSafetyNet` → `csrfGuard` → `authorize` → `projectScopeGuard` → `apiRateLimit`.
2. **Deny-by-Default (`core/middleware/authorize.ts`)**: Every `/api/*` route MUST match an entry in `ROUTE_RULES` (specific routes above `:id` routes) or Express returns `403`. `AUTH_ENFORCE=false` is rollback-only.
3. **RBAC Single Source of Truth**: `modules/auth/rbac.ts` exports `rbacCatalog()` via `GET /api/security/rbac-catalog`; `UserContext.tsx` reads it instead of duplicating role/module maps.
4. **Role Hierarchy (`ROLE_RANK`)**: `super_admin` (100) > `company_admin` (90) > `admin` (80) > `project_manager` (60) > `team_lead` (50) > `developer`=`engineer` (40) > `operator` (20) > `viewer` (10). Unknown roles default to `viewer`. Users cannot create/modify/promote above or equal to their rank (`refuseIfOutranked`).
5. **CSRF & Fetch Heterogeneity**: Cookie-authenticated writes require `x-csrf-token` matching `_csrf` cookie. Always use Orval hooks (`customFetch`) or `apiFetch` (`auth-api.ts`) for mutations; bare `fetch(...)` lacks CSRF and 401/403 session events.
6. **Single-Process State**: Rate limiters, login spray detection, and WebSocket `wss`/contexts live in process memory.
7. **Recent Hardening**: Added admin-only `approve_data_changes` permission in `rbac.ts`/`authorize.ts`; blocked `restrictProjects: true` accounts from creating or editing users (`403 project_restricted_admin_forbidden`); removed `lockedUntil` live-session revocation in `principal.ts` (keeping `user.status !== "active"` check).
