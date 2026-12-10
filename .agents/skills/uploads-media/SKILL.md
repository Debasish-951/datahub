---
name: uploads-media
description: >-
  Use when inspecting, debugging, or modifying file uploads (/api/uploads),
  magic-byte/GLB security checks, ClamAV scanning, upload disk storage, or the
  Media Library page in Nexus-IoT.
---

# Uploads & Media Library Skill

Follow this scoped workflow to save context tokens and preserve upload security invariants.

## 1. Context Loading Rule

1. Read [docs/features/uploads-media.md](../../../docs/features/uploads-media.md) first.
2. Open **only** `apps/api/src/modules/uploads/`, `apps/web/src/modules/media/MediaLibrary.tsx`, `packages/db/src/schema/uploads.ts`, and `apps/api/src/tests/upload-glb.test.ts`.

## 2. Change Checklist (Preserve Existing Behavior)

- **Check order:** Keep streaming size limits (`busboy`), magic-byte detection (`file-types.ts`), image/GLB header validation (`image-info.ts`), and malware scanning (`scanner.ts`) BEFORE committing the `uploads` row; delete staged files on any failure.
- **Path safety:** Keep `UPLOAD_DIR` outside served web roots (`0700`/`0600`), shard by UUID prefix, and preserve `resolveStoredPath()` containment checks.
- **Scan verdicts & GLB checks:** Keep `verdictAllowsDownload()` enforcement and binary glTF JSON-chunk markup checks tested in `tests/upload-glb.test.ts`.
- **Keep docs synced:** Update `docs/features/uploads-media.md` if accepted types, limits, or endpoints change.

## 3. Verification

```bash
pnpm --filter @workspace/api-server run test
pnpm run typecheck
```
