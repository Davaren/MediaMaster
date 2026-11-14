import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_IGNORE_NAMES,
  needsImageProxy,
  newId,
  type AlbumSummary,
  type CollectionSummary,
  type EditDocument,
  type ExportMode,
  type ItemDetail,
  type ItemSummary,
  type QueryFilter,
  type QueryResult,
  type RecentlyDeletedItem,
  type RestrictionLevel,
  type SmartAlbumSummary,
  type TaskProgress,
  type UploadBatch,
  type UploadFileProgress,
} from "@mediamaster/shared";
import {
  addAlbumItems,
  createAlbum,
  createCollection,
  createSmartAlbum,
  deleteAlbum,
  deleteCollection,
  deleteSmartAlbum,
  getSmartAlbumFilter,
  listAlbums,
  listCollections,
  listSmartAlbums,
  removeAlbumItems,
  renameAlbum,
  reorderAlbums,
  setAlbumCover,
  setCollectionAlbums,
  updateSmartAlbum,
} from "./albums.js";
import { openCatalogDb, openOverlayDb, cacheDir, type CatalogDb } from "./db/catalog.js";
import { enrichPending, PENDING_ENRICH_WHERE } from "./enrich.js";
import { batchOverlay, listTagSuggestions, patchOverlay, type OverlayPatch } from "./overlays.js";
import { getItem, getItemDetail, queryCatalog } from "./query.js";
import {
  addToStack,
  createStack,
  dissolveStack,
  getStack,
  removeFromStack,
  setStackCover,
  type StackSummary,
} from "./stacks.js";
import {
  findOrCreateCatalog,
  getCatalog,
  getMountCount,
  openRegistry,
  purgeCatalog,
  reconcileMountCounts,
  setMountCount,
  updateCatalogRoot,
  type RegistryDb,
} from "./registry.js";
import { discoverFolder } from "./scan.js";
import {
  listRecentlyDeleted,
  permanentDelete,
  restoreDeleted,
  sweepExpired,
  trashFiles,
} from "./trash.js";
import {
  detectBackupRoot,
  findNestedBackupRoots,
  getRememberedPassword,
  getUnlockCheckpoint,
  runBruteForce,
  seedFingerprint,
  setRememberedPassword,
  setUnlockCheckpoint,
  tryBackupPassword,
  type BackupKind,
  type PhoneBrowserCategory,
} from "./backups/index.js";
import { materializeBackupForScan, resolveCatalogMediaRoot } from "./backups/materialize.js";
import { applyPhotosSqliteFallback } from "./backups/photosDb.js";
import { linkMessageAttachments } from "./backups/messageLink.js";
import { phoneBrowserPayload, type PhoneBrowserPayload } from "./backups/phoneBrowser.js";
import {
  listAppChats,
  listAppFiles,
  listChatMessages,
  listPhoneCategory,
  mediaRootFor,
  resolveAppFilePath,
  type PhoneListItem,
} from "./backups/phoneData.js";
import {
  findExactDuplicates,
  findSimilarDuplicates,
  findSimilarTo,
  pickKeeper,
  type DuplicateGroup,
} from "./duplicates.js";
import {
  ensureEditedRender,
  exportEdited,
  getEditProject,
  invalidateFileCaches,
  repairInPlace,
  revertEditProject,
  rotateInPlace,
  saveEditProject,
  straightenInPlace,
} from "./edit.js";
import { exportLibraryPackage } from "./exportLibrary.js";
import {
  applyOrganizePlan,
  applySendCopyPlan,
  buildOrganizePlan,
  listEmptyFolders as scanEmptyFolderPaths,
  removeListedEmptyFolders,
  type OrganizeMode,
  type OrganizePlan,
  type SendCopyPlan,
} from "./organize.js";
import { clearCacheCategory } from "./cacheClear.js";
import {
  autoFillSlots,
  createCharacterSheet,
  exportCharacterSheetPng,
  listCharacterSheets,
  updateCharacterSheet,
  type CharacterSheet,
} from "./characterSheet.js";
import { ingestUploadFile } from "./upload.js";
import { stopAllWatches, stopWatch, watchMount } from "./watch.js";
import {
  assignFacePersonInOverlay,
  rejectFacePersonInOverlay,
  tryAutoAssignFaceInOverlay,
} from "./faceAssignment.js";

export type ProgressListener = (event: {
  type: "task.progress" | "task.finished" | "catalog.changed" | "upload.progress";
  task?: TaskProgress;
  upload?: UploadBatch;
  profileId?: string;
  revision?: number;
  hints?: string[];
  reset?: boolean;
}) => void;

type ActiveScan = {
  taskId: string;
  catalogId: string;
  profileId: string;
  cancel: boolean;
  taskType: TaskProgress["type"];
  locationId?: string;
  brutePause?: boolean;
};

type BrowseCache = {
  key: string;
  catalogStamp: string;
  overlayStamp: string;
  at: number;
  items: ItemSummary[];
  mapPoints: Array<{ id: string; lat: number; lon: number }>;
  revision: number;
};

/** Keep scan metadata briefly so scroll pages don't each rescan the library. */
const BROWSE_CACHE_MS = 60_000;

/** Changes when this connection or another one writes, so scroll pages can reuse a filtered list. */
function dbStamp(db: CatalogDb): string {
  const changes = (db.prepare(`SELECT total_changes() AS c`).get() as { c: number }).c;
  const version = db.pragma("data_version", { simple: true });
  return `${changes}:${String(version)}`;
}

