# Keyboard pass checklist (Phase 11 / Q33)

Walk each surface with the keyboard only. Record pass/fail for the browser (http://localhost:5173) and the Electron window from `.\start-dev.bat`. Visible focus uses `:focus-visible` in `packages/client/src/styles.css`.

| Surface | Browser | Electron | Notes |
| --- | --- | --- | --- |
| Sign-in — Tab through provider buttons and submit; Escape does not trap | ☐ | ☐ | `SignInPage.tsx` |
| Browse — Q29 grid keys when focus is not in an input (Ctrl+A, Ctrl+I, Enter, Delete, 0–5, Ctrl+Shift+A) | ☐ | ☐ | `BrowsePage.tsx` |
| Viewer — Arrows, Escape, +/−/0, Space, I, E, F; A does not archive | ☐ | ☐ | `Viewer.tsx` |
| Albums — Create, rename, delete without a mouse; delete asks confirm | ☐ | ☐ | Browse album toolbar |
| Upload — Open picker, cancel, focus returns | ☐ | ☐ | Browse upload control |
| Settings — Reach backup, restore, diagnostics, restriction controls | ☐ | ☐ | `SettingsPage.tsx` |
| Compare — ←/→ swap focus pane, Escape back | ☐ | ☐ | `ComparePage.tsx` |

Date: ________  Tester: ________
