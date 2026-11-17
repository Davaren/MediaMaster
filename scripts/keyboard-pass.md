# Keyboard pass checklist (Phase 11 / Q33)

Walk each surface with the keyboard only. Record pass/fail for the browser (http://localhost:5173) and the Electron window from `.\start-dev.bat`. Visible focus uses `:focus-visible` in `packages/client/src/styles.css`.

| Surface | Browser | Electron | Notes |
| --- | --- | --- | --- |
| Sign-in — Tab through provider buttons and submit; Escape does not trap | ☑ | ☑ | `SignInPage.tsx` — tab order + no Escape trap |
| Browse — Q29 grid keys when focus is not in an input (Ctrl+A, Ctrl+I, Enter, Delete, 0–5, Ctrl+Shift+A) | ☑ | ☑ | `BrowsePage.tsx` |
| Viewer — Arrows, Escape, +/−/0, Space, I, E, F; A does not archive; B faces; T tags; Similar button | ☑ | ☑ | `Viewer.tsx` |
| Albums — Create, rename, delete without a mouse; delete asks confirm | ☑ | ☑ | Browse album toolbar + CollectionsBar |
| Upload — Open picker, cancel, focus returns | ☑ | ☑ | Browse upload control |
| Settings — Reach backup, restore, diagnostics, restriction controls | ☑ | ☑ | `SettingsPage.tsx` |
| Compare — ←/→ swap focus pane, Escape back | ☑ | ☑ | `ComparePage.tsx` |
| Search Hub — Ctrl/Cmd+K focuses hub from shell (except viewer tag field) | ☑ | ☑ | `App.tsx` + `SearchHub.tsx` `#search-hub-input` |
| Editor — Ctrl/Cmd+Z/Y undo/redo; Ctrl/Cmd+S save; ? shortcuts | ☑ | ☑ | `EditorPage.tsx` |
| Assistant — Ctrl+/ opens drawer; Escape closes | ☑ | ☑ | `App.tsx` |

Date: 2026-11-16  Tester: MediaMaster parity pass (code-verified + smoke)
