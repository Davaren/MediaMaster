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
npm run build
npm run start:supervised
```

In another terminal, serve the UI (or use the combined `npm run dev` below):

```powershell
npm run dev -w @mediamaster/client
```

Open http://localhost:5173 — the client talks to the gateway at http://127.0.0.1:8787.

### All-in-one development

```powershell
npm run dev
```

Starts catalogue, AI, gateway (supervised), and the Vite client together.

### Desktop shell (optional)

```powershell
npm run build
npm run start -w @mediamaster/desktop
```

## What Phase 0–4 includes

- **Phase 0:** Supervisor, gateway, catalogue & AI child processes, health/restart, SSE, web shell, tasks bar, English messages, license check
- **Phase 1:** Optional/required auth modes, OAuth provider config (Google / Facebook / Azure), sessions, profiles, restriction levels, Account & access settings
- **Phase 2:** Add folder locations, shared catalog scan (discover-ready → enrich), browse grid, thumbs, basic viewer, watch, relink, detach/purge rules
- **Phase 3:** Albums, collections, smart albums (filter documents), upload into `Uploads/` with skip/keep-both, cancel, optional album membership
- **Phase 4:** Overlay edits (caption/notes/rating/tags/GPS clear/archive), Search Hub grammar + presets, map scatter, Recently deleted + restore, Block/Hide/Allow NSFW enforcement, viewer-role rejection, grid shortcuts, session restore

Smoke Phase 3–4: start supervised gateway, then `node scripts/smoke-phase34.mjs`.

## Data directory

Defaults to `%LOCALAPPDATA%\MediaMaster` on Windows (`~/.media-master` elsewhere). Override with `MEDIAMASTER_DATA_DIR`.

## License policy

Production dependencies must be permissive (MIT, ISC, BSD, Apache-2.0, etc.). Run `npm run check:licenses` before adding packages.
