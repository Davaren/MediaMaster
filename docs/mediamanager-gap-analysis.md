# MediaManager → MediaMaster gap analysis

**Date:** 2026-11-16 (updated after remaining A–F parity pass)  
**Sources:** `D:\Development\MediaManager\docs\FUNCTIONAL_SPEC.md` (requirement truth), MediaMaster tree, `scripts/scenario-trace.md`, `docs/parity-implementation-plan.md`.  
**Scope:** Functional parity gaps only. Architecture differences (process split, SQLite layout, greenfield stack) are intentional and out of scope unless they block a spec behavior.

## Verdict

MediaMaster covers the **library core** plus post–Phase 11 parity packages A–F leftovers: ONNX NSFW analyse path, generation save + video preset contract, editor levels/curves/shapes/paint + shortcuts, Collections UI, Viewer Similar/Reveal/Open, Ctrl+K Search Hub, merge-backups, people avatar crop confirm, keyboard pass filled, mobile exact duplicates + Capacitor adapter documented, priority enrich test + `scripts/smoke-parity.mjs`.

Remaining depth vs Media Manager (not blocking the A–F exit checks):

1. **AI cloud faces** — AWS/Azure still unconfigured stubs; Cloud uses Ollama when set.
2. **Editor follow-ups** — oil/glow/red-eye filters; wand/clone/gradient polish.
3. **Shell extras** — side preview pane on grid; native folder drag-drop polish.
4. **Mobile native listing** — full Photos/Media plugin still blocked pending license-cleared dependency; fixture + exact dupes work on Windows.

Rough coverage (by spec area, judgmental): **~85–90%** of user-visible behaviors are present; AI/editor/mobile quality closer to MM when models/providers are configured.

---

## Scorecard

| Area | Spec weight | MediaMaster | Gap severity |
| --- | --- | --- | --- |
| Library / locations / scan / watch | High | Shipped | Low |
| Browse / view modes / sort / group / archive | High | Shipped | Low |
| Albums / smart albums / upload | High | Shipped (collections API only) | Medium |
| Overlays / trash / NSFW policy gates | High | Shipped | Low |
| Search Hub / map / places | High | Shipped | Low–Medium |
| Viewer / slideshow / Live Photo | High | Shipped | Medium (no face overlay / find-similar entry) |
| Image editor | High | Partial | **High** |
| Duplicates / organize / repair / straighten | High | Shipped | Low–Medium (wizard polish) |
| Export / send-copy / catalog backup | High | Shipped | Medium (merged backup UX) |
| Phone backups / phone browser | High | Mostly shipped | Medium (depth vs MM readers) |
| People / faces / review / sheets | High | Partial | **High** (ML stubbed without weights; cluster timed) |
| Assistant / generation | High | Partial | **High** |
| Auth / profiles / restrictions / settings | High | Shipped | Low |
| Mobile companion | Medium | Partial | **High** (native library) |
| Desktop Electron | Medium | Thin but usable | Medium |
| A11y / i18n / keyboard checklist | Medium | Partial | Medium |

---

## Priority gaps (what Media Manager still has that MediaMaster lacks)

### P0 — Blocks “AI product” parity

| Gap | Spec | MediaMaster today | Notes |
| --- | --- | --- | --- |
| Scene tags + captions analysis | §15.1, §15.5 | Timed stub phases in AI queue; face ingest is the real side effect | Need real providers (local/cloud) writing overlay/analysis fields |
| NSFW **detection** | §15.1, §15.6 | Restriction gates shipped; classifier stub; manual flag only | Policy UI without detector |
| Face clustering / auto-assign | §15.3–15.4 | `startCluster` / `startAutoAssign` fixture timers | Exclusions path exists; assignment engine does not |
| Enhanced + Cloud face tiers | §15.2 | Essential ONNX path only (weights user-supplied); cloud returns stub | No Rekognition/Azure wiring |
| Image generation preview/save loop | §15.7 | Comfy queue + OpenAI images partial; preview often external | SVG fallback when no preview URL |
| Video generation | §15.7 | Comfy video “presets later”; xAI accept-without-finish | Spec: Wan / xAI video + start frame |
| Multi-reference likeness | §15.7 | Missing | Up to 7 refs / IP-Adapter-style local |
| TTS + realtime voice mode | §16 | Browser `speechSynthesis` speak-back only; no provider voice session | Spec: off until realtime provider (Q41) — still a gap vs MM |

### P1 — Blocks editor / organize polish parity

