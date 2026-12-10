---
name: i18n-languages
description: >-
  Use when adding or updating UI translations, language switching (en, ja, hi, te),
  or useT() / translate() localization helpers in Nexus-IoT.
---

# UI Languages (i18n) Skill

Follow this scoped workflow for interface translations.

## 1. Context Loading Rule

1. Read [docs/features/languages.md](../../../docs/features/languages.md) first.
2. Open **only** `apps/web/src/i18n/{index,ja,hi,te}.ts` and `apps/web/src/components/LanguageMenu.tsx` (plus the target screen).

## 2. Change Checklist (Preserve Existing Behavior)

- **Interface text only:** Translate UI chrome via `useT()` (`t("Key", { vars })`); never translate database data (project/asset/attribute names, units, telemetry values, user input).
- **English as key:** Missing keys cleanly fall back to English; keep dictionary entries aligned across `ja.ts`, `hi.ts`, and `te.ts`.
- **Keep docs synced:** Update `docs/features/languages.md` if supported locales or screen rollout status changes.

## 3. Verification

```bash
pnpm run typecheck
```
