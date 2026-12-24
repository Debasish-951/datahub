# Product Owner Review — Workflows, Gaps & UX Findings

*(Kept strictly separate from security/functional defects per `Prompt.txt §19`. Enhancements never block release unless paired with an open Critical/High defect.)*

## 1. Role & Access Model Clarity
- **Read-only roles see Governance → Data Management:** Both `viewer` and `operator` default to `data_management: true` (`apps/api/src/modules/auth/rbac.ts:182, 187`), exposing storage stats, backup inventories, legal holds, and pending deletion queues. Recommend restricting `data_management` by default to admin/ops roles.
- **Confusing role split:** `project_manager` and `team_lead` lack `manage_assets`, `manage_alarms`, and `activity_log` yet hold full `live_twin` delete access (`rbac.ts:71-96`). `developer` and `engineer` have identical permissions (differ only in `projectRule`). Add a concise capability matrix tooltip in the Users/Roles screen.
- **Hidden role names hinder support:** When users hit `Access restricted`, showing the module name and a concise "request access from admin" hint reduces ticket ambiguity (`Layout.tsx:302-305`, `RouteGuard.tsx:44-48`).

## 2. Onboarding, Ingestion & Device Lifecycle
- **Inconsistent credential troubleshooting hints:** Three different menu paths appear in errors (`Integration Hub → Broker Management`, `Integration Hub → API Client`, and `Security → API Clients`). Standardize to actual sidebar labels (**Integration Hub → Broker** and **Integration Hub → API Client**).
- **No device decommissioning workflow:** Deleting or replacing a gateway (`pump-old` → `pump-new`) has no guided "retire/replace device" flow that preserves historical continuity, stops expected heartbeat alerts, and archives attributes cleanly.
- **Sample payload hygiene:** Devices like the sample pump payload send static unit strings (`vibration.units.*`) and duplicate `speed`/`rpm` fields every second — adding a gentle warning in the Data Collector / Auto-Build UI helps customers save 15–30% storage on day one.

## 3. Alarms, Backups & Exports
- **Silent non-functional alarm types:** The UI lets operators enable `heartbeat` (device-offline), `deviation`, and `rocWindow` rules even though the backend does not evaluate them yet (`QA-HIGH-14`). Hide or label unsupported options `"Coming soon"` immediately until implemented.
- **Missing alarm escalation & snooze/shelve:** Mature industrial platforms support escalation tiers (operator → supervisor → manager if unacknowledged after N minutes) and temporary shelving during shift maintenance.
- **Login `password_expired` recovery action:** Backend hints `use "Forgot password?"`, but `Login.tsx:270-281` omits the inline link for `code: "password_expired"`.
- **Legal footer placeholders:** "Privacy Policy" and "Terms" on `Login.tsx:368-371` are plain text until real URLs/documents exist; finalize before customer-facing GA.
- **Backup UX polish:** Add UTC labels on `From`/`To` inputs, client-side `from <= to` validation, and show a toast warning if raw telemetry was truncated (`X-Backup-Truncated` header).

## 4. Mobile & Accessibility (WCAG 2.1)
- **Pinch-to-zoom blocked:** `apps/web/index.html:5` sets `maximum-scale=1`, violating WCAG 2.1 SC 1.4.4. Remove it.
- **Mobile sidebar layout:** `Layout.tsx:319-324` keeps the 240px sidebar in-flow with no mobile drawer breakpoint (`< 768px`), squeezing main content.
- **Keyboard & screen-reader gaps:** Missing `aria-expanded` on collapsible nav sections/toggle, no skip-to-content link, `RoleGuard` `mode="disable"` mixes `pointer-events-none` with focusable children, `Login.tsx` omits `aria-pressed={showPw}` and `motion-reduce:animate-none` on `animate-ping`.
- **Silent clipboard failure:** `MediaLibrary.tsx:183-185` silently drops failed `copyToClipboard()` calls on non-HTTPS/denied permissions.