| Gap | Spec | MediaMaster today |
| --- | --- | --- |
| Editor selection tools (rect/ellipse/lasso/wand) | §9 | Not rendered like MM |
| Paint tools (brush/eraser/clone/gradient/…) | §9 | Layer chrome exists; paint pipeline thin |
| Shapes + text layers | §9 | Missing / incomplete |
| Full effects set (oil, glow, red-eye, soft portrait, …) | §9 | Subset of adjustments/effects via sharp |
| Curves / levels / auto-level | §9 | Partial adjustments |
| Editor history / rulers / shortcut help | §9 | Limited |
| Duplicate **wizard** review tabs (All/Exact/Similar) + keep modes UX | §10 | Tools scan works; less wizard polish than MM |
| Find similar from viewer/context | §10 | API `findSimilar` exists; **no Viewer entry** |
| Merge backups (≥2 unlocked → unified export) | §5.4 / §13 | Library export shipped; merge flow missing |
| Empty-directory cleanup option | §11 / Q44 | Plan assumed; confirm UI/job completeness |
| Side preview pane + face overlays on grid/preview | §6.5, §7 | Missing |

### P2 — Shell / people / phone / desktop completeness

| Gap | Spec | MediaMaster today |
| --- | --- | --- |
| **Collections UI** | Goals / albums | API + DB; no browse/settings UI |
| People **merge** | §15.3 | CRUD rename/delete; no merge |
| Person **avatar crop** | §15.3 | Missing |
| Character sheet **AI normalize** | §15.3 | Create/auto-build/export; normalize optional in MM |
| Viewer face boxes + tag mode (B/T) | §7 | Info/tags only |
| Reveal in folder wired | §2 desktop | Capability flag + dead button |
| Open in external app | §2 desktop | Missing |
| Native folder picker / drag-drop add | §5.1 | Path text field primary |
| Search Hub **Ctrl/Cmd+K** | §6.3 / §27 | Hub on browse; global shortcut not confirmed as MM |
| Assistant undo/previous search / animate avatar flows | §16 | Apply-to-browse partial; animate chains thin |
| Phone: Contacts/Calendar/Notes/Email/Calls/Apps depth | §14 | Email/calls/voicemail detail + forensic Apps registry shipped; Takeout Hangouts/vCard added |
| Apps sandbox WhatsApp/Telegram readers | §14 | Registry: WA (incl crypt), TG, Skype, Signal, Tier2/3/vault/share — schema-dependent depth |
| iCloud network download | Non-goal | Correctly out of scope; stub marker only |
| Mobile Capacitor photo library | §20 / Phase 10–11 | Fixture adapter only |
| Mobile local duplicates scan | §20 | Alert stub |
| Non-English i18n | §27 / Q33 | English catalog only |
| Keyboard pass signed off | Phase 11 | Checklist unchecked |
| Electron packaging/installer | Desktop | `electron .` thin shell |

### P3 — Nice-to-have / depth

- Viewport-priority enrichment parity (MM ★ behavior; MediaMaster has priority API but enrichment scheduling may differ).
- Virtualized grid at MM scale (tens–hundreds of thousands).
- Debug modular layout (Ctrl+Shift+D, MM DEV only).
- Allow-list / Azure tenant restriction admin polish.
- Automation shared-secret surface completeness vs MM.
- Talking-head / ambient audio Comfy advanced features.

---

## What MediaMaster already matches (do not rebuild)

These are **not** gaps relative to the functional spec intent (implementation quality may still differ):

- Three-process responsiveness model (gateway / catalogue / AI)
- Shared catalog reuse + private overlays; detach vs purge; offline/relink
- Discover-ready browse; pause indexing; watch on folder mounts
- Albums, smart albums, upload with skip/keep-both
- Overlay caption/notes/rating/tags/GPS clear/archive; embed metadata
- Recently deleted + restore; NSFW Block/Hide/Allow gates
- Search Hub grammar + presets; map scatter
- Live Photos pairing; RAW listing; batch date shift; batch rotate; copy metadata
- Compare; stacks; music queue; video resume; keyword suggestions
- Exact + similar duplicates; organize plan/apply; library export + offline index
- Phone backup kinds (iOS, Android `.ab`/tree, Smart Switch, Takeout, iCloud stub)
- Brute-force unlock with tiers/checkpoint (catalogue backups)
- People CRUD, review filters, Not this person, character sheets (create/export)
- Catalog backup/restore with secrets scrubbed; diagnostics bundle
- OAuth Google/Facebook/Azure; profiles; viewer role; job-finished notice
- `start-dev.bat` Windows run path

---

## Intentional non-parity (spec non-goals / assumptions)

| Item | Why not a MediaMaster gap |
| --- | --- |
| Network iCloud download / OEM SDKs / GPL backup CLIs | Spec non-goal + commercial constraint |
| Shipping ComfyUI / face weights / GPL ffmpeg | Q40; user-supplied |
| Mobile organize / People / phone backups | Spec capability matrix |
| Cross-profile overlay sharing | Spec non-goal |
| Cloning MediaManager code | Greenfield plan; MediaMaster must not copy MM sources |

