# MediaManager parity plan — MediaMaster

Run this on `D:\Development\MediaMaster`. Do not copy code from `D:\Development\MediaManager`.

The gap report is `docs/mediamanager-gap-analysis.md` (tree at commit `6fdaf1b`). Requirement text stays in `D:\Development\MediaManager\docs\FUNCTIONAL_SPEC.md`. Architecture and assumptions stay in the technical plan (section 12, Q1–Q44). Do not reopen those questions. This document is only the work after Phase 11.

Do the packages in order: **A → B → C → D → E → F**. A later package may start only when the previous package’s exit checks are green, except F, which can run beside D once A is green.

## How to work on Windows

```powershell
cd D:\Development\MediaMaster
npm install
npm run check:licenses
npm test
npm run build
.\start-dev.bat
```

Throwaway data dir for anything that writes databases:

```powershell
$env:MEDIAMASTER_DATA_DIR = "D:\Development\MediaMaster\.mediamaster-parity"
$env:MEDIAMASTER_PORT = "8787"
```

Do not commit `.mediamaster-*`, `config\oauth.local.json`, model weights, or `secrets\`.

New checks: `node --import tsx --test` beside the module, plus `scripts\smoke-parity.mjs` once package A has a route to hit. A behavior with no named test is not done.

Before any new production dependency: `npm run check:licenses`. Reject GPL/AGPL. Face weights stay user-supplied (Q40). Do not vendor ComfyUI, LibRaw, `libimobiledevice`, or OEM SDKs.

## Already shipped — do not rebuild

Phase 0–11 library core: shared catalogs, overlays, albums, upload, search, map, viewer, compare, stacks, music queue, video resume, batch rotate, copy metadata, tag suggest, Not this person, job notice, catalog backup/restore, diagnostics, Essential ONNX path with stub fallback, mobile fixture adapter, OAuth/profiles/NSFW **gates**.

Stubs that this plan replaces, not rewrites from scratch:

| Stub | Where |
| --- | --- |
| Timed analyse for tags, captions, NSFW, cluster, auto-assign | `packages\ai\src\queue.ts` |
| Cloud face tier returns stub boxes | `packages\ai\src\faces.ts` |
| Comfy video / incomplete image preview | `packages\ai` providers + Generate page |
| Collections API with no UI | `packages\catalogue\src\albums.ts`, `client\src\api.ts` |
| `findSimilar` with no Viewer button | `client\src\api.ts`, `Viewer.tsx` |
| Reveal button with no handler | `Viewer.tsx` |
| Capacitor photo library | `packages\mobile\src\photoLibrary.ts` |

## Assumptions that govern this plan

- **Q16.** Faces, embeddings, and NSFW flags are shared catalog analysis. Captions, tags, ratings, and people names stay on the profile overlay.
- **Q17.** Items with no NSFW signal yet are treated as not flagged until analysis writes a flag.
- **Q24.** Similar photos: 64-bit difference hash, default Hamming distance 6, distance 0 hidden from find-similar.
- **Q35.** AI results not yet committed retry once. Browse of committed data continues if AI dies.
- **Q36.** Mobile must not gain organize, repair, straighten, embed, backups, or the AI hub.
- **Q40.** No GPL ffmpeg/LibRaw. Weights are user-supplied. License check before every new dependency.
- **Q41.** Voice mode stays off until a realtime speech provider is configured. Do not invent a cloud voice session.
- **Q44.** Empty-directory cleanup is bounded to the writable roots involved in the job. Never delete the location root.

---

## Package A — Real analysis pipeline

Goal: analyse writes real rows for faces (when weights exist), scene tags, captions, NSFW flags, and people suggestions. Missing models or keys fall back without failing the job.

### A1. Analysis result contract

- Add `packages\ai\src\analysis.ts` types: `{ fileId, tags?: string[], caption?: string, nsfwScore?: number, faces?: FaceBox[] }`.
- Catalogue already ingests faces (`POST /faces/ingest`). Add `POST /analysis/ingest` in `packages\catalogue\src\http.ts` + `service.ts` that:
  - writes shared NSFW flag when `nsfwScore` is present (existing `nsfw_cache` / `setNsfwFlag`)
  - writes overlay tags and caption for the **requesting profile** (Q16)
- Gateway proxies `POST /api/ai/analyze` as today. AI worker calls catalogue ingest. Do not put media bytes on the gateway response.

### A2. Scene tags and captions

- Replace timed tag/caption phases in `packages\ai\src\queue.ts`.
- Local path: if profile settings have an OpenAI-compatible or Ollama base URL, call the existing chat helper in `packages\ai\src\localLlm.ts` with a short JSON-only prompt (tags array + one caption). One image at a time. Cap batch size.
- No configured provider: skip the step, record `skipped: "no_caption_provider"` on the task message, do not invent tags.
- Unit test with a fake fetch: a canned JSON body becomes tags + caption on the ingest payload. A 500 from the provider does not fail the whole job (Q35: that file retries once, then marks failed for that step).

### A3. NSFW score

- Add `packages\ai\src\nsfw.ts`. When a user-supplied ONNX classifier exists at `models\nsfw.onnx`, score the image and return 0–1. Otherwise return `null` (not a fake 0.9).
- Catalogue ingest: if score ≥ profile threshold (default 0.7, already in settings), set the shared flag. Below threshold clears a previous auto flag only when the row’s source is `auto` (do not clear a manual flag).
- Test: missing model → no flag write. Score above threshold → flag. Manual flag survives a low score.

### A4. Cluster and auto-assign

- Replace `startCluster` / `startAutoAssign` timers.
- Cluster: read face embeddings already stored on `face_detection`. Group by cosine distance using the likeness preset margins already in settings (strict / balanced / lenient). Write suggested `person_id` + status `suggested` on the overlay. Never assign an id listed in `excluded_person_ids` (`packages\catalogue\src\faceAssignment.ts`).
- Auto-assign: promote `suggested` to `assigned` only when the setting `autoAssignFaces` is on and the score clears the preset. Preview mode (`autoAssignPreview`) returns counts and does not write.
- Test on a temp overlay: two near embeddings join; an excluded person is skipped; preview writes nothing.

### A5. Enhanced and Cloud face tiers

- Enhanced: document a second user-supplied pair `models\blazeface-enhanced.onnx` and `models\face-embed-enhanced.onnx`. If absent, log once and use Essential (or stub if Essential is also absent).
- Cloud: if profile settings contain a configured cloud provider pointer (AWS or Azure) **and** a secret is stored, call that provider’s detect API and map boxes. If not configured, return no cloud faces and a task message `cloud_unconfigured`. Do not ship credentials or a fake cloud box.
- License: any AWS/Azure SDK must pass `npm run check:licenses`. Prefer `fetch` to the documented HTTPS API over a heavy SDK if the license is unclear.

### A exit

```powershell
npm test
npm run test -w @mediamaster/ai
npm run test -w @mediamaster/catalogue
```

With the dev servers up, analyse one JPEG: without models, the job finishes and People still shows the stub face; with weights, the box is not the stub rect; with a caption URL pointed at a mock, overlay tags appear on that profile only. A second profile does not see the caption (Q16). Cancelling the AI job leaves catalogue `up` (scenario 19).

---

## Package B — Generation parity

Goal: image jobs return a preview the UI can save into a library location. Video jobs finish or fail honestly. Multi-ref stays inside the spec caps.

### B1. Image preview and save

- `packages\ai` image providers: ComfyUI history/view URL must be fetched by the AI worker and written under the data dir as a preview file. OpenAI-compatible images already return bytes or a URL — normalize both to that preview file.
- `POST /api/ai/generate/save` copies the preview into the chosen location via the existing upload/ingest path (no second writer).
- Generate page shows the preview and a Save button. Missing Comfy server → visible error, no SVG stand-in presented as a photo.

### B2. Video

- If the selected preset is video (Wan / xAI) and the provider is configured, submit with duration, aspect, and optional start frame (selected photo, person avatar, or last preview).
- Poll until a file or a terminal error. Store the file the same way as images.
- If the preset is not implemented, the API returns `400` with `video_preset_unavailable`. Do not queue a silent no-op.

### B3. Multi-reference likeness

- Accept up to 7 library photo ids, or 6 plus one avatar id (spec §15.7). Reject the 8th with `400`.
- Local Comfy path: map extras into the identity slots of the existing graph inputs. Remote providers: send a single reference (the first) and ignore the rest with a task note, matching the spec.
- Character-sheet era may fill refs when the client sends `sheetId` and no photo ids.

### B4. Assistant animate

- “Animate last” / “animate selected” in `packages\ai\src\assistantIntent.ts` creates a video job only when video generation is enabled. Confirm step stays mandatory for library mutations (already required). Speech stays on the existing speak button until a realtime provider is set (Q41).

### B exit

Unit tests for the ref-count cap and for save ingesting a temp preview. Manual: Generate with Comfy down shows an error; with Comfy up, Save creates a library JPEG that browse can open. Video without a provider does not pretend to finish.

---

## Package C — Editor depth

Goal: the editor can do the §9 intents that are still missing, on top of the current layered document (`packages\shared\src\editTypes.ts`, `packages\catalogue\src\edit.ts`). Stay on sharp / canvas in the client. Do not add a GPL imaging library.

Ship in this order so each slice is usable:

1. **History.** Undo/redo stack on `EditorPage.tsx` (document snapshots, cap 50).
2. **Crop aspects** already partly present — finish free / 1:1 / 4:3 / 16:9 / 3:2 and export format/quality (JPG, PNG, WebP) on the export dialog.
3. **Adjustments** still thin: levels, curves (simple 3-point), auto-level. Render in `edit.ts` with sharp.
4. **Shapes + text.** New layer types stored in the edit document; render on export. Client draws them on a canvas overlay.
5. **Selection + paint.** Rect and ellipse first (mask stored as a PNG blob beside the edit project, not in git). Brush and eraser write into that mask. Lasso, wand, clone, and gradient come after rect/ellipse work. If a tool cannot be rendered by sharp, keep it client-only and flatten into the mask on save.
6. **Effects** still missing from spec §9: add the ones sharp can do (sharpen, blur variants already started, vignette, pixelate). Record oil/glow/red-eye/soft-portrait as follow-ups in the editor help text instead of fake filters.
7. **Shortcut help** panel listing the keys the editor actually handles.

Mobile editor stays the reduced set (crop, rotate, flip, basic adjustments). Do not add paint to `packages\mobile`.

### C exit

`npm run build -w @mediamaster/client`. A test renders a document with one adjustment and one shape to a PNG and checks the output file is non-empty and differs from the source. Manual: undo restores the previous document; export overwrite still writes `.bak` first (existing export path).

---

## Package D — Shell completeness

Small, independent UI and API slices. Do them in this order.

### D1. Collections UI

Browse already lists albums. Add a collections strip: create, assign albums, delete. Use `clientApi.collections` / `createCollection`. Files: `BrowsePage.tsx` only if it stays readable; otherwise `packages\client\src\components\CollectionsBar.tsx`.

### D2. Find similar

Viewer button “Similar” calls `clientApi.findSimilar` and navigates to browse with those ids (or a query the catalogue already supports). Hide distance 0 (Q24). Disable for non-photos.

### D3. Viewer face overlay

When `hasFaces`, fetch face boxes for the open item and draw them on the photo. Key `B` toggles boxes. Clicking a box assigns via the existing assign API. `T` focuses the tag field (already present). `A` stays Analyze, not archive (Q29).

### D4. People merge and avatar crop

- `POST /api/people/merge` with `{ targetId, sourceId }`: reassign faces, then delete the source person. Catalogue + gateway + People page.
- Avatar: store `thumbnail_face_id` (column exists) from a chosen face. Crop UI can be a rect on that face’s photo using the existing viewer image, written as a small JPEG under the profile cache. No new media root.

### D5. Merge backups

Tools: “Merge backups” enabled when two or more locations are backup kind and unlocked. Reuse `exportLibrary` (or the unified export already in catalogue) with those catalog ids. Copy-only. Confirm dialog states originals stay in the backup trees.

### D6. Empty-directory cleanup

After organize apply and after trash, optional checkbox “Remove empty folders”. Implementation walks only directories the job touched, bottom-up, and refuses the location root (Q44). Test with a temp tree.

### D7. Desktop file actions

- Reveal: `Viewer.tsx` button calls the preload API already declared for `revealInFolder`. Browser build hides it (capability flag).
- Open external: same pattern, desktop only.
- Add folder: Electron folder dialog fills the path field. Drag-drop of a directory onto the browse toolbar sets the same field. Browser keeps typed paths.

### D8. Search Hub shortcut and assistant undo

- Ctrl/Cmd+K focuses the Search Hub input from anywhere except the viewer tag field.
- Assistant: keep the last applied filter and offer Undo (restore previous browse filter) and Clear. Animate selected calls B4 when that package is present; until then the button explains that video generation is off.

### D9. Duplicate wizard polish

Tools duplicate page: tabs All / Exact / Similar, keep mode largest / oldest / newest (API already has keep modes), confirm before trash. Never a group with zero keepers — assert in the existing duplicate test.

### D10. Keyboard pass

Fill `scripts\keyboard-pass.md` for browser and Electron. Fix any control that fails. This is a manual record; do not add a browser driver.

### D exit

`npm run build`. Smoke: create a collection, find-similar returns near matches, merge two people, reveal hidden in a normal browser session. Keyboard checklist has no blank cells.

---

## Package E — Mobile native

Windows cannot show an iOS/Android permission sheet. This package prepares the real adapter and records the device pass as still required.

1. Confirm a Capacitor photo-library plugin license (`npm run check:licenses` on a scratch install). If the license is not permissive, stop and name the blocker in `packages\mobile\README.md`. Do not add a copyleft plugin.
2. Implement `CapacitorPhotoLibrary` behind the existing `PhotoLibrary` interface: `list`, thumbnail, permission `granted | denied | prompt`.
3. Keep `FixturePhotoLibrary` when `MEDIAMASTER_DEVICE_LIBRARY` is set, so Windows tests stay valid.
4. Replace the duplicates `alert` with an in-memory exact match on file size + name inside the device library only. Similar-photo hashing on device is optional and must not pull a GPL dependency.
5. Auto-upload remains default off (Q21). The fixture adapter may ignore unmetered; the stored flag test already exists — extend it to assert new items only after enable.
6. Organize, repair, straighten, embed, backups, and People stay unreachable (Q36).

### E exit

`npm run typecheck -w @mediamaster/mobile` and the fixture test. README states the plugin name, SPDX id, and that a real device pass is still required before calling mobile done.

---

## Package F — Scale and leftover polish

Not a release blocker if A–E are the goal. Do after A, in parallel with D if needed.

- **Enrichment priority.** Catalogue enrich already yields. Confirm visible ids from `POST /api/priority` are enriched before the rest of the folder. Test with a temp folder of many files and a priority list of three ids.
- **Grid windowing.** Browse already pages. If a 10k-item folder janks, virtualize the grid in `BrowsePage.tsx` without changing the query API.
- **Scenario 19 large fixture.** Script under the gitignored data dir generates a few thousand tiny JPEGs. `scripts\smoke-parity.mjs` adds the folder, starts an AI job, queries, cancels AI, checks `GET /api/health` catalogue `up`.
- **Locales.** Q33 ships English only. A second locale is out of this plan unless a product owner asks. Keep strings in `packages\shared\src\messages\en.ts`.
- **Out of this plan (do not start):** network iCloud download, talking-head Comfy graphs, debug Ctrl+Shift+D layout, Electron installer packaging, GPL codecs.

---

## Definition of done

Parity work through E is done when all of the following are true on `D:\Development\MediaMaster`:

1. Analyse writes real tags, captions, and NSFW flags when a provider or `nsfw.onnx` is present, and skips cleanly when not.
2. Cluster and auto-assign honor exclusions and the likeness preset. Preview does not write.
3. Generate image save lands a real file in a location. Video either finishes or returns `video_preset_unavailable`.
4. Editor undo works, and at least one new adjustment plus one shape round-trips through export.
5. Collections, find-similar, face overlay, people merge, merge-backups, empty-dir cleanup, and desktop reveal/open are reachable where the capability matrix allows.
6. `scripts\keyboard-pass.md` is filled for browser and Electron.
7. Mobile uses the fixture adapter on Windows and a license-cleared Capacitor adapter in the device build. Hidden mobile actions stay hidden.
8. `npm test`, `npm run check:licenses`, and `npm run build` succeed.

Commit locally when each package is green. Do not push unless asked.

## Suggested commits

| Package | Message focus |
| --- | --- |
| A | Real analyse ingest for tags, captions, NSFW, and face suggestions |
| B | Generation preview save and honest video jobs |
| C | Editor history, shapes, and sharper adjustments |
| D | Collections, similar, people merge, desktop file actions |
| E | Mobile photo-library adapter behind the existing interface |
| F | Priority enrich test and large-fixture health smoke |
