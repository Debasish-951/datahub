# Uploads & Media Library

Streaming multipart uploads (`busboy`), byte-sniffed file-type detection, bounded image header checks, `.glb` binary glTF validation, optional ClamAV scanning, out-of-webroot disk storage (`0700`/`0600`), and the Media Library UI.

## File Map (Read These Only)

| Layer | File | Responsibility |
|---|---|---|
| DB Schema | `packages/db/src/schema/uploads.ts` | `uploadsTable` (`originalName`, `mimeType`, `sha256`, `scanStatus`, `uploadedBy`, `projectId`) |
| Backend Module | `apps/api/src/modules/uploads/{uploads.routes.ts,storage.ts,file-types.ts,image-info.ts,scanner.ts}` | Streaming routes, `uploadStorage` (`UPLOAD_DIR` or `var/uploads`), magic/GLB checks, `clamd` scanner |
| RBAC | `apps/api/src/core/middleware/authorize.ts` | Routes require `assets` module (writes/deletes require `manage_assets`) |
| UI Page | `apps/web/src/modules/media/MediaLibrary.tsx` | Server media upload/list + legacy `localStorage` (`ws-media-library-v1`) URL links |
| UI Consumer | `apps/web/src/modules/twins/plantTwin/panels.tsx` (`GlbUpload`) | Custom 3D `.glb` model uploads for Live Twin |
| Tests | `apps/api/src/tests/{upload-glb,p3,p2-data}.test.ts` | `.glb` validation, scan verdicts, `clamd` NUL framing |

## Cross-Module Rules & Invariants

1. **Validation Pipeline Order (`uploads.routes.ts`)**: Never buffer uploads in RAM or commit DB rows before checks finish:
   `stream to final sharded path (enforce UPLOAD_MAX_BYTES)` → `sniff magic bytes` → `parse image/GLB header bounds` → `malware scan` → `insert DB row` (unlink file on any failure).
2. **Never Trust Client Filenames or Serve From Public Root**: Files store as `<UPLOAD_DIR>/<2-char-shard>/<uuid><sniffed-ext>`; `toClient()` exposes only `/api/uploads/:id/content`. Never move `UPLOAD_DIR` inside nginx or Vite served directories.
3. **Polyglot / Binary `.glb` Handling**: `glb` is recognized via `glTF` v2 header bytes and validated across its header + JSON chunk (ignoring binary geometry buffer bytes). See `tests/upload-glb.test.ts`.
4. **Scan Verdicts**: Download (`/uploads/:id/content`) enforces `verdictAllowsDownload()` (`scanner.ts`) so infected or rejected uploads are never served.
5. **Storage Accounting**: `modules/data-ops/data-ops.routes.ts` (`GET /api/system/storage/all`) walks `uploadStorage.root` (cached 10 min, capped at `200,000` files) for Data Management > Database disk breakdown.
