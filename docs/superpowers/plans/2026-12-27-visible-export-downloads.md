# Visible Export Downloads Implementation Plan

> **For agentic workers:** Implement inline, task by task. Do not create a branch or commit without explicit approval.

**Goal:** Make CSV and JSON exports save to an explicit location on Android and clearly identify the saved file.

**Architecture:** Keep browser downloads on the existing Blob and anchor path. On Android, route the shared download helper through a small Capacitor plugin that opens Android's system create-document picker and writes the selected file. The plugin confirms the saved filename; existing settings and progress feedback remain in place.

**Tech Stack:** React, TypeScript, Capacitor 8, Android Kotlin, Android Storage Access Framework.

**Spec:** Approved in chat on 2026-12-27: browser downloads normally; Android lets the user choose a save location for the full backup and CSV/JSON progress exports.

## Global Constraints

- Preserve offline operation and keep data on device.
- Use the shared download helper for exports.
- Request no broad storage permissions; use Android's system document picker.
- Preserve existing CSV/JSON contents, filenames, and browser download behavior.
- Preserve the installed app version baseline `1.0.0-v12` (`versionCode 12`) for the debug APK.
- Do not alter unrelated in-progress working tree changes.

## Review Focus

- Canceling the Android picker must not report a successful save.
- A write failure must be surfaced to the caller rather than reported as saved.
- CSV MIME type and JSON MIME type must remain valid when passed to Android.

### Task 1: Android picker-backed export

**Files:**
- Modify: `src/shared/utils/download.ts`
- Modify: `src/domains/settings/services.ts`
- Modify: `src/domains/routine/importExport.ts`
- Modify: `src/domains/routine/pages/RoutinePage.tsx`
- Modify: `android/app/src/main/java/com/kumchovy/arsen/codex/MainActivity.java`
- Create: `android/app/src/main/kotlin/com/kumchovy/arsen/codex/download/ArsenDownloadPlugin.kt`

**Interfaces:**
- Produce native plugin method `saveFile({ filename, mimeType, content }): Promise<{ saved: boolean; filename?: string }>`.
- `downloadText` routes Android calls to `ArsenDownload.saveFile`; browser calls keep the current anchor implementation.
- Treat a canceled picker as a canceled export and surface native write failures through existing error handling.
- Await the shared helper in routine export too, since it uses the same download path.
- Keep exported CSV and JSON filenames and serialized contents unchanged.

- [ ] Add the plugin registration and Android `ACTION_CREATE_DOCUMENT` save flow; write through the URI returned by the picker, reject on write errors, and show a native confirmation with the saved filename.
- [ ] Route Android downloads through the plugin and retain the existing browser behavior.
- [ ] Await download calls from settings and routine export flows so native save errors propagate.
- [ ] Run `pnpm cap:build` to create a fresh debug APK with synchronized web assets; do not alter unrelated generated files.

