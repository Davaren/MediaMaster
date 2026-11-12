import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_IGNORE_NAMES,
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
import { enrichPending } from "./enrich.js";
import { batchOverlay, listTagSuggestions, patchOverlay, type OverlayPatch } from "./overlays.js";
import { getItem, getItemDetail, queryCatalog } from "./query.js";
import {
  findOrCreateCatalog,
  getCatalog,
  getMountCount,
  openRegistry,
  purgeCatalog,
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
import { findExactDuplicates, pickKeeper, type DuplicateGroup } from "./duplicates.js";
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
import { applyOrganizePlan, buildOrganizePlan, type OrganizeMode, type OrganizePlan } from "./organize.js";
import { ingestUploadFile } from "./upload.js";
import { stopAllWatches, stopWatch, watchMount } from "./watch.js";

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
};

export class CatalogService {
  readonly dataDir: string;
  readonly registry: RegistryDb;
  private catalogs = new Map<string, CatalogDb>();
  private overlays = new Map<string, CatalogDb>();
  private paused = false;
  private active: ActiveScan | null = null;
  private priorityIds: string[] = [];
  private uploads = new Map<string, UploadBatch & { cancel: boolean }>();
  onEvent: ProgressListener = () => undefined;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.registry = openRegistry(dataDir);
    // Assumption Q23: expire Recently deleted at start
    this.sweepAll();
    setInterval(() => this.sweepAll(), 60 * 60 * 1000).unref?.();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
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

  bumpMountCount(catalogId: string, delta: number): number {
    const next = Math.max(0, getMountCount(this.registry, catalogId) + delta);
    setMountCount(this.registry, catalogId, next);
    return next;
  }

  catalogInfo(catalogId: string) {
    const row = getCatalog(this.registry, catalogId);
    if (!row) return null;
    const offline = !fs.existsSync(row.root_path);
    const db = this.getCatalogDb(catalogId);
    const fileCount = (
      db.prepare(`SELECT COUNT(*) AS c FROM file WHERE missing = 0`).get() as { c: number }
    ).c;
    return {
      catalogId,
      rootPath: row.root_path,
      normalizedPath: row.normalized_path,
      offline,
      mountCount: getMountCount(this.registry, catalogId),
      fileCount,
    };
  }

  async rescan(
    catalogId: string,
    profileId: string,
    opts: { incremental?: boolean } = {},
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
    this.active = { taskId, catalogId, profileId, cancel: false };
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
        await discoverFolder(db, info.rootPath, DEFAULT_IGNORE_NAMES, hooks);
        if (!hooks.shouldCancel()) {
          await enrichPending(
            db,
            this.dataDir,
            catalogId,
            info.rootPath,
            hooks,
            this.priorityIds,
          );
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

    const merged: ItemSummary[] = [];
    let revision = 0;
    const mapPoints: Array<{ id: string; lat: number; lon: number }> = [];
    for (const catalogId of catalogIds) {
      const db = this.getCatalogDb(catalogId);
      const part = queryCatalog(db, overlay, catalogId, {
        ...effective,
        limit: 100000,
        offset: 0,
      }, restriction);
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
    const offset = effective.offset ?? 0;
    let limit = effective.limit ?? 100;
    if (effective.mostRecentN) {
      limit = effective.mostRecentN;
    }
    const page = merged.slice(offset, offset + limit);
    return {
      items: page,
      total: merged.length,
      revision,
      mapPoints: mapPoints.length > 5000 ? mapPoints.slice(0, 5000) : mapPoints,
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
    batchOverlay(this.getOverlayDb(profileId), fileIds, patch);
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
  scanDuplicates(catalogId: string): DuplicateGroup[] {
    return findExactDuplicates(this.getCatalogDb(catalogId));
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

  resolveMediaPath(
    catalogId: string,
    fileId: string,
    variant: "original" | "thumb" | "preview" | "edited",
  ): { path: string; contentType: string } | null {
    const info = this.catalogInfo(catalogId);
    if (!info || info.offline) return null;
    const row = this.getCatalogDb(catalogId)
      .prepare(`SELECT relative_path, name, kind, has_thumb FROM file WHERE id = ? AND missing = 0`)
      .get(fileId) as
      | { relative_path: string; name: string; kind: string; has_thumb: number }
      | undefined;
    if (!row) return null;
    if (variant === "thumb" || variant === "preview") {
      const thumb = path.join(cacheDir(this.dataDir, catalogId), `${fileId}.jpg`);
      if (fs.existsSync(thumb)) return { path: thumb, contentType: "image/jpeg" };
      if (variant === "thumb") return null;
    }
    const abs = path.join(info.rootPath, row.relative_path);
    if (!fs.existsSync(abs)) return null;
    return { path: abs, contentType: guessContentType(row.name) };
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
  ): TaskProgress {
    return {
      id,
      profileId,
      track: "catalogue",
      type: "source_scan",
      state,
      phase,
      progress,
      message: message ?? `${catalogId}:${phase}`,
      cancelable: true,
    };
  }

  private emitTask(type: "task.progress" | "task.finished", task: TaskProgress): void {
    this.onEvent({ type, task });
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
    case ".mp4":
      return "video/mp4";
    case ".mov":
      return "video/quicktime";
    case ".mp3":
      return "audio/mpeg";
    default:
      return "application/octet-stream";
  }
}
