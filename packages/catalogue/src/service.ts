import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_IGNORE_NAMES,
  newId,
  type ItemSummary,
  type QueryFilter,
  type QueryResult,
  type RestrictionLevel,
  type TaskProgress,
} from "@mediamaster/shared";
import { openCatalogDb, openOverlayDb, cacheDir, type CatalogDb } from "./db/catalog.js";
import { enrichPending } from "./enrich.js";
import { getItem, queryCatalog } from "./query.js";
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
import { stopAllWatches, stopWatch, watchMount } from "./watch.js";

export type ProgressListener = (event: {
  type: "task.progress" | "task.finished" | "catalog.changed";
  task?: TaskProgress;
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
  onEvent: ProgressListener = () => undefined;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.registry = openRegistry(dataDir);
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
    if (filter.locationId) {
      // locationId is mount id on gateway; here catalogIds already filtered
    }
    const overlay = this.getOverlayDb(profileId);
    const merged: ItemSummary[] = [];
    let revision = 0;
    let total = 0;
    for (const catalogId of catalogIds) {
      const db = this.getCatalogDb(catalogId);
      const part = queryCatalog(db, overlay, catalogId, {
        ...filter,
        limit: (filter.limit ?? 100) + (filter.offset ?? 0),
        offset: 0,
      }, restriction);
      merged.push(...part.items);
      total += part.total;
      revision = Math.max(revision, part.revision);
    }

    const sort = filter.sort ?? "newest";
    merged.sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name);
      if (sort === "oldest") return a.mtime - b.mtime;
      if (sort === "rating-desc") return (b.rating ?? 0) - (a.rating ?? 0);
      return b.mtime - a.mtime;
    });
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 100;
    return {
      items: merged.slice(offset, offset + limit),
      total,
      revision,
    };
  }

  getFile(catalogId: string, profileId: string, fileId: string): ItemSummary | null {
    return getItem(this.getCatalogDb(catalogId), this.getOverlayDb(profileId), catalogId, fileId);
  }

  resolveMediaPath(
    catalogId: string,
    fileId: string,
    variant: "original" | "thumb" | "preview",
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
