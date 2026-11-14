# Scenario trace (spec §23 / Phase 11)

Each scenario maps to at least one automated test or named smoke. A row without a test fails the phase.

| # | Scenario | Coverage |
| --- | --- | --- |
| 1 | Browse before enrichment finishes; delete → Recently deleted | `scripts/smoke.mjs` (query during scan); trash → `packages/catalogue/src` trash paths / smoke delete |
| 2 | Overlay patch (Phase 4) | `scripts/smoke-phase34.mjs` overlay patch |
| 3 | Editor | `scripts/smoke-phase56.mjs` edit/export |
| 4 | Duplicates | `scripts/smoke-phase56.mjs` duplicates |
| 5 | Organize | `scripts/smoke-phase56.mjs` organize |
| 6 | Export + Live Photo / `.AAE` co-move | `scripts/smoke-phase56.mjs`; `packages/catalogue/src/livePhotos.test.ts` |
| 7 | Backup detect | `packages/catalogue/src/backups/*.test.ts` |
| 8 | Backup unlock | `packages/catalogue/src/backups/*.test.ts` |
| 9 | People / analyse | `packages/ai` faces tests (stub without weights); optional weights for non-stub box |
| 10 | Search Hub | `scripts/smoke-phase34.mjs` search parse |
| 11 | Map | map points on query in catalogue query + client MapPanel |
| 12 | Assistant | `packages/ai` / gateway `assistantIntent.test.ts` (voice off until speech provider, Q41) |
| 13 | Library export then merged backup | `scripts/smoke-phase56.mjs` library export |
| 14 | Mobile companion | `packages/mobile/src/photoLibrary.test.ts` fixture adapter |
| 15 | Phone browser | backup / phone browser tests under catalogue backups |
| 16 | Generation | assistant / generate routes; voice stays off (Q41) |
| 17 | Remove location (detach, keep caches, purge blocked while other mount) | catalogue detach/purge + registry tests; repeat in `scripts/smoke-phase11.mjs` |
| 18 | Pause indexing | pause flag; `scripts/smoke-phase11.mjs` |
| 19 | UI stays up; cancel AI; kill AI; catalogue health | `scripts/smoke-phase11.mjs` (large fixture note in plan) |
| 20 | Sign-in | gateway session tests |
| 21 | Two profiles, settings isolation | `scripts/smoke-phase11.mjs` with 24 |
| 22 | Watch | scan/watch tests |
| 23 | Offline / relink | scan tests |
| 24 | Block / Hide / Allow on shared folder, two profiles | with 21 in `scripts/smoke-phase11.mjs` |
| 25 | Albums | `scripts/smoke-phase34.mjs` |
| 26 | Upload | `scripts/smoke-phase34.mjs` |
| 27 | Same folder reuses one catalog | `packages/catalogue/src/registry.test.ts` |
| 28 | Recently deleted restore | trash restore path / smoke |

Phase 11 also adds: stacks (`packages/catalogue/src/stacks.test.ts`), face reject (`faceAssignment.test.ts`), catalog backup scrub (`packages/gateway/src/catalogBackup.test.ts`), diagnostics redaction (same).
