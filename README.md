# MediaMaster

Greenfield personal media library (photos, video, audio). Indexes folders in place with a three-process architecture: gateway/supervisor, catalogue worker, and AI worker.

## Requirements

- Node.js 20+
- Windows, macOS, or Linux

## Quick start (Windows)

```powershell
cd D:\Development\MediaMaster
npm install
npm run check:licenses
.\start-dev.bat
```

`start-dev.bat` starts the supervised API on http://127.0.0.1:8787, the Vite client on http://localhost:5173, and the Electron window after the client answers. Close the batch window to stop the API and web client. Close the MediaMaster window to quit Electron.

Manual pieces (if not using the batch file):

```powershell
npm run build
npm run start:supervised
# other terminal
npm run dev -w @mediamaster/client
```

### All-in-one development

```powershell
npm run dev
```

Starts catalogue, AI, gateway (supervised), and the Vite client together.

### Desktop shell

```powershell
npm run build
npm run start -w @mediamaster/desktop
```

## What is included (Phases 0–11)

- **Phase 0:** Supervisor, gateway, catalogue & AI child processes, health/restart, SSE, web shell, tasks bar, English messages, license check
- **Phase 1:** Optional/required auth modes, OAuth provider config (Google / Facebook / Azure), sessions, profiles, restriction levels, Account & access settings
- **Phase 2:** Add folder locations, shared catalog scan (discover-ready → enrich), browse grid, thumbs, basic viewer, watch, relink, detach/purge rules
- **Phase 3:** Albums, collections, smart albums (filter documents), upload into `Uploads/` with skip/keep-both, cancel, optional album membership
- **Phase 4:** Overlay edits (caption/notes/rating/tags/GPS clear/archive), Search Hub grammar + presets, map scatter, Recently deleted + restore, Block/Hide/Allow NSFW enforcement, viewer-role rejection, grid shortcuts, session restore
- **Phase 5:** Non-destructive photo editor (rotate/flip/straighten/crop/adjustments), show original/edited, revert, export overwrite (`.bak`) / alongside / download; single-item rotate, straighten, repair with `.bak`
- **Phase 6:** Exact duplicate scan, organize plan/apply by mtime folders, library export with byte-identical dedupe + offline `index.html`, audit rows for shared-file actions
- **Phases 7–10:** People / faces review, assistant and generation surfaces, phone backup browser, tools (duplicates/organize/export), AI analyse jobs, mobile companion shell
- **Phase 11:** Compare, stacks, music queue, video resume, batch rotate & copy metadata, keyword suggestions, Not this person, job-finished notice, real catalog backup/restore (secrets omitted), diagnostics bundle, ONNX face detection when weights are present, mobile photo-library fixture adapter, keyboard checklist, scenario trace

Smoke: `node scripts/smoke.mjs`, `node scripts/smoke-phase34.mjs`, `node scripts/smoke-phase56.mjs`, `node scripts/smoke-phase11.mjs`.

## Google OAuth secrets

Do **not** commit real client secrets. Copy the sample and fill in local values:

```powershell
Copy-Item config\oauth.example.json config\oauth.local.json
# edit client_id / client_secret / redirect_uri
```

On gateway start, `oauth.local.json` is read from `MEDIAMASTER_OAUTH_FILE`, `<dataDir>/secrets/oauth.local.json`, or `config/oauth.local.json`, then stored encrypted in the deployment `secret_store`. Patterns `config/*.local.json`, `**/secrets/`, and `secrets/` are gitignored.

## Face models (not bundled)

Download Essential and Enhanced ONNX libraries from **Settings → AI**. Files land under `%LOCALAPPDATA%\MediaMaster\models` (or `MEDIAMASTER_DATA_DIR\models`):

- Essential: `blazeface.onnx`, `face-embed-essential.onnx` (~5 MB)
- Enhanced: `auraface/scrfd_10g_bnkps.onnx`, `auraface/glintr100.onnx` (~280 MB)

**Cloud** face tier uses a local Ollama (OpenAI-compatible) vision model for boxes; download Essential models to embed those crops for clustering. AWS/Azure providers are reserved but not configured in this build.

Weights are not shipped in git (license and size). Without them, analysis still writes a deterministic stub face so People review works. Install optional `onnxruntime-node` (and `sharp` if missing) for on-device inference; if the import fails, detection falls back to the stub.

## Catalog backup

Settings → Backup catalogs writes a scrubbed archive (directory of SQLite copies) under the data dir. It includes catalogs, overlays, people, albums, and non-secret settings. It **omits** OAuth secrets, AI keys, backup passwords, and sessions. After restore, re-enter secrets. Restore confirms first and does not delete media files on disk.

## Mobile companion

`packages/mobile` is a Capacitor-oriented shell. On Windows, set `MEDIAMASTER_DEVICE_LIBRARY` to a folder of JPEGs to exercise the fixture photo-library adapter. A real iOS/Android device pass with a licensed Capacitor photo-library plugin is still required before release. Organize, repair, straighten, embed, backups, and People stay off the mobile shell.

## Data directory

Defaults to `%LOCALAPPDATA%\MediaMaster` on Windows (`~/.media-master` elsewhere). Override with `MEDIAMASTER_DATA_DIR`.

## License policy

Production dependencies must be permissive (MIT, ISC, BSD, Apache-2.0, etc.). Run `npm run check:licenses` before adding packages.
