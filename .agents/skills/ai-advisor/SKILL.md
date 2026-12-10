---
name: ai-advisor
description: >-
  Use when inspecting, debugging, or modifying AI Copilot (/ai/chat), AI Reports
  (/ai/report), report fact computation, Groq LLM integration, scoped AI tools,
  or legacy Reports in Nexus-IoT.
---

# AI Advisor & AI Reports Skill

Follow this scoped workflow to save context tokens and preserve AI report accuracy.

## 1. Context Loading Rule

1. Read [docs/features/ai-report.md](../../../docs/features/ai-report.md) first.
2. Open **only** the AI/report files:
   - Backend: `apps/api/src/modules/ai/`
   - Frontend: `apps/web/src/modules/ai/`
   - Tests: `apps/api/src/tests/{ai-report,ai-report-agent,ai-scope}.test.ts`

## 2. Change Checklist (Preserve Existing Behavior)

- **Database-only report facts:** Compute all report figures deterministically in `apps/api/src/modules/ai/ai-report.ts` from DB data (never from Visualization widgets/dashboards), preserving fallback tiers (`investigate` -> `single call` -> `facts only`).
- **Prompt & scope security:** Wrap tool outputs in `{"untrusted_data": ...}`, gate tools via `toolNamesFor(access)` and `runScopedTool`, clamp ranges to `REPORT_MAX_DAYS` (`92`), strip asset IDs in `factsForModel`, and preserve `unverifiedNumbers()` detection.
- **Role report level:** Keep `REPORT_LEVEL_BY_ROLE` consistent between `ai-report.ts` and `AiReportsPage.tsx`.
- **Keep docs synced:** Update `docs/features/ai-report.md` if tools, fallback rules, or report schemas change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
