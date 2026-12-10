---
name: live-feed
description: >-
  Use when inspecting, debugging, or modifying Data Studio > Live Feed,
  live asset online/delayed/offline status, stuck-sensor detection, or live
  event stream UI in Nexus-IoT.
---

# Live Feed Module Skill

Follow this scoped workflow to save context tokens and preserve live telemetry rules.

## 1. Context Loading Rule

1. Read [docs/features/live-feed.md](../../../docs/features/live-feed.md) first.
2. Inspect **only** `apps/web/src/modules/live-feed/` (`LiveFeed.tsx`, `LiveFeedClassic.tsx`, `LiveFeedPage.tsx`, `status.ts`, `useLiveData.ts`) unless an API change is needed.

## 2. Change Checklist (Preserve Existing Behavior)

- **Single status rule:** Keep online/delayed/offline/never thresholds and `"Expected interval (min)"` attribute parsing centralized in `apps/web/src/modules/live-feed/status.ts`.
- **Feature toggle:** Preserve `FEATURES.classicLiveFeed` (`VITE_CLASSIC_LIVE_FEED=true`) routing between `LiveFeedPage` and `LiveFeedClassic`.
- **Auth & project scope:** Keep `/assets/:id/health`, `/assets/:id/attributes`, `/telemetry/:id` reads and WS subscriptions (`telemetry`, `alarm`, `activity_log`) gated by `useProjectScope()` and user module access.
- **Keep docs synced:** Update `docs/features/live-feed.md` if status rules, endpoints, or file paths change.

## 3. Verification

```bash
pnpm run typecheck
```
