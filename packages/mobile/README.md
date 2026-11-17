# MediaMaster mobile companion

Capacitor shell for the spec §20 device gallery subset.

## Scripts

```bash
npm run build -w @mediamaster/mobile    # typecheck
npm run typecheck -w @mediamaster/mobile
npm run test -w @mediamaster/mobile     # fixture library + settings + duplicates
```

## Device photo library

| Adapter | When | SPDX / notes |
| --- | --- | --- |
| `FixturePhotoLibrary` | `MEDIAMASTER_DEVICE_LIBRARY` set (Windows/dev) | N/A — local folder of JPEG/PNG |
| `CapacitorPhotoLibrary` | Device builds | Optional MIT `@capacitor/camera` for permission prompts only. **Full gallery listing is blocked** until a permissive Photos/Media plugin is chosen and passes `npm run check:licenses`. Do not add copyleft (GPL/AGPL) plugins. |

A real device permission + performance pass is still required before calling mobile done.

## Usage

1. Build the web client (`npm run build -w @mediamaster/client`) if you want to embed the full UI later.
2. Copy or point `webDir` in `capacitor.config.ts` at your built assets.
3. From this package: `npx cap add android` / `ios` (first time), then `npx cap sync`.
4. Open in Android Studio or Xcode via `npx cap open android` / `ios`.

The default export is `MobileApp` from `src/App.tsx` — gallery, reduced editor, duplicates (exact name+size), theme, and light assistant. Organize, repair, phone backup, and People are intentionally omitted on mobile.

## Auto-upload

Enable in the in-app Settings tab. When Capacitor network plugins are linked, respect **unmetered-only** when configured. Auto-upload remains default off (Q21).