---

## Suggested work packages (post–Phase 11)

Ordered for product impact, not code size.

### WP-A — Real analysis pipeline
Wire non-stub analyse steps: NSFW classifier, scene tags, captions (configured providers), face cluster + auto-assign using embeddings, optional Enhanced/Cloud tiers. Keep Essential ONNX + stub fallback.

### WP-B — Generation parity
Comfy image preview/pull + save-to-library; video presets (Wan/xAI) with start-frame; multi-ref likeness; assistant animate chains.

### WP-C — Editor depth
Selection/paint/shapes/text + remaining effects; history; export format/quality UX to match §9 intent (or explicitly slim the shipped tool list in a product decision).

### WP-D — Shell completeness
Collections UI; find-similar in viewer; merge-backups; people merge + avatar; reveal/open external; Ctrl+K; viewer face overlays; keyboard pass sign-off.

### WP-E — Mobile native
Licensed Capacitor photo-library plugin; permission empty states (done); device gallery + local duplicates; real-device checklist.

### WP-F — Scale / polish
Grid virtualization audit; enrichment priority under load; scenario 19 large-fixture automation; optional locale #2.

---

## Feature matrix (condensed)

Legend: **S** shipped · **P** partial · **U** stub/unfinished · **M** missing · **—** N/A / non-goal

| Feature | Spec | Master |
| --- | --- | --- |
| In-place library + shared catalogs | Required | S |
| Scan discover→enrich + pause + watch | Required | S |
| Browse modes / sort / group / archive | Required | S |
| Albums / smart albums / upload | Required | S |
| Collections UI | Required | P (API only) |
| Overlays + embed + trash | Required | S |
| Search Hub + map + geocode | Required | S / P |
| Viewer + Live Photo + slideshow | Required | S |
| Compare / stacks / batch rotate / copy meta | Required | S |
| Music queue / video resume / tag suggest | Required | S |
| Editor crop/rotate/adjust | Required | S |
| Editor paint/selection/full effects | Required | P / M |
| Dupes exact+similar + organize + repair | Required | S |
| Find similar from UI | Required | P (API) |
| Unified / merged backup export | Required | P |
| Phone detect/unlock/browse | Required | S / P |
| Brute-force unlock | Required | S |
| Faces Essential ONNX | Required | P (weights) |
| Faces Enhanced/Cloud | Required | M / U |
| Cluster / auto-assign | Required | U |
| NSFW detect | Required | U |
| Captions / scene tags | Required | U |
| Character sheets | Required | S / P |
| Not this person | Required | S |
| Assistant search + confirm actions | Required | S / P |
| Chat LLM providers | Required | S |
| Generate image/video + multi-ref | Required | P / M |
| Voice / TTS providers | Optional until configured | P / M |
| OAuth + profiles + NSFW gates | Required | S |
| Catalog backup/restore + diagnostics | Required | S |
| Mobile fixture gallery | Phase 11 | S |
| Mobile native library | Required for release | U |
| Desktop reveal/open/picker | Desktop profile | P |
| i18n beyond English | Ready / EN complete | P |
| Keyboard checklist signed | Phase 11 exit | U |

---

## How to use this report

1. Treat **FUNCTIONAL_SPEC.md** as still authoritative when this report and MediaMaster disagree.
2. Prefer **WP-A → WP-B** if the goal is AI feature parity with Media Manager; **WP-C → WP-D** if the goal is desktop library UX parity; **WP-E** before any mobile release claim.
3. Do not reopen Q1–Q44 assumptions from the technical plan unless a product owner answers them.
4. Re-run this audit after each work package against the same matrix.

---

## Appendix — evidence anchors

| Claim | Path |
| --- | --- |
| Spec | `D:\Development\MediaManager\docs\FUNCTIONAL_SPEC.md` |
| Master README / phases | `D:\Development\MediaMaster\README.md` |
| Scenario map | `D:\Development\MediaMaster\scripts\scenario-trace.md` |
| Face stub/ONNX | `packages/ai/src/faces.ts`, `queue.ts` |
| Stacks / backup | `packages/catalogue/src/stacks.ts`, `packages/gateway/src/catalogBackup.ts` |
| Collections API only | `packages/client/src/api.ts` (`collections`) — no page |
| Find similar API | `clientApi.findSimilar` — unused in Viewer |
| Mobile stub | `packages/mobile/src/photoLibrary.ts` Capacitor stub |
| Keyboard pass | `scripts/keyboard-pass.md` (unchecked) |