export class CatalogService {
  readonly dataDir: string;
  readonly registry: RegistryDb;
  private catalogs = new Map<string, CatalogDb>();
  private overlays = new Map<string, CatalogDb>();
  private paused = false;
  private active: ActiveScan | null = null;
  private priorityIds: string[] = [];
  private browseCache: BrowseCache | null = null;
  private uploads = new Map<string, UploadBatch & { cancel: boolean }>();
  private recentTasks: TaskProgress[] = [];
  onEvent: ProgressListener = () => undefined;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.registry = openRegistry(dataDir);
    // Assumption Q23: expire Recently deleted at start
    this.sweepAll();
    setInterval(() => this.sweepAll(), 60 * 60 * 1000).unref?.();
  }

  /** Finish thumbnail/metadata work left behind when a scan was interrupted. */
  resumePendingEnrichment(): void {
    const rows = this.registry
      .prepare(`SELECT id, root_path FROM catalog_registry`)
      .all() as { id: string; root_path: string }[];
    void this.enrichBacklog(rows);
  }

  private async enrichBacklog(rows: { id: string; root_path: string }[]): Promise<void> {
    for (const row of rows) {
      while (this.active) {
        await new Promise((r) => setTimeout(r, 400));
      }
      if (!fs.existsSync(row.root_path)) continue;
      const db = this.getCatalogDb(row.id);
      const pending = (
        db.prepare(`SELECT COUNT(*) AS c FROM file WHERE ${PENDING_ENRICH_WHERE}`).get() as {
          c: number;
        }
      ).c;
      if (!pending) continue;
      const taskId = newId();
      const profileId = "";
      this.active = { taskId, catalogId: row.id, profileId, cancel: false, taskType: "source_scan" };
      const hooks = {
        onProgress: (p: Partial<TaskProgress> & { phase: string }) => {
          this.emitTask(
            p.state === "done" || p.state === "cancelled" || p.state === "error"
              ? "task.finished"
              : "task.progress",
            this.taskSnapshot(
              taskId,
              row.id,
              profileId,
              (p.state as TaskProgress["state"]) ?? "running",
              p.phase,
              p.progress,
              p.message,
            ),
          );
        },
        shouldCancel: () => this.active?.cancel === true && this.active.taskId === taskId,
        isPaused: () => this.paused,
      };
      try {
        await enrichPending(db, this.dataDir, row.id, row.root_path, hooks, this.priorityIds);
        const revision = (
          db.prepare(`SELECT COALESCE(MAX(revision), 0) AS r FROM change_log`).get() as { r: number }
        ).r;
        this.onEvent({
          type: "catalog.changed",
          profileId,
          revision,
          hints: ["metadata"],
          reset: false,
        });
      } catch (e) {
        console.error(`[catalogue] enrich backlog failed for ${row.id}:`, e);
      } finally {
        if (this.active?.taskId === taskId) this.active = null;
      }
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused && this.active?.taskType === "brute_unlock") {
      this.active.brutePause = true;
    }
  }

  isPaused(): boolean {
    return this.paused;
  }

  setPriority(ids: string[]): void {
    this.priorityIds = ids.slice(0, 200);
  }

  ensureCatalog(rootPath: string): {
    catalogId: string;
    reused: boolean;
    rootPath: string;
    offline: boolean;
  } {
    if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
      const err = new Error("Path is not a directory");
      (err as Error & { code: string }).code = "invalid";
      throw err;
    }
    const created = findOrCreateCatalog(this.registry, rootPath);
    this.getCatalogDb(created.catalogId);
    return {
      catalogId: created.catalogId,
      reused: created.reused,
      rootPath: created.rootPath,
      offline: !fs.existsSync(created.rootPath),
    };
  }

  ensureBackup(rootPath: string): {
    catalogId: string;
    reused: boolean;
    rootPath: string;
    kind: string;
    locked: boolean;
    indexesLibraryMedia: boolean;
  } {
    const detected = detectBackupRoot(rootPath);
    if (!detected) {
      const err = new Error("Path is not a recognized backup or export");
      (err as Error & { code: string }).code = "invalid";
      throw err;
    }
    const created = findOrCreateCatalog(this.registry, rootPath);
    const db = this.getCatalogDb(created.catalogId);
    db.prepare(
      `INSERT INTO meta(key, value) VALUES ('location_kind', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(detected.kind);
    db.prepare(
      `INSERT INTO meta(key, value) VALUES ('backup_locked', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(detected.locked ? "1" : "0");
    return {
      catalogId: created.catalogId,
      reused: created.reused,
      rootPath: created.rootPath,
      kind: detected.kind,
      locked: detected.locked,
      indexesLibraryMedia: detected.indexesLibraryMedia,
    };
  }

  listPeople(profileId: string): Array<{ id: string; name: string; photoCount: number }> {
    const overlay = this.getOverlayDb(profileId);
    const rows = overlay.prepare(`SELECT id, name FROM person ORDER BY name`).all() as Array<{
      id: string;
      name: string;
    }>;
    return rows.map((r) => {
      const count = (
        overlay
          .prepare(`SELECT COUNT(*) AS c FROM face_assignment WHERE person_id = ?`)
          .get(r.id) as { c: number }
      ).c;
      return { id: r.id, name: r.name, photoCount: count };
    });
  }

  createPerson(profileId: string, name: string): { id: string; name: string } {
    const overlay = this.getOverlayDb(profileId);
    const id = newId();
    overlay
      .prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, ?)`)
      .run(id, name.trim() || "Person", Date.now());
    return { id, name: name.trim() || "Person" };
  }

  renamePerson(profileId: string, id: string, name: string): void {
    this.getOverlayDb(profileId)
      .prepare(`UPDATE person SET name = ? WHERE id = ?`)
      .run(name.trim(), id);
  }

  deletePerson(profileId: string, id: string): void {
    const overlay = this.getOverlayDb(profileId);
    overlay.prepare(`UPDATE face_assignment SET person_id = NULL, status = 'unassigned' WHERE person_id = ?`).run(id);
    overlay.prepare(`DELETE FROM person WHERE id = ?`).run(id);
  }

  bumpMountCount(catalogId: string, delta: number): number {
    const next = Math.max(0, getMountCount(this.registry, catalogId) + delta);
    setMountCount(this.registry, catalogId, next);
    return next;
  }

  reconcileMountCounts(counts: Array<{ catalogId: string; mountCount: number }>): { updated: number } {
    return reconcileMountCounts(this.registry, counts);
  }

  catalogInfo(catalogId: string) {
    const row = getCatalog(this.registry, catalogId);
    if (!row) return null;
    const offline = !fs.existsSync(row.root_path);
    const db = this.getCatalogDb(catalogId);
    const fileCount = (
      db.prepare(`SELECT COUNT(*) AS c FROM file WHERE missing = 0`).get() as { c: number }
    ).c;
    const backupKind = this.getMeta(catalogId, "location_kind");
    const backupLocked = this.getMeta(catalogId, "backup_locked") === "1";
    return {
      catalogId,
      rootPath: row.root_path,
      normalizedPath: row.normalized_path,
      offline,
      mountCount: getMountCount(this.registry, catalogId),
      fileCount,
      backupKind,
      backupLocked,
    };
  }

  getMeta(catalogId: string, key: string): string | null {
    const row = this.getCatalogDb(catalogId)
      .prepare(`SELECT value FROM meta WHERE key = ?`)
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setMeta(catalogId: string, key: string, value: string): void {
    this.getCatalogDb(catalogId)
      .prepare(
        `INSERT INTO meta(key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  nestedBackups(folderPath: string): Promise<Array<{ path: string; kind: string; locked: boolean; label: string }>> {
    // Exclude the folder itself — caller already mounts that path. Children only.
    return findNestedBackupRoots(folderPath, { includeRoot: false }).then((rows) =>
      rows.map((n) => ({
        path: n.path,
        kind: n.detection.kind,
        locked: n.detection.locked,
        label: n.detection.label,
      })),
    );
  }

  detectBackup(folderPath: string): {
    kind: string;
    locked: boolean;
    label: string;
    indexesLibraryMedia: boolean;
  } | null {
    const hit = detectBackupRoot(folderPath);
    if (!hit) return null;
    return {
      kind: hit.kind,
      locked: hit.locked,
      label: hit.label,
      indexesLibraryMedia: hit.indexesLibraryMedia,
    };
  }

  phoneBrowserForCatalog(catalogId: string): PhoneBrowserPayload {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const kind = (info.backupKind as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    return phoneBrowserPayload(
      this.getCatalogDb(catalogId),
      info.rootPath,
      kind ?? undefined,
      this.dataDir,
      catalogId,
    );
  }

  phoneCategoryList(
    catalogId: string,
    category: PhoneBrowserCategory,
    search?: string,
  ): PhoneListItem[] {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const kind = (info.backupKind as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    const mediaRoot = mediaRootFor(this.getCatalogDb(catalogId), this.dataDir, catalogId, info.rootPath);
    return listPhoneCategory(category, {
      backupRoot: info.rootPath,
      mediaRoot,
      kind,
      search,
      catalogDb: this.getCatalogDb(catalogId),
    });
  }

  phoneChatMessages(catalogId: string, chatId: string, opts: { beforeId?: string; limit?: number } = {}) {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const mediaRoot = mediaRootFor(this.getCatalogDb(catalogId), this.dataDir, catalogId, info.rootPath);
    return listChatMessages(chatId, {
      backupRoot: info.rootPath,
      mediaRoot,
      beforeId: opts.beforeId,
      limit: opts.limit,
    });
  }

  phoneAppChats(catalogId: string, app: "whatsapp" | "telegram") {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const mediaRoot = mediaRootFor(this.getCatalogDb(catalogId), this.dataDir, catalogId, info.rootPath);
    return listAppChats(app, { backupRoot: info.rootPath, mediaRoot });
  }

  phoneAppFiles(catalogId: string, appId: string, subpath?: string) {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const mediaRoot = mediaRootFor(this.getCatalogDb(catalogId), this.dataDir, catalogId, info.rootPath);
    return listAppFiles(appId, { backupRoot: info.rootPath, mediaRoot, subpath });
  }

  phoneAppFilePath(catalogId: string, appId: string, filePath: string): string | null {
    const info = this.catalogInfo(catalogId);
    if (!info) return null;
    const mediaRoot = mediaRootFor(this.getCatalogDb(catalogId), this.dataDir, catalogId, info.rootPath);
    return resolveAppFilePath(appId, filePath, { mediaRoot });
  }

  async unlockBackupMount(opts: {
    catalogId: string;
    profileId: string;
    locationId: string;
    password: string;
    rememberPassword: boolean;
  }): Promise<{ ok: boolean; task?: TaskProgress }> {
    const info = this.catalogInfo(opts.catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const kind = (this.getMeta(opts.catalogId, "location_kind") as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    if (!kind) throw Object.assign(new Error("not a backup"), { code: "invalid" });
    const ok = await tryBackupPassword(kind, info.rootPath, opts.password);
    if (!ok) return { ok: false };
    this.setMeta(opts.catalogId, "backup_locked", "0");
    // Store in the encrypted overlay when the user asked to remember, or whenever we
    // need the password for the follow-on extract/decrypt during rescan.
    if (opts.password && (opts.rememberPassword || kind === "android_ab" || kind === "ios" || kind === "ios_legacy")) {
      setRememberedPassword(this.getOverlayDb(opts.profileId), this.dataDir, opts.locationId, opts.password);
    }
    const task = await this.rescan(opts.catalogId, opts.profileId, {
      unlockPassword: opts.password || undefined,
      locationId: opts.locationId,
    });
    return { ok: true, task };
  }

  async bruteUnlockMount(opts: {
    catalogId: string;
    profileId: string;
    locationId: string;
    seedPasswords: string[];
    resume?: boolean;
  }): Promise<TaskProgress> {
    const info = this.catalogInfo(opts.catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const kind = (this.getMeta(opts.catalogId, "location_kind") as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    if (!kind) throw Object.assign(new Error("not a backup"), { code: "invalid" });
    if (this.active) {
      return this.taskSnapshot(
        this.active.taskId,
        opts.catalogId,
        opts.profileId,
        "running",
        "brute_unlock",
        undefined,
        undefined,
        this.active.taskType,
      );
    }
    const overlay = this.getOverlayDb(opts.profileId);
    const remembered = getRememberedPassword(overlay, this.dataDir, opts.locationId);
    const seeds = [...opts.seedPasswords];
    if (remembered) seeds.push(remembered);
    const fingerprint = seedFingerprint(seeds);
    let checkpoint = opts.resume ? getUnlockCheckpoint(overlay, opts.locationId) : null;
    if (checkpoint && checkpoint.seedFingerprint !== fingerprint) checkpoint = null;

    const taskId = newId();
    this.active = {
      taskId,
      catalogId: opts.catalogId,
      profileId: opts.profileId,
      cancel: false,
      taskType: "brute_unlock",
      locationId: opts.locationId,
      brutePause: false,
    };
    const emit = (state: TaskProgress["state"], phase: string, progress?: number, message?: string) => {
      const t = this.taskSnapshot(
        taskId,
        opts.catalogId,
        opts.profileId,
        state,
        phase,
        progress,
        message,
        "brute_unlock",
      );
      this.emitTask(state === "done" || state === "error" || state === "cancelled" ? "task.finished" : "task.progress", t);
    };
    emit("running", "brute_unlock", 0, "Starting password search");

    void (async () => {
      try {
        const outcome = await runBruteForce({
          kind,
          rootPath: info.rootPath,
          seeds,
          checkpoint,
          shouldCancel: () => this.active?.taskId === taskId && this.active.cancel === true,
          shouldPause: () => this.active?.taskId === taskId && this.active.brutePause === true,
          onProgress: (p) => {
            const pct = p.total ? Math.round((p.tried / p.total) * 100) : 0;
            const sample = p.currentSample ? ` · sample ${p.currentSample}` : "";
            emit("running", `brute_${p.tier}`, pct, `${p.tier}: ${p.tried}/${p.total}${sample}`);
            setUnlockCheckpoint(overlay, opts.locationId, {
              locationId: opts.locationId,
              tier: p.tier,
              tried: p.tried,
              total: p.total,
              status: "running",
              seedFingerprint: fingerprint,
              updatedAt: Date.now(),
            });
          },
        });
        if (outcome.found) {
          this.setMeta(opts.catalogId, "backup_locked", "0");
          setRememberedPassword(overlay, this.dataDir, opts.locationId, outcome.password);
          setUnlockCheckpoint(overlay, opts.locationId, null);
          emit("done", "unlocked", 100, "Password found");
          await this.rescan(opts.catalogId, opts.profileId, {
            unlockPassword: outcome.password,
            locationId: opts.locationId,
          });
          return;
        }
        if (outcome.found === false && "paused" in outcome && outcome.paused) {
          setUnlockCheckpoint(overlay, opts.locationId, {
            locationId: opts.locationId,
            tier: outcome.tier,
            tried: outcome.tried,
            total: outcome.total,
            status: "paused",
            seedFingerprint: fingerprint,
            updatedAt: Date.now(),
          });
          emit("paused", "brute_paused", undefined, "Paused — resume to continue");
          return;
        }
        if (outcome.found === false && "cancelled" in outcome && outcome.cancelled) {
          emit("cancelled", "brute_cancelled", undefined, "Cancelled");
          return;
        }
        setUnlockCheckpoint(overlay, opts.locationId, null);
        emit("done", "brute_exhausted", 100, "No password found");
      } catch (e) {
        emit("error", "brute_error", undefined, e instanceof Error ? e.message : "brute failed");
      } finally {
        if (this.active?.taskId === taskId) this.active = null;
      }
    })();

    return this.taskSnapshot(taskId, opts.catalogId, opts.profileId, "running", "brute_unlock", 0, undefined, "brute_unlock");
  }

  sendCopyPlanForMounts(opts: {
    mounts: Array<{ catalogId: string; rootPath: string; kind: string }>;
    fileIds: string[];
    destCatalogId: string;
    destRelative: string;
    mode: "move" | "copy";
  }): SendCopyPlan & { items: Array<{ fileId: string; catalogId: string; from: string; to: string; copyOnly: boolean }> } {
    const destMount = opts.mounts.find((m) => m.catalogId === opts.destCatalogId);
    if (!destMount) throw Object.assign(new Error("dest catalog unknown"), { code: "invalid" });
    const items: SendCopyPlan["items"] = [];
    for (const fileId of opts.fileIds) {
      for (const mount of opts.mounts) {
        const db = this.getCatalogDb(mount.catalogId);
        const row = db
          .prepare(`SELECT id, relative_path, name FROM file WHERE id = ? AND missing = 0`)
          .get(fileId) as { id: string; relative_path: string; name: string } | undefined;
        if (!row) continue;
        const backupSource =
          mount.kind === "backup" ||
          mount.kind === "takeout" ||
          mount.kind === "icloud_stub" ||
          !!this.getMeta(mount.catalogId, "location_kind");
        const copyOnly = backupSource || mount.catalogId !== opts.destCatalogId;
        const mediaRoot =
          this.mediaRootForCatalog(mount.catalogId) ?? mount.rootPath;
        const from = path.join(mediaRoot, row.relative_path);
        const to = path.join(destMount.rootPath, opts.destRelative, row.name);
        items.push({
          fileId: row.id,
          catalogId: mount.catalogId,
          from,
          to,
          copyOnly,
        });
        break;
      }
    }
    const forceCopy = items.some((i) => i.copyOnly);
    return {
      items,
      destRelative: opts.destRelative,
      mode: forceCopy ? "copy" : opts.mode,
    };
  }

  sendCopyApply(profileId: string, destCatalogId: string, plan: SendCopyPlan) {
    const info = this.catalogInfo(destCatalogId);
    if (!info || info.offline) throw Object.assign(new Error("offline"), { code: "invalid" });
    const result = applySendCopyPlan({
      catalogDb: this.getCatalogDb(destCatalogId),
      rootPath: info.rootPath,
      plan,
      profileId,
    });
    this.onEvent({
      type: "catalog.changed",
      profileId,
      revision: 0,
      hints: plan.mode === "move" ? ["move"] : ["add"],
      reset: true,
    });
    return result;
  }

  async rescan(
    catalogId: string,
    profileId: string,
    opts: { incremental?: boolean; unlockPassword?: string; locationId?: string } = {},
  ): Promise<TaskProgress> {
    const info = this.catalogInfo(catalogId);
    if (!info) {
      const err = new Error("not_found");
      (err as Error & { code: string }).code = "not_found";
      throw err;
    }
    if (info.offline) {
      const err = new Error("Location offline");
      (err as Error & { code: string }).code = "invalid";
      throw err;
    }
    if (this.active && this.active.catalogId === catalogId) {
      return this.taskSnapshot(this.active.taskId, catalogId, profileId, "running", "indexing");
    }

    const taskId = newId();
    this.active = { taskId, catalogId, profileId, cancel: false, taskType: "source_scan" };
    const task = this.taskSnapshot(taskId, catalogId, profileId, "running", "discovering");
    this.emitTask("task.progress", task);

    const db = this.getCatalogDb(catalogId);
    const hooks = {
      onProgress: (p: Partial<TaskProgress> & { phase: string }) => {
        const t = this.taskSnapshot(
          taskId,
          catalogId,
          profileId,
          (p.state as TaskProgress["state"]) ?? "running",
          p.phase,
          p.progress,
          p.message,
        );
        this.emitTask(p.state === "done" || p.state === "cancelled" || p.state === "error" ? "task.finished" : "task.progress", t);
        if (p.phase === "discover-ready") {
          const revision = (
            db.prepare(`SELECT COALESCE(MAX(revision), 0) AS r FROM change_log`).get() as {
              r: number;
            }
          ).r;
          this.onEvent({
            type: "catalog.changed",
            profileId,
            revision,
            hints: ["add"],
            reset: !opts.incremental,
          });
        }
      },
      shouldCancel: () => this.active?.cancel === true && this.active.taskId === taskId,
      isPaused: () => this.paused,
    };

    void (async () => {
      try {
        const locationKind = this.getMeta(catalogId, "location_kind") as BackupKind | null;
        const locked = this.getMeta(catalogId, "backup_locked") === "1";
        let mediaRoot = info.rootPath;

        if (locationKind && locked) {
          hooks.onProgress({
            phase: "discover-ready",
            progress: 100,
            message: "Backup locked — unlock to index",
            state: "done",
          });
        } else if (locationKind) {
          const password =
            opts.unlockPassword ||
            (opts.locationId
              ? getRememberedPassword(this.getOverlayDb(profileId), this.dataDir, opts.locationId)
              : null) ||
            undefined;
          const materialized = await materializeBackupForScan({
            kind: locationKind,
            backupRoot: info.rootPath,
            dataDir: this.dataDir,
            catalogId,
            password: password || undefined,
            onProgress: (message) =>
              hooks.onProgress({ phase: "discovering", progress: 0.05, message }),
          });
          mediaRoot = materialized.mediaRoot;
          this.setMeta(catalogId, "media_root", mediaRoot);
          if (materialized.skipLibraryMedia) {
            // Takeout / iCloud stub: mark any prior media missing, do not walk.
            const prior = db.prepare(`SELECT relative_path FROM file`).all() as {
              relative_path: string;
            }[];
            const mark = db.prepare(`UPDATE file SET missing = 1 WHERE relative_path = ?`);
            for (const row of prior) mark.run(row.relative_path);
            hooks.onProgress({
              phase: "discover-ready",
              progress: 0.55,
              message: "No library media for this backup kind",
            });
          } else {
            await discoverFolder(db, mediaRoot, DEFAULT_IGNORE_NAMES, hooks, {
              entries: materialized.entries,
              classify: materialized.classify,
            });
          }
        } else {
          await discoverFolder(db, info.rootPath, DEFAULT_IGNORE_NAMES, hooks);
        }
        if (!hooks.shouldCancel()) {
          await enrichPending(
            db,
            this.dataDir,
            catalogId,
            mediaRoot,
            hooks,
            this.priorityIds,
          );
        }
        if (!hooks.shouldCancel() && locationKind && (locationKind === "ios" || locationKind === "ios_legacy")) {
          try {
            applyPhotosSqliteFallback(db, info.rootPath);
          } catch (e) {
            console.error("[scan] Photos.sqlite fallback failed", e);
          }
        }
        if (
          !hooks.shouldCancel() &&
          locationKind &&
          locationKind !== "takeout" &&
          locationKind !== "icloud_stub"
        ) {
          try {
            linkMessageAttachments(db, info.rootPath, this.dataDir, catalogId);
          } catch (e) {
            console.error("[scan] message link failed", e);
          }
        }
        const revision = (
          db.prepare(`SELECT COALESCE(MAX(revision), 0) AS r FROM change_log`).get() as {
            r: number;
          }
        ).r;
        this.onEvent({
          type: "catalog.changed",
          profileId,
          revision,
          hints: ["metadata"],
          reset: false,
        });
      } catch (e) {
        const t = this.taskSnapshot(
          taskId,
          catalogId,
          profileId,
          "error",
          "error",
          undefined,
          e instanceof Error ? e.message : "scan failed",
        );
        this.emitTask("task.finished", t);
      } finally {
        if (this.active?.taskId === taskId) this.active = null;
      }
    })();

    return task;
  }

  cancelActive(taskId?: string): boolean {
    if (!this.active) return false;
    if (taskId && this.active.taskId !== taskId) return false;
    this.active.cancel = true;
    return true;
  }

  query(
    catalogIds: string[],
    profileId: string,
    filter: QueryFilter,
    restriction: RestrictionLevel,
  ): QueryResult {
    const overlay = this.getOverlayDb(profileId);
    let effective = { ...filter };
    if (filter.smartAlbumId) {
      const smart = getSmartAlbumFilter(overlay, filter.smartAlbumId);
      if (smart) effective = { ...smart, ...filter, smartAlbumId: undefined };
    }

    if (effective.recentlyDeleted) {
      const deleted = listRecentlyDeleted(overlay, profileId);
      return {
        items: deleted.map((d) => ({
          id: d.fileId,
          catalogId: d.catalogId,
          relativePath: d.originalRelativePath,
          name: d.name,
          kind: "photo" as const,
          size: 0,
          mtime: d.trashedAt,
          width: null,
          height: null,
          duration: null,
          captureTime: null,
          rating: null,
          caption: null,
          notes: null,
          tags: [],
          archived: false,
          gpsLat: null,
          gpsLon: null,
          missing: true,
          raw: false,
          hasThumb: false,
          nsfw: false,
        })),
        total: deleted.length,
        revision: 0,
      };
    }

    const identity = {
      ...effective,
      offset: undefined,
      limit: undefined,
      mostRecentN: undefined,
    };
    const cacheKey = JSON.stringify({
      catalogIds: [...new Set(catalogIds)].sort(),
      profileId,
      restriction,
      filter: identity,
    });
    const catalogStamp = [...new Set(catalogIds)]
      .sort()
      .map((id) => dbStamp(this.getCatalogDb(id)))
      .join("|");
    const overlayStamp = dbStamp(overlay);

    let merged: ItemSummary[];
    let revision = 0;
    let mapPoints: Array<{ id: string; lat: number; lon: number }>;
    const cached = this.browseCache;
    const catalogFresh =
      !!cached &&
      (cached.catalogStamp === catalogStamp || Date.now() - cached.at < BROWSE_CACHE_MS);
    if (cached && cached.key === cacheKey && cached.overlayStamp === overlayStamp && catalogFresh) {
      merged = cached.items;
      revision = cached.revision;
      mapPoints = cached.mapPoints;
    } else {
      merged = [];
      mapPoints = [];
      const seenCatalogs = new Set<string>();
      for (const catalogId of catalogIds) {
        if (seenCatalogs.has(catalogId)) continue;
        seenCatalogs.add(catalogId);
        const db = this.getCatalogDb(catalogId);
        const part = queryCatalog(
          db,
          overlay,
          catalogId,
          { ...effective, mostRecentN: undefined, limit: 100000, offset: 0 },
          restriction,
        );
        merged.push(...part.items);
        revision = Math.max(revision, part.revision);
        if (part.mapPoints) mapPoints.push(...part.mapPoints);
      }

      const sort = effective.sort ?? "newest";
      merged.sort((a, b) => {
        if (sort === "name") return a.name.localeCompare(b.name);
        if (sort === "oldest") return a.mtime - b.mtime;
        if (sort === "rating-desc") return (b.rating ?? 0) - (a.rating ?? 0);
        return b.mtime - a.mtime;
      });
      if (mapPoints.length > 5000) mapPoints = mapPoints.slice(0, 5000);
      this.browseCache = {
        key: cacheKey,
        catalogStamp,
        overlayStamp,
        at: Date.now(),
        items: merged,
        mapPoints,
        revision,
      };
    }

    const offset = effective.mostRecentN ? 0 : Math.max(effective.offset ?? 0, 0);
    let limit = effective.limit ?? 100;
    if (effective.mostRecentN) limit = effective.mostRecentN;
    limit = Math.min(Math.max(limit, 1), 10_000);
    const page = merged.slice(offset, offset + limit);
    return {
      items: page,
      total: merged.length,
      revision,
      mapPoints,
    };
  }

  getFile(
    catalogId: string,
    profileId: string,
    fileId: string,
    restriction: RestrictionLevel = "block_nsfw",
  ): ItemSummary | null {
    return getItem(
      this.getCatalogDb(catalogId),
      this.getOverlayDb(profileId),
      catalogId,
      fileId,
      restriction,
    );
  }

  getFileDetail(
    catalogId: string,
    profileId: string,
    fileId: string,
    restriction: RestrictionLevel = "block_nsfw",
  ): ItemDetail | null {
    return getItemDetail(
      this.getCatalogDb(catalogId),
      this.getOverlayDb(profileId),
      catalogId,
      fileId,
      restriction,
    );
  }

  // —— Stacks ——
  getStack(profileId: string, stackId: string): StackSummary | null {
    return getStack(this.getOverlayDb(profileId), stackId);
  }
  createStack(profileId: string, fileIds: string[]): StackSummary {
    return createStack(this.getOverlayDb(profileId), fileIds);
  }
  setStackCover(profileId: string, stackId: string, coverFileId: string): void {
    setStackCover(this.getOverlayDb(profileId), stackId, coverFileId);
  }
  addToStack(profileId: string, stackId: string, fileIds: string[]): void {
    addToStack(this.getOverlayDb(profileId), stackId, fileIds);
  }
  removeFromStack(profileId: string, stackId: string, fileIds: string[]): void {
    removeFromStack(this.getOverlayDb(profileId), stackId, fileIds);
  }
  dissolveStack(profileId: string, stackId: string): void {
    dissolveStack(this.getOverlayDb(profileId), stackId);
  }

  // —— Albums ——
  albums(profileId: string): AlbumSummary[] {
    return listAlbums(this.getOverlayDb(profileId));
  }
  createAlbum(profileId: string, name: string): AlbumSummary {
    return createAlbum(this.getOverlayDb(profileId), name);
  }
  renameAlbum(profileId: string, id: string, name: string): void {
    renameAlbum(this.getOverlayDb(profileId), id, name);
  }
  deleteAlbum(profileId: string, id: string): void {
    deleteAlbum(this.getOverlayDb(profileId), id);
  }
  setAlbumCover(profileId: string, id: string, coverFileId: string | null): void {
    setAlbumCover(this.getOverlayDb(profileId), id, coverFileId);
  }
  reorderAlbums(profileId: string, orderedIds: string[]): void {
    reorderAlbums(this.getOverlayDb(profileId), orderedIds);
  }
  addAlbumItems(
    profileId: string,
    albumId: string,
    items: Array<{ fileId: string; catalogId: string }>,
  ): void {
    addAlbumItems(this.getOverlayDb(profileId), albumId, items);
  }
  removeAlbumItems(profileId: string, albumId: string, fileIds: string[]): void {
    removeAlbumItems(this.getOverlayDb(profileId), albumId, fileIds);
  }
  collections(profileId: string): CollectionSummary[] {
    return listCollections(this.getOverlayDb(profileId));
  }
  createCollection(profileId: string, name: string): CollectionSummary {
    return createCollection(this.getOverlayDb(profileId), name);
  }
  deleteCollection(profileId: string, id: string): void {
    deleteCollection(this.getOverlayDb(profileId), id);
  }
  setCollectionAlbums(profileId: string, id: string, albumIds: string[]): void {
    setCollectionAlbums(this.getOverlayDb(profileId), id, albumIds);
  }
  smartAlbums(profileId: string): SmartAlbumSummary[] {
    return listSmartAlbums(this.getOverlayDb(profileId));
  }
  createSmartAlbum(profileId: string, name: string, filter: QueryFilter): SmartAlbumSummary {
    return createSmartAlbum(this.getOverlayDb(profileId), name, filter);
  }
  updateSmartAlbum(
    profileId: string,
    id: string,
    patch: { name?: string; filter?: QueryFilter },
  ): void {
    updateSmartAlbum(this.getOverlayDb(profileId), id, patch);
  }
  deleteSmartAlbum(profileId: string, id: string): void {
    deleteSmartAlbum(this.getOverlayDb(profileId), id);
  }

  // —— Overlays ——
  patchItem(profileId: string, fileId: string, patch: OverlayPatch): void {
    patchOverlay(this.getOverlayDb(profileId), fileId, patch);
  }
  batchPatch(profileId: string, fileIds: string[], patch: OverlayPatch): void {
    const overlay = this.getOverlayDb(profileId);
    if (patch.dateShiftMs != null) {
      batchOverlay(overlay, fileIds, patch, (fileId) => this.effectiveCaptureMs(fileId));
      return;
    }
    batchOverlay(overlay, fileIds, patch);
  }

  private effectiveCaptureMs(fileId: string): number {
    for (const [, overlay] of this.overlays) {
      const o = overlay
        .prepare(`SELECT date_override FROM overlay WHERE file_id = ?`)
        .get(fileId) as { date_override: number | null } | undefined;
      if (o?.date_override != null) return o.date_override;
    }
    const rows = this.registry
      .prepare(`SELECT id FROM catalog_registry`)
      .all() as { id: string }[];
    for (const { id } of rows) {
      const row = this.getCatalogDb(id)
        .prepare(`SELECT capture_time, mtime FROM file WHERE id = ? AND missing = 0`)
        .get(fileId) as { capture_time: number | null; mtime: number } | undefined;
      if (row) return row.capture_time ?? row.mtime;
    }
    return Date.now();
  }
  tagSuggestions(profileId: string, prefix = ""): string[] {
    return listTagSuggestions(this.getOverlayDb(profileId), prefix);
  }
  setNsfwFlag(catalogId: string, fileId: string, flagged: boolean): void {
    this.getCatalogDb(catalogId)
      .prepare(
        `INSERT INTO nsfw_cache(file_id, flagged, score, method) VALUES (?, ?, ?, 'manual')
         ON CONFLICT(file_id) DO UPDATE SET flagged = excluded.flagged, method = 'manual'`,
      )
      .run(fileId, flagged ? 1 : 0, flagged ? 1 : 0);
  }

  // —— Trash ——
  trash(
    profileId: string,
    items: Array<{ catalogId: string; fileId: string }>,
  ): RecentlyDeletedItem[] {
    const overlay = this.getOverlayDb(profileId);
    const out: RecentlyDeletedItem[] = [];
    const byCatalog = new Map<string, string[]>();
    for (const it of items) {
      const list = byCatalog.get(it.catalogId) ?? [];
      list.push(it.fileId);
      byCatalog.set(it.catalogId, list);
    }
    for (const [catalogId, fileIds] of byCatalog) {
      const info = this.catalogInfo(catalogId);
      if (!info) continue;
      out.push(
        ...trashFiles({
          catalogDb: this.getCatalogDb(catalogId),
          overlayDb: overlay,
          dataDir: this.dataDir,
          catalogId,
          rootPath: info.rootPath,
          profileId,
          fileIds,
          mode: "holding",
        }),
      );
    }
    this.onEvent({
      type: "catalog.changed",
      profileId,
      revision: 0,
      hints: ["remove"],
      reset: items.length > 500,
    });
    return out;
  }

  listDeleted(profileId: string): RecentlyDeletedItem[] {
    return listRecentlyDeleted(this.getOverlayDb(profileId), profileId);
  }

  restore(profileId: string, deletedId: string): { ok: boolean; message?: string } {
    const overlay = this.getOverlayDb(profileId);
    const row = overlay
      .prepare(`SELECT catalog_id FROM recently_deleted WHERE id = ?`)
      .get(deletedId) as { catalog_id: string } | undefined;
    if (!row) return { ok: false, message: "Not found" };
    const info = this.catalogInfo(row.catalog_id);
    if (!info) return { ok: false, message: "Catalog missing" };
    const result = restoreDeleted({
      catalogDb: this.getCatalogDb(row.catalog_id),
      overlayDb: overlay,
      rootPath: info.rootPath,
      deletedId,
    });
    if (result.ok) {
      this.onEvent({
        type: "catalog.changed",
        profileId,
        revision: 0,
        hints: ["add"],
      });
    }
    return result;
  }

  permanentDelete(profileId: string, deletedId: string): void {
    const overlay = this.getOverlayDb(profileId);
    const row = overlay
      .prepare(`SELECT catalog_id FROM recently_deleted WHERE id = ?`)
      .get(deletedId) as { catalog_id: string } | undefined;
    if (!row) return;
    permanentDelete({
      catalogDb: this.getCatalogDb(row.catalog_id),
      overlayDb: overlay,
      deletedId,
    });
  }

  // —— Upload ——
  startUpload(batch: Omit<UploadBatch, "files" | "state"> & { files: UploadFileProgress[] }): UploadBatch {
    const full: UploadBatch & { cancel: boolean } = {
      ...batch,
      state: "running",
      cancel: false,
    };
    this.uploads.set(full.id, full);
    this.onEvent({ type: "upload.progress", upload: { ...full } });
    return full;
  }

  async uploadFileBytes(opts: {
    uploadId: string;
    index: number;
    relativePath: string;
    bytes: Buffer;
  }): Promise<UploadFileProgress> {
    const batch = this.uploads.get(opts.uploadId);
    if (!batch) {
      const err = new Error("Upload not found");
      (err as Error & { code: string }).code = "not_found";
      throw err;
    }
    if (batch.cancel || batch.state === "cancelled") {
      const file: UploadFileProgress = {
        name: opts.relativePath,
        relativePath: opts.relativePath,
        state: "cancelled",
      };
      return file;
    }
    const info = this.catalogInfo(batch.catalogId);
    if (!info || info.offline) {
      const file: UploadFileProgress = {
        name: path.basename(opts.relativePath),
        relativePath: opts.relativePath,
        state: "failure",
        message: "Location offline",
      };
      batch.files[opts.index] = file;
      this.onEvent({ type: "upload.progress", upload: { ...batch } });
      return file;
    }

    batch.files[opts.index] = {
      name: path.basename(opts.relativePath),
      relativePath: opts.relativePath,
      state: "uploading",
    };
    this.onEvent({ type: "upload.progress", upload: { ...batch } });

    if (batch.cancel) {
      batch.files[opts.index] = {
        name: path.basename(opts.relativePath),
        relativePath: opts.relativePath,
        state: "cancelled",
      };
      this.onEvent({ type: "upload.progress", upload: { ...batch } });
      return batch.files[opts.index];
    }

    const result = await ingestUploadFile({
      catalogDb: this.getCatalogDb(batch.catalogId),
      catalogId: batch.catalogId,
      rootPath: info.rootPath,
      dataDir: this.dataDir,
      relativeUnderUploads: opts.relativePath,
      bytes: opts.bytes,
      duplicatePolicy: batch.duplicatePolicy,
    });

    const file: UploadFileProgress = {
      name: path.basename(opts.relativePath),
      relativePath: result.relativePath ?? opts.relativePath,
      state: result.state,
      fileId: result.fileId,
      message: result.message,
    };
    batch.files[opts.index] = file;

    if (result.state === "success" && result.fileId && batch.albumId) {
      addAlbumItems(this.getOverlayDb(batch.profileId), batch.albumId, [
        { fileId: result.fileId, catalogId: batch.catalogId },
      ]);
    }

    this.onEvent({ type: "upload.progress", upload: { ...batch } });
    this.onEvent({
      type: "catalog.changed",
      profileId: batch.profileId,
      revision: 0,
      hints: ["add"],
    });
    return file;
  }

  cancelUpload(uploadId: string): boolean {
    const batch = this.uploads.get(uploadId);
    if (!batch) return false;
    batch.cancel = true;
    batch.state = "cancelled";
    for (const f of batch.files) {
      if (f.state === "pending" || f.state === "uploading") f.state = "cancelled";
    }
    this.onEvent({ type: "upload.progress", upload: { ...batch } });
    return true;
  }

  finishUpload(uploadId: string): UploadBatch | null {
    const batch = this.uploads.get(uploadId);
    if (!batch) return null;
    if (batch.state !== "cancelled") batch.state = "done";
    this.onEvent({ type: "upload.progress", upload: { ...batch } });
    return batch;
  }

  // —— Phase 5 editor ——
  getEdit(profileId: string, fileId: string) {
    return getEditProject(this.getOverlayDb(profileId), fileId);
  }

  saveEdit(profileId: string, fileId: string, document: EditDocument) {
    return saveEditProject(this.getOverlayDb(profileId), fileId, document);
  }

  revertEdit(profileId: string, fileId: string): void {
    revertEditProject(this.getOverlayDb(profileId), fileId);
  }

  async exportEdit(
    profileId: string,
    catalogId: string,
    fileId: string,
    mode: ExportMode,
  ): Promise<{ path: string; mode: ExportMode }> {
    const info = this.catalogInfo(catalogId);
    if (!info || info.offline) throw Object.assign(new Error("offline"), { code: "invalid" });
    const row = this.getCatalogDb(catalogId)
      .prepare(`SELECT relative_path, is_raw FROM file WHERE id = ?`)
      .get(fileId) as { relative_path: string; is_raw: number } | undefined;
    if (!row) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const project = getEditProject(this.getOverlayDb(profileId), fileId);
    const source = path.join(info.rootPath, row.relative_path);
    return exportEdited({
      sourcePath: source,
      document: project.document,
      mode,
      rootPath: info.rootPath,
      relativePath: row.relative_path,
      isRaw: !!row.is_raw,
    });
  }

  async rotateFile(
    profileId: string,
    catalogId: string,
    fileId: string,
    degrees: 90 | 180 | 270,
  ): Promise<void> {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const row = this.getCatalogDb(catalogId)
      .prepare(`SELECT relative_path, is_raw, kind FROM file WHERE id = ?`)
      .get(fileId) as { relative_path: string; is_raw: number; kind: string } | undefined;
    if (!row || row.is_raw || row.kind !== "photo") {
      throw Object.assign(new Error("unsupported"), { code: "invalid" });
    }
    const abs = path.join(info.rootPath, row.relative_path);
    await rotateInPlace(abs, degrees);
    invalidateFileCaches(this.getCatalogDb(catalogId), this.dataDir, catalogId, fileId);
    this.audit(catalogId, profileId, "rotate", fileId, { degrees });
  }

  async straightenFile(
    profileId: string,
    catalogId: string,
    fileId: string,
    degrees: number,
  ): Promise<void> {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const row = this.getCatalogDb(catalogId)
      .prepare(`SELECT relative_path, is_raw, kind FROM file WHERE id = ?`)
      .get(fileId) as { relative_path: string; is_raw: number; kind: string } | undefined;
    if (!row || row.is_raw || row.kind !== "photo") {
      throw Object.assign(new Error("unsupported"), { code: "invalid" });
    }
    const abs = path.join(info.rootPath, row.relative_path);
    await straightenInPlace(abs, degrees);
    invalidateFileCaches(this.getCatalogDb(catalogId), this.dataDir, catalogId, fileId);
    this.audit(catalogId, profileId, "straighten", fileId, { degrees });
  }

  async repairFile(profileId: string, catalogId: string, fileId: string) {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const row = this.getCatalogDb(catalogId)
      .prepare(`SELECT relative_path, is_raw, kind FROM file WHERE id = ?`)
      .get(fileId) as { relative_path: string; is_raw: number; kind: string } | undefined;
    if (!row || row.is_raw || row.kind !== "photo") {
      throw Object.assign(new Error("unsupported"), { code: "invalid" });
    }
    const abs = path.join(info.rootPath, row.relative_path);
    const result = await repairInPlace(abs);
    if (result.ok) {
      invalidateFileCaches(this.getCatalogDb(catalogId), this.dataDir, catalogId, fileId);
      this.audit(catalogId, profileId, "repair", fileId, {});
    }
    return result;
  }

  async resolveEditedMedia(
    catalogId: string,
    profileId: string,
    fileId: string,
  ): Promise<{ path: string; contentType: string } | null> {
    const info = this.catalogInfo(catalogId);
    if (!info) return null;
    const row = this.getCatalogDb(catalogId)
      .prepare(`SELECT relative_path FROM file WHERE id = ? AND missing = 0`)
      .get(fileId) as { relative_path: string } | undefined;
    if (!row) return null;
    const source = path.join(info.rootPath, row.relative_path);
    const edited = await ensureEditedRender({
      dataDir: this.dataDir,
      catalogId,
      fileId,
      sourcePath: source,
      overlay: this.getOverlayDb(profileId),
    });
    if (!edited) return null;
    return { path: edited, contentType: "image/jpeg" };
  }

  // —— Phase 6 tools ——
  scanDuplicates(
    catalogId: string,
    opts: {
      similar?: boolean;
      threshold?: number;
      keepMode?: "largest" | "oldest" | "newest";
    } = {},
  ): DuplicateGroup[] {
    const db = this.getCatalogDb(catalogId);
    const keepMode = opts.keepMode ?? "largest";
    const exact = findExactDuplicates(db).map((g) => ({
      ...g,
      keeperId: pickKeeper(db, g.fileIds, keepMode),
    }));
    if (!opts.similar) return exact;
    const similar = findSimilarDuplicates(db, opts.threshold ?? 8, keepMode);
    return [...exact, ...similar];
  }

  similarTo(catalogId: string, fileId: string): string[] {
    return findSimilarTo(this.getCatalogDb(catalogId), fileId);
  }

  pickDuplicateKeeper(
    catalogId: string,
    fileIds: string[],
    policy: "largest" | "oldest" | "newest",
  ): string {
    return pickKeeper(this.getCatalogDb(catalogId), fileIds, policy);
  }

  organizePlan(catalogId: string, mode: OrganizeMode): OrganizePlan {
    return buildOrganizePlan(this.getCatalogDb(catalogId), mode);
  }

  organizeApply(profileId: string, catalogId: string, plan: OrganizePlan) {
    const info = this.catalogInfo(catalogId);
    if (!info || info.offline) throw Object.assign(new Error("offline"), { code: "invalid" });
    const result = applyOrganizePlan({
      catalogDb: this.getCatalogDb(catalogId),
      rootPath: info.rootPath,
      plan,
      profileId,
    });
    this.onEvent({
      type: "catalog.changed",
      profileId,
      revision: 0,
      hints: ["move"],
      reset: true,
    });
    return result;
  }

  exportLibrary(catalogId: string, outDir: string, fileIds?: string[]) {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    return exportLibraryPackage({
      catalogDb: this.getCatalogDb(catalogId),
      rootPath: info.rootPath,
      outDir,
      fileIds,
    });
  }

  listTasks(): TaskProgress[] {
    const active =
      this.active != null
        ? [
            this.taskSnapshot(
              this.active.taskId,
              this.active.catalogId,
              this.active.profileId,
              "running",
              this.active.taskType || "source_scan",
              undefined,
              undefined,
              this.active.taskType || "source_scan",
            ),
          ]
        : [];
    return [...active, ...this.recentTasks];
  }

  clearCatalogCache(catalogId: string, category: string): void {
    clearCacheCategory(this.dataDir, this.getCatalogDb(catalogId), catalogId, category);
    if (category === "thumbnails" || category === "heic") {
      const info = this.catalogInfo(catalogId);
      if (info && !info.offline) {
        void this.enrichBacklog([{ id: catalogId, root_path: info.rootPath }]);
      }
    }
  }

  /** Resolve a file id across open / registry catalogs. */
  locateFile(fileId: string): {
    catalogId: string;
    absPath: string;
    relativePath: string;
    readOnly: boolean;
  } | null {
    const rows = this.registry
      .prepare(`SELECT id, root_path FROM catalog_registry`)
      .all() as { id: string; root_path: string }[];
    for (const row of rows) {
      const db = this.getCatalogDb(row.id);
      const file = db
        .prepare(`SELECT relative_path FROM file WHERE id = ? AND missing = 0`)
        .get(fileId) as { relative_path: string } | undefined;
      if (!file) continue;
      const kind =
        (
          db.prepare(`SELECT value FROM meta WHERE key = 'location_kind'`).get() as
            | { value: string }
            | undefined
        )?.value ?? "folder";
      const locked =
        (
          db.prepare(`SELECT value FROM meta WHERE key = 'backup_locked'`).get() as
            | { value: string }
            | undefined
        )?.value === "1";
      const mediaRootMeta =
        (
          db.prepare(`SELECT value FROM meta WHERE key = 'media_root'`).get() as
            | { value: string }
            | undefined
        )?.value ?? null;
      const mediaRoot = resolveCatalogMediaRoot(this.dataDir, row.id, row.root_path, mediaRootMeta);
      const readOnly =
        locked ||
        kind === "backup" ||
        kind === "ios" ||
        kind === "ios_legacy" ||
        kind === "android_ab" ||
        kind === "android_tree" ||
        kind === "smart_switch" ||
        kind === "takeout" ||
        kind === "icloud_stub";
      return {
        catalogId: row.id,
        absPath: path.join(mediaRoot, file.relative_path),
        relativePath: file.relative_path,
        readOnly,
      };
    }
    return null;
  }

  async embedItems(
    profileId: string,
    fileIds: string[],
    writeGps = false,
  ): Promise<Array<{ id: string; ok: boolean; message?: string }>> {
    const { embedMetadataIntoFile } = await import("./embed.js");
    const overlay = this.getOverlayDb(profileId);
    const results: Array<{ id: string; ok: boolean; message?: string }> = [];
    for (const id of fileIds) {
      const loc = this.locateFile(id);
      if (!loc) {
        results.push({ id, ok: false, message: "missing" });
        continue;
      }
      const row = overlay
        .prepare(
          `SELECT caption, notes, rating, date_override, gps_lat, gps_lon, gps_cleared FROM overlay WHERE file_id = ?`,
        )
        .get(id) as
        | {
            caption: string | null;
            notes: string | null;
            rating: number | null;
            date_override: number | null;
            gps_lat: number | null;
            gps_lon: number | null;
            gps_cleared: number;
          }
        | undefined;
      const tags = (
        overlay
          .prepare(`SELECT tag FROM overlay_tag WHERE file_id = ? AND kind = 'user'`)
          .all(id) as { tag: string }[]
      ).map((t) => t.tag);
      const result = await embedMetadataIntoFile(
        loc.absPath,
        {
          caption: row?.caption,
          notes: row?.notes,
          rating: row?.rating,
          dateTaken: row?.date_override,
          tags,
          gpsLat: row?.gps_cleared ? null : row?.gps_lat,
          gpsLon: row?.gps_cleared ? null : row?.gps_lon,
          writeGps,
        },
        loc.readOnly,
      );
      if (result.ok) this.audit(loc.catalogId, profileId, "embed", id, { writeGps });
      results.push({ id, ok: result.ok, message: result.message });
    }
    return results;
  }

  listReviewFaces(
    profileId: string,
    filter = "unassigned",
  ): Array<{ id: string; fileId: string; status: string; personId: string | null }> {
    const overlay = this.getOverlayDb(profileId);
    const catalogs = this.registry
      .prepare(`SELECT id FROM catalog_registry`)
      .all() as { id: string }[];
    const out: Array<{ id: string; fileId: string; status: string; personId: string | null }> = [];
    for (const { id: catalogId } of catalogs) {
      const faces = this.getCatalogDb(catalogId)
        .prepare(`SELECT id, file_id FROM face_detection ORDER BY created_at DESC LIMIT 500`)
        .all() as { id: string; file_id: string }[];
      for (const f of faces) {
        const assignment = overlay
          .prepare(`SELECT person_id, status FROM face_assignment WHERE face_id = ?`)
          .get(f.id) as { person_id: string | null; status: string } | undefined;
        const status = assignment?.status ?? "unassigned";
        if (filter === "unassigned" && status !== "unassigned") continue;
        if (filter === "assigned" && status !== "assigned") continue;
        if (filter === "suggested" && status !== "suggested") continue;
        if (filter === "uncertain" && status !== "uncertain") continue;
        out.push({
          id: f.id,
          fileId: f.file_id,
          status,
          personId: assignment?.person_id ?? null,
        });
      }
    }
    return out.slice(0, 200);
  }

  assignFacePerson(profileId: string, faceId: string, personId: string): void {
    const overlay = this.getOverlayDb(profileId);
    const person = overlay.prepare(`SELECT id FROM person WHERE id = ?`).get(personId);
    if (!person) throw Object.assign(new Error("Person not found"), { code: "not_found" });
    assignFacePersonInOverlay(overlay, faceId, personId);
  }

  rejectFacePerson(profileId: string, faceId: string, personId: string): void {
    const overlay = this.getOverlayDb(profileId);
    rejectFacePersonInOverlay(overlay, faceId, personId);
  }

  /**
   * Auto-assign hook used by AI preview/assign jobs; skips excluded persons and already-assigned faces.
   */
  autoAssignFace(profileId: string, faceId: string, personId: string): boolean {
    const overlay = this.getOverlayDb(profileId);
    return tryAutoAssignFaceInOverlay(overlay, faceId, personId);
  }

  ingestFaceDetections(
    catalogId: string,
    profileId: string,
    faces: Array<{
      id?: string;
      fileId: string;
      x: number;
      y: number;
      w: number;
      h: number;
      embedding?: Buffer | null;
      tier?: string;
    }>,
  ): number {
    const db = this.getCatalogDb(catalogId);
    const overlay = this.getOverlayDb(profileId);
    const insert = db.prepare(
      `INSERT OR REPLACE INTO face_detection(id, file_id, x, y, w, h, embedding, tier, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const assign = overlay.prepare(
      `INSERT OR IGNORE INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
       VALUES (?, NULL, 'unassigned', NULL, '[]')`,
    );
    let n = 0;
    for (const face of faces) {
      const id = face.id || newId();
      insert.run(
        id,
        face.fileId,
        face.x,
        face.y,
        face.w,
        face.h,
        face.embedding ?? null,
        face.tier ?? "essential",
        Date.now(),
      );
      assign.run(id);
      n += 1;
    }
    return n;
  }

  startGeocodeJob(
    catalogId: string,
    profileId: string,
    baseUrl?: string,
  ): TaskProgress {
    const info = this.catalogInfo(catalogId);
    if (!info || info.offline) throw Object.assign(new Error("offline"), { code: "invalid" });
    if (this.active) {
      return this.taskSnapshot(
        this.active.taskId,
        this.active.catalogId,
        this.active.profileId,
        "running",
        this.active.taskType || "source_scan",
      );
    }
    const taskId = newId();
    this.active = {
      taskId,
      catalogId,
      profileId,
      cancel: false,
      taskType: "geocode",
    };
    const task = this.taskSnapshot(taskId, catalogId, profileId, "running", "geocode", 0, "Geocoding");
    this.emitTask("task.progress", task);
    void (async () => {
      try {
        const { geocodeFileRow } = await import("./geocode.js");
        const db = this.getCatalogDb(catalogId);
        const rows = db
          .prepare(
            `SELECT id, file_gps_lat, file_gps_lon FROM file
             WHERE missing = 0 AND file_gps_lat IS NOT NULL AND file_gps_lon IS NOT NULL
               AND (place_country IS NULL OR place_city IS NULL)
             LIMIT 2000`,
          )
          .all() as Array<{ id: string; file_gps_lat: number; file_gps_lon: number }>;
        let done = 0;
        for (const row of rows) {
          if (this.active?.cancel && this.active.taskId === taskId) break;
          while (this.paused) await new Promise((r) => setTimeout(r, 300));
          await geocodeFileRow(db, row.id, row.file_gps_lat, row.file_gps_lon, baseUrl);
          done += 1;
          if (done % 10 === 0) {
            this.emitTask(
              "task.progress",
              this.taskSnapshot(
                taskId,
                catalogId,
                profileId,
                "running",
                "geocode",
                done / Math.max(1, rows.length),
                `${done}/${rows.length}`,
              ),
            );
          }
        }
        const finished = this.taskSnapshot(
          taskId,
          catalogId,
          profileId,
          this.active?.cancel ? "cancelled" : "done",
          "geocode",
          1,
          `Geocoded ${done}`,
        );
        this.recentTasks.unshift(finished);
        this.recentTasks = this.recentTasks.slice(0, 40);
        this.emitTask("task.finished", finished);
      } catch (e) {
        const finished = this.taskSnapshot(
          taskId,
          catalogId,
          profileId,
          "error",
          "geocode",
          0,
          e instanceof Error ? e.message : "geocode failed",
        );
        this.recentTasks.unshift(finished);
        this.emitTask("task.finished", finished);
      } finally {
        if (this.active?.taskId === taskId) this.active = null;
      }
    })();
    return task;
  }

  listEmptyFolders(catalogId: string): string[] {
    const info = this.catalogInfo(catalogId);
    if (!info) return [];
    return scanEmptyFolderPaths(info.rootPath);
  }

  removeEmptyFolders(catalogId: string, paths?: string[]): { removed: number; errors: string[] } {
    const info = this.catalogInfo(catalogId);
    if (!info) return { removed: 0, errors: ["not_found"] };
    const rel = paths?.length ? paths : scanEmptyFolderPaths(info.rootPath);
    return removeListedEmptyFolders(info.rootPath, rel);
  }

  startRepairScan(catalogId: string, profileId: string): TaskProgress {
    const info = this.catalogInfo(catalogId);
    if (!info || info.offline) throw Object.assign(new Error("offline"), { code: "invalid" });
    if (this.active) {
      return this.taskSnapshot(
        this.active.taskId,
        this.active.catalogId,
        this.active.profileId,
        "running",
        this.active.taskType || "source_scan",
      );
    }
    const taskId = newId();
    this.active = {
      taskId,
      catalogId,
      profileId,
      cancel: false,
      taskType: "repair_scan",
    };
    const task = this.taskSnapshot(taskId, catalogId, profileId, "running", "repairing", 0, undefined, "repair_scan");
    this.emitTask("task.progress", task);
    const db = this.getCatalogDb(catalogId);
    const rows = db
      .prepare(
        `SELECT id, relative_path FROM file WHERE missing = 0 AND kind = 'photo' AND extension IN ('.jpg','.jpeg','.png')`,
      )
      .all() as Array<{ id: string; relative_path: string }>;
    void (async () => {
      let done = 0;
      let fixed = 0;
      const errors: string[] = [];
      for (const row of rows) {
        if (this.active?.cancel) break;
        const abs = path.join(info.rootPath, row.relative_path);
        const r = await repairInPlace(abs);
        if (r.ok) fixed += 1;
        else if (r.message) errors.push(`${row.relative_path}: ${r.message}`);
        done += 1;
        const t = this.taskSnapshot(
          taskId,
          catalogId,
          profileId,
          "running",
          "repairing",
          done / Math.max(1, rows.length),
          `Repaired ${fixed} of ${done}`,
          "repair_scan",
        );
        this.emitTask("task.progress", t);
      }
      const final = this.taskSnapshot(
        taskId,
        catalogId,
        profileId,
        this.active?.cancel ? "cancelled" : "done",
        "finished",
        1,
        JSON.stringify({ fixed, total: rows.length, errors: errors.slice(0, 20) }),
        "repair_scan",
      );
      this.emitTask("task.finished", final);
      if (this.active?.taskId === taskId) this.active = null;
    })();
    return task;
  }

  startStraightenJob(
    catalogId: string,
    profileId: string,
    degrees: number,
    fileIds: string[],
  ): TaskProgress {
    const info = this.catalogInfo(catalogId);
    if (!info || info.offline) throw Object.assign(new Error("offline"), { code: "invalid" });
    if (this.active) {
      return this.taskSnapshot(
        this.active.taskId,
        this.active.catalogId,
        this.active.profileId,
        "running",
        this.active.taskType || "source_scan",
      );
    }
    const taskId = newId();
    this.active = { taskId, catalogId, profileId, cancel: false, taskType: "straighten_batch" };
    const task = this.taskSnapshot(
      taskId,
      catalogId,
      profileId,
      "running",
      "straightening",
      0,
      undefined,
      "straighten_batch",
    );
    this.emitTask("task.progress", task);
    void (async () => {
      let done = 0;
      for (const fileId of fileIds) {
        if (this.active?.cancel) break;
        try {
          await this.straightenFile(profileId, catalogId, fileId, degrees);
        } catch {
          /* continue */
        }
        done += 1;
        this.emitTask(
          "task.progress",
          this.taskSnapshot(
            taskId,
            catalogId,
            profileId,
            "running",
            "straightening",
            done / Math.max(1, fileIds.length),
            `${done}/${fileIds.length}`,
            "straighten_batch",
          ),
        );
      }
      this.emitTask(
        "task.finished",
        this.taskSnapshot(
          taskId,
          catalogId,
          profileId,
          this.active?.cancel ? "cancelled" : "done",
          "finished",
          1,
          JSON.stringify({ count: done, degrees }),
          "straighten_batch",
        ),
      );
      if (this.active?.taskId === taskId) this.active = null;
    })();
    return task;
  }

  getCharacterSheets(profileId: string, personId: string): CharacterSheet[] {
    return listCharacterSheets(this.getOverlayDb(profileId), personId);
  }

  addCharacterSheet(profileId: string, personId: string, label: string, era?: string | null) {
    return createCharacterSheet(this.getOverlayDb(profileId), personId, label, era);
  }

  patchCharacterSheet(
    profileId: string,
    sheetId: string,
    patch: Partial<Pick<CharacterSheet, "label" | "era" | "active" | "slots">>,
  ) {
    return updateCharacterSheet(this.getOverlayDb(profileId), sheetId, patch);
  }

  async buildCharacterSheetSlots(profileId: string, catalogId: string, personId: string, sheetId: string) {
    const overlay = this.getOverlayDb(profileId);
    const sheet = overlay
      .prepare(`SELECT slots_json FROM character_sheet WHERE id = ?`)
      .get(sheetId) as { slots_json: string } | undefined;
    if (!sheet) return null;
    const slots = autoFillSlots(
      overlay,
      this.getCatalogDb(catalogId),
      personId,
      JSON.parse(sheet.slots_json),
    );
    return updateCharacterSheet(overlay, sheetId, { slots });
  }

  async exportCharacterSheet(profileId: string, catalogId: string, sheetId: string) {
    const overlay = this.getOverlayDb(profileId);
    const row = overlay
      .prepare(
        `SELECT id, person_id, label, era, active, slots_json, created_at FROM character_sheet WHERE id = ?`,
      )
      .get(sheetId) as
      | {
          id: string;
          person_id: string;
          label: string;
          era: string | null;
          active: number;
          slots_json: string;
          created_at: number;
        }
      | undefined;
    if (!row) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const sheet: CharacterSheet = {
      id: row.id,
      personId: row.person_id,
      label: row.label,
      era: row.era,
      active: !!row.active,
      slots: JSON.parse(row.slots_json),
      createdAt: row.created_at,
    };
    const out = await exportCharacterSheetPng({
      overlay,
      catalogDb: this.getCatalogDb(catalogId),
      rootPath: info.rootPath,
      dataDir: this.dataDir,
      profileId,
      sheet,
    });
    return { path: out };
  }

  private audit(
    catalogId: string,
    profileId: string,
    action: string,
    fileId: string,
    detail: Record<string, unknown>,
  ): void {
    this.getCatalogDb(catalogId)
      .prepare(
        `INSERT INTO audit_event(id, time, profile_id, action, file_id, detail_json) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(newId(), Date.now(), profileId, action, fileId, JSON.stringify(detail));
  }

  private sweepAll(): void {
    for (const [, overlay] of this.overlays) {
      sweepExpired(overlay, this.catalogs);
    }
  }

  mediaRootForCatalog(catalogId: string): string | null {
    const info = this.catalogInfo(catalogId);
    if (!info) return null;
    return resolveCatalogMediaRoot(
      this.dataDir,
      catalogId,
      info.rootPath,
      this.getMeta(catalogId, "media_root"),
    );
  }

  resolveMediaPath(
    catalogId: string,
    fileId: string,
    variant: "original" | "thumb" | "preview" | "edited",
  ): { path: string; contentType: string; videoCodec?: string | null } | null {
    const info = this.catalogInfo(catalogId);
    if (!info || info.offline) return null;
    const row = this.getCatalogDb(catalogId)
      .prepare(
        `SELECT relative_path, name, kind, has_thumb, video_codec FROM file WHERE id = ? AND missing = 0`,
      )
      .get(fileId) as
      | {
          relative_path: string;
          name: string;
          kind: string;
          has_thumb: number;
          video_codec: string | null;
        }
      | undefined;
    if (!row) return null;
    if (variant === "thumb" || variant === "preview") {
      const thumb = path.join(cacheDir(this.dataDir, catalogId), `${fileId}.jpg`);
      if (fs.existsSync(thumb)) return { path: thumb, contentType: "image/jpeg" };
      if (variant === "thumb") return null;
    }
    if (needsImageProxy(row.name) && (variant === "original" || variant === "preview")) {
      const heicJpeg = path.join(this.dataDir, "caches", catalogId, "heic", `${fileId}.jpg`);
      if (fs.existsSync(heicJpeg)) return { path: heicJpeg, contentType: "image/jpeg" };
      const thumb = path.join(cacheDir(this.dataDir, catalogId), `${fileId}.jpg`);
      if (fs.existsSync(thumb)) return { path: thumb, contentType: "image/jpeg" };
    }
    const mediaRoot = this.mediaRootForCatalog(catalogId) ?? info.rootPath;
    const abs = path.join(mediaRoot, row.relative_path);
    if (!fs.existsSync(abs)) return null;
    return {
      path: abs,
      contentType: guessContentType(row.name),
      videoCodec: row.video_codec ?? null,
    };
  }

  relink(catalogId: string, newPath: string): { sample: string[] } {
    if (!fs.existsSync(newPath) || !fs.statSync(newPath).isDirectory()) {
      const err = new Error("invalid path");
      (err as Error & { code: string }).code = "invalid";
      throw err;
    }
    updateCatalogRoot(this.registry, catalogId, newPath);
    const db = this.getCatalogDb(catalogId);
    const sample = (
      db.prepare(`SELECT relative_path FROM file ORDER BY mtime DESC LIMIT 5`).all() as {
        relative_path: string;
      }[]
    ).map((r) => r.relative_path);
    return { sample };
  }

  purge(catalogId: string): void {
    stopWatch(catalogId);
    const db = this.catalogs.get(catalogId);
    if (db) {
      db.close();
      this.catalogs.delete(catalogId);
    }
    purgeCatalog(this.registry, this.dataDir, catalogId);
  }

  enableWatch(catalogId: string, profileId: string): void {
    const info = this.catalogInfo(catalogId);
    if (!info || info.offline) return;
    watchMount(this, catalogId, info.rootPath, profileId);
  }

  disableWatch(catalogId: string): void {
    stopWatch(catalogId);
  }

  shutdown(): void {
    stopAllWatches();
    for (const db of this.catalogs.values()) db.close();
    for (const db of this.overlays.values()) db.close();
    this.registry.close();
  }

  private getCatalogDb(catalogId: string): CatalogDb {
    let db = this.catalogs.get(catalogId);
    if (!db) {
      db = openCatalogDb(this.dataDir, catalogId);
      this.catalogs.set(catalogId, db);
    }
    return db;
  }

  private getOverlayDb(profileId: string): CatalogDb {
    let db = this.overlays.get(profileId);
    if (!db) {
      db = openOverlayDb(this.dataDir, profileId);
      this.overlays.set(profileId, db);
      sweepExpired(db, this.catalogs);
    }
    return db;
  }

  private taskSnapshot(
    id: string,
    catalogId: string,
    profileId: string,
    state: TaskProgress["state"],
    phase: string,
    progress?: number,
    message?: string,
    type: TaskProgress["type"] = "source_scan",
  ): TaskProgress {
    return {
      id,
      profileId,
      track: "catalogue",
      type,
      state,
      phase,
      progress,
      message: message ?? `${catalogId}:${phase}`,
      cancelable: true,
    };
  }

  private emitTask(type: "task.progress" | "task.finished", task: TaskProgress): void {
    this.onEvent({ type, task });
    this.recentTasks = [
      task,
      ...this.recentTasks.filter((t) => t.id !== task.id),
    ].slice(0, 40);
  }
}

function guessContentType(name: string): string {
  const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
  switch (ext) {
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".bmp":
    case ".dib":
      return "image/bmp";
    case ".heic":
      return "image/heic";
    case ".heif":
      return "image/heif";
    case ".mp4":
    case ".m4v":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mp3":
      return "audio/mpeg";
    default:
      return "application/octet-stream";
  }
}
