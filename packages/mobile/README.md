# MediaMaster mobile companion

Capacitor shell for the spec §20 device gallery subset.

## Scripts

```bash
npm run build -w @mediamaster/mobile    # typecheck
npm run typecheck -w @mediamaster/mobile
npm run test -w @mediamaster/mobile     # fixture library + settings persistence
```

## Device photo library (Phase 11)

- **Windows / dev:** set `MEDIAMASTER_DEVICE_LIBRARY` to a folder of JPEG/PNG files. The mobile package uses the fixture `PhotoLibrary` adapter to list and thumbnail those files without Capacitor.
- **Device builds:** the default adapter is a Capacitor stub until native Media/Photos plugins are linked. A pass on a real phone or tablet is still required to validate permissions and performance.

## Usage

1. Build the web client (`npm run build -w @mediamaster/client`) if you want to embed the full UI later.
2. Copy or point `webDir` in `capacitor.config.ts` at your built assets.
3. From this package: `npx cap add android` / `ios` (first time), then `npx cap sync`.
4. Open in Android Studio or Xcode via `npx cap open android` / `ios`.

The default export is `MobileApp` from `src/App.tsx` — gallery, reduced editor, duplicates, theme, and light assistant. Organize, repair, phone backup, and People are intentionally omitted on mobile.

## Auto-upload

Enable in the in-app Settings tab. When Capacitor network plugins are linked, respect **unmetered-only** when configured.