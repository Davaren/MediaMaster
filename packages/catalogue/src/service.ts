import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_IGNORE_NAMES,
  isNsfwContentTag,
  needsImageProxy,
  newId,
  NSFW_CONTENT_TAGS,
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
import { writeDisplayJpeg, writePhotoThumbnail } from "./imageDecode.js";
import { batchOverlay, listTagSuggestions, patchOverlay, type OverlayPatch } from "./overlays.js";
import { fileIdsForPersonIds, getItem, getItemDetail, queryCatalog, queryPersonPreview } from "./query.js";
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
  healSkippedIosBackupFiles,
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
import { exportPhoneBackupForensic } from "./backups/phoneExport.js";
import { linkLivePhotos } from "./livePhotos.js";
import type { IosDecryptContext } from "./backups/iosDecrypt.js";
import { phoneBrowserPayload, type PhoneBrowserPayload } from "./backups/phoneBrowser.js";
import {
  getPhoneCalendarEvent,
  getPhoneCall,
  getPhoneContact,
  getPhoneMail,
  getPhoneNote,
  listAppChats,
  listAppFiles,
  listChatMedia,
  listChatMessages,
  listPhoneCategory,
  mediaRootFor,
  resolveAppFilePath,
  resolveMessageOrigin,
  resolveVoicemailAudioPath,
  type MessageOrigin,
  type PhoneCalendarDetail,
  type PhoneCallDetail,
  type PhoneChatMediaResult,
  type PhoneChatMessagesResult,
  type PhoneContactDetail,
  type PhoneListItem,
  type PhoneMailDetail,
  type PhoneNoteDetail,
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
  revertEditProject,
  rotateInPlace,
  saveEditProject,
  straightenInPlace,
} from "./edit.js";
import {
  applyRepairCandidate,
  readRepairManifest,
  recoverFile,
  recoverFileDir,
  writeRepairManifest,
  type RepairManifest,
  type RepairStrategyId,
} from "./repairRecovery.js";
import { exportLibraryPackage, mergeBackupExportPackages } from "./exportLibrary.js";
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
import {
  copyPersonAvatarFile,
  deletePersonAvatarFile,
  ensurePersonAvatarDir,
  facesForFile,
  findFileCatalog,
  listPersonFaces,
  loadFaceCropForId,
  personAvatarPath,
  referencePhotosForPerson,
  type FileFace,
  type PersonFacesSummary,
  type PersonReferencePhoto,
} from "./faceReference.js";
import { FACE_OVERLAP_IOU, facesOverlap } from "./faceGeometry.js";
import { ingestSecureUploadFile, ingestUploadFile } from "./upload.js";
import {
  decryptFileBytes,
  ensureSecureVaultDirs,
  rewrapVaultCrypto,
  setupVaultCrypto,
  unlockVaultCrypto,
  wipeOpenCache,
  secureVaultFilePath,
  secureVaultOpenDir,
  secureVaultThumbPath,
  type SecureVaultRow,
} from "./secureVault.js";
import { stopAllWatches, stopWatch, watchMount } from "./watch.js";
import {
  assignFacePersonInOverlay,
  rejectFacePersonInOverlay,
  tryAutoAssignFaceInOverlay,
  parseExcludedPersonIds,
  markFaceReviewedInOverlay,
  includeFaceBackInOverlay,
  unassignFacePersonInOverlay,
} from "./faceAssignment.js";
import {
  deletePersonFileTagsForPerson,
  listPersonFileTags,
  reassignPersonFileTags,
  tagPersonOnFile as tagPersonOnFileInOverlay,
  untagPersonOnFile as untagPersonOnFileInOverlay,
  type PersonFileTag,
} from "./personFileTag.js";
import {
  LIKENESS_PRESETS,
  base64ToEmbedding,
  bufferToEmbedding,
  cosineSimilarity,
  embeddingToBuffer,
  minReviewSuggestScore,
  personCentroid,
  planFaceClusters,
  isUnnamedPersonName,
  planUnnamedNames,
  rankFaceMatches,
  type LikenessThresholds,
  type PersonMatchCandidate,
} from "./faceCluster.js";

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
  /** In-memory vault DEKs; cleared on lock / process restart. */
  private vaultSessions = new Map<string, Buffer>();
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
    const vaultIds = this.listSecureVaultCatalogIds();
    const rows = (
      this.registry.prepare(`SELECT id, root_path FROM catalog_registry`).all() as {
        id: string;
        root_path: string;
      }[]
    ).filter((r) => !vaultIds.has(r.id));
    void this.enrichBacklog(rows);
  }

  private async enrichBacklog(rows: { id: string; root_path: string }[]): Promise<void> {
    // Round-robin catalogs with a per-pass item cap so one huge backup cannot starve others.
    const slice = 80;
    let progressed = true;
    while (progressed) {
      progressed = false;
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
        progressed = true;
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
          await enrichPending(db, this.dataDir, row.id, row.root_path, hooks, this.priorityIds, {
            maxItems: slice,
          });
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
          console.error(`[catalogue] enrich backlog failed for ${row.id}:`, e);
        } finally {
          if (this.active?.taskId === taskId) this.active = null;
        }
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
    label: string;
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
      label: detected.label,
    };
  }

  listPeople(
    profileId: string,
  ): Array<{
    id: string;
    name: string;
    photoCount: number;
    thumbnailFaceId: string | null;
    hasAvatar: boolean;
  }> {
    const overlay = this.getOverlayDb(profileId);
    const existing = this.collectExistingFaceIds();
    this.pruneOrphanFaceAssignments(overlay, existing);
    const faceCounts = new Map<string, { cnt: number; anyFaceId: string | null }>();
    const assigned = overlay
      .prepare(
        `SELECT person_id, face_id FROM face_assignment
         WHERE status = 'assigned' AND person_id IS NOT NULL`,
      )
      .all() as Array<{ person_id: string; face_id: string }>;
    for (const row of assigned) {
      if (!existing.has(row.face_id)) continue;
      const cur = faceCounts.get(row.person_id) ?? { cnt: 0, anyFaceId: null };
      cur.cnt += 1;
      if (!cur.anyFaceId) cur.anyFaceId = row.face_id;
      faceCounts.set(row.person_id, cur);
    }
    const tagCounts = new Map<string, number>();
    for (const row of overlay
      .prepare(`SELECT person_id, COUNT(*) AS tag_cnt FROM person_file_tag GROUP BY person_id`)
      .all() as Array<{ person_id: string; tag_cnt: number }>) {
      tagCounts.set(row.person_id, row.tag_cnt);
    }
    const rows = overlay
      .prepare(
        `SELECT id, name, thumbnail_face_id, avatar_embedding FROM person ORDER BY name`,
      )
      .all() as Array<{
      id: string;
      name: string;
      thumbnail_face_id: string | null;
      avatar_embedding: Buffer | null;
    }>;
    return rows.map((r) => {
      const faces = faceCounts.get(r.id);
      const photoCount = (faces?.cnt ?? 0) + (tagCounts.get(r.id) ?? 0);
      const thumb =
        r.thumbnail_face_id && existing.has(r.thumbnail_face_id)
          ? r.thumbnail_face_id
          : faces?.anyFaceId ?? null;
      const hasFile = fs.existsSync(personAvatarPath(this.dataDir, profileId, r.id));
      return {
        id: r.id,
        name: r.name,
        photoCount,
        thumbnailFaceId: thumb,
        hasAvatar: hasFile || !!r.avatar_embedding,
      };
    });
  }

  private catalogDbEntries(): Array<{ catalogId: string; db: CatalogDb; rootPath: string }> {
    const rows = this.registry
      .prepare(`SELECT id, root_path FROM catalog_registry`)
      .all() as Array<{ id: string; root_path: string }>;
    return rows.map((row) => ({
      catalogId: row.id,
      db: this.getCatalogDb(row.id),
      rootPath: row.root_path,
    }));
  }

  facesForFile(profileId: string, fileId: string): FileFace[] {
    return facesForFile(this.getOverlayDb(profileId), this.catalogDbEntries(), fileId);
  }

  listPersonTagsForFile(profileId: string, fileId: string): PersonFileTag[] {
    return listPersonFileTags(this.getOverlayDb(profileId), fileId);
  }

  tagPersonOnFile(profileId: string, fileId: string, personId: string): void {
    tagPersonOnFileInOverlay(this.getOverlayDb(profileId), fileId, personId);
  }

  untagPersonOnFile(profileId: string, fileId: string, personId: string): void {
    untagPersonOnFileInOverlay(this.getOverlayDb(profileId), fileId, personId);
  }

  listPersonFaces(profileId: string, personId: string): PersonFacesSummary {
    return listPersonFaces(this.getOverlayDb(profileId), this.catalogDbEntries(), personId);
  }

  referencePhotosForPerson(
    profileId: string,
    personId: string,
    excludeFileId?: string,
  ): PersonReferencePhoto[] {
    return referencePhotosForPerson(
      this.getOverlayDb(profileId),
      this.catalogDbEntries(),
      personId,
      excludeFileId,
    );
  }

  /**
   * Fast path for People detail photo grid — assigned faces and file tags,
   * SQL-limited, no browse cache / full lookup materialization.
   */
  listPersonPhotos(
    profileId: string,
    personId: string,
    opts: { limit?: number; offset?: number; sort?: "newest" | "oldest" } = {},
  ): { items: ItemSummary[]; total: number } {
    const overlay = this.getOverlayDb(profileId);
    const limit = Math.min(Math.max(opts.limit ?? 48, 1), 10_000);
    const offset = Math.max(opts.offset ?? 0, 0);
    const sort = opts.sort === "oldest" ? "oldest" : "newest";
    const entries = this.catalogDbEntries();

    if (entries.length === 1) {
      const { catalogId, db } = entries[0]!;
      return queryPersonPreview(db, overlay, catalogId, personId, { limit, offset, sort });
    }

    const ranked: Array<{ catalogId: string; fileId: string; mtime: number }> = [];
    for (const { catalogId, db } of entries) {
      const fileIds = fileIdsForPersonIds(db, overlay, [personId]);
      if (!fileIds.size) continue;
      const ids = [...fileIds];
      const chunkSize = 900;
      for (let i = 0; i < ids.length; i += chunkSize) {
        const chunk = ids.slice(i, i + chunkSize);
        const placeholders = chunk.map(() => "?").join(",");
        const rows = db
          .prepare(`SELECT id, mtime FROM file WHERE id IN (${placeholders})`)
          .all(...chunk) as Array<{ id: string; mtime: number }>;
        for (const row of rows) {
          ranked.push({ catalogId, fileId: row.id, mtime: row.mtime });
        }
      }
    }
    ranked.sort((a, b) => (sort === "oldest" ? a.mtime - b.mtime : b.mtime - a.mtime));
    const total = ranked.length;
    const page = ranked.slice(offset, offset + limit);
    if (!page.length) return { items: [], total };

    const byCatalog = new Map<string, string[]>();
    for (const row of page) {
      const list = byCatalog.get(row.catalogId) ?? [];
      list.push(row.fileId);
      byCatalog.set(row.catalogId, list);
    }
    const byKey = new Map<string, ItemSummary>();
    for (const { catalogId, db } of entries) {
      const ids = byCatalog.get(catalogId);
      if (!ids?.length) continue;
      const placeholders = ids.map(() => "?").join(",");
      const rows = db
        .prepare(
          `SELECT id, relative_path, name, kind, size, mtime, width, height, duration, capture_time,
                  missing, is_raw, has_thumb
           FROM file WHERE id IN (${placeholders})`,
        )
        .all(...ids) as Array<{
        id: string;
        relative_path: string;
        name: string;
        kind: ItemSummary["kind"];
        size: number;
        mtime: number;
        width: number | null;
        height: number | null;
        duration: number | null;
        capture_time: number | null;
        missing: number;
        is_raw: number;
        has_thumb: number;
      }>;
      for (const r of rows) {
        byKey.set(`${catalogId}:${r.id}`, {
          id: r.id,
          catalogId,
          relativePath: r.relative_path,
          name: r.name,
          kind: r.kind,
          size: r.size,
          mtime: r.mtime,
          width: r.width,
          height: r.height,
          duration: r.duration,
          captureTime: r.capture_time,
          rating: null,
          caption: null,
          notes: null,
          tags: [],
          archived: false,
          gpsLat: null,
          gpsLon: null,
          missing: !!r.missing,
          raw: !!r.is_raw,
          hasThumb: !!r.has_thumb,
          nsfw: false,
        });
      }
    }

    const items = page
      .map((r) => byKey.get(`${r.catalogId}:${r.fileId}`))
      .filter((x): x is ItemSummary => !!x);
    return { items, total };
  }

  async faceCropPng(profileId: string, faceId: string): Promise<{
    buffer: Buffer;
    fileId: string;
    catalogId: string;
  } | null> {
    return loadFaceCropForId({
      dataDir: this.dataDir,
      overlay: this.getOverlayDb(profileId),
      catalogDbs: this.catalogDbEntries(),
      faceId,
    });
  }

  resolveLibraryFile(
    fileId: string,
  ): { catalogId: string; absPath: string; name: string; kind: string } | null {
    const found = findFileCatalog(this.catalogDbEntries(), fileId);
    if (!found) return null;
    const absPath = path.join(found.rootPath, found.relativePath);
    if (!fs.existsSync(absPath)) return null;
    return { catalogId: found.catalogId, absPath, name: found.name, kind: found.kind };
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
    deletePersonFileTagsForPerson(overlay, id);
    overlay.prepare(`DELETE FROM person WHERE id = ?`).run(id);
    deletePersonAvatarFile(this.dataDir, profileId, id);
  }

  /** Delete cluster placeholders named Unnamed / Unnamed N. Faces return to unassigned. */
  deleteUnnamedPeople(profileId: string): { deleted: number } {
    const overlay = this.getOverlayDb(profileId);
    const rows = overlay.prepare(`SELECT id, name FROM person`).all() as Array<{
      id: string;
      name: string;
    }>;
    let deleted = 0;
    for (const row of rows) {
      if (!isUnnamedPersonName(row.name)) continue;
      this.deletePerson(profileId, row.id);
      deleted += 1;
    }
    return { deleted };
  }

  /** Locate a face embedding across open catalogs. */
  private findFaceEmbedding(faceId: string): Float32Array | null {
    for (const { db } of this.catalogDbEntries()) {
      const row = db
        .prepare(`SELECT embedding FROM face_detection WHERE id = ?`)
        .get(faceId) as { embedding: Buffer | null } | undefined;
      if (!row) continue;
      const emb = bufferToEmbedding(row.embedding);
      if (emb) return emb;
    }
    return null;
  }

  private readPersonAvatarSeed(
    overlay: CatalogDb,
    personId: string,
  ): Float32Array | null {
    const row = overlay
      .prepare(`SELECT avatar_embedding FROM person WHERE id = ?`)
      .get(personId) as { avatar_embedding: Buffer | null } | undefined;
    return bufferToEmbedding(row?.avatar_embedding ?? null);
  }

  private loadPersonSeedEmbeddings(overlay: CatalogDb): Map<string, Float32Array> {
    const seeds = new Map<string, Float32Array>();
    const rows = overlay
      .prepare(`SELECT id, avatar_embedding FROM person WHERE avatar_embedding IS NOT NULL`)
      .all() as Array<{ id: string; avatar_embedding: Buffer }>;
    for (const row of rows) {
      const emb = bufferToEmbedding(row.avatar_embedding);
      if (emb) seeds.set(row.id, emb);
    }
    return seeds;
  }

  /**
   * Persist durable avatar seed (embedding + crop) from a face detection.
   * Does not require the face to remain assigned afterward.
   */
  async snapshotPersonAvatar(profileId: string, personId: string, faceId: string): Promise<void> {
    const overlay = this.getOverlayDb(profileId);
    const person = overlay.prepare(`SELECT id FROM person WHERE id = ?`).get(personId);
    if (!person) {
      throw Object.assign(new Error("Person not found"), { code: "not_found" });
    }
    const emb = this.findFaceEmbedding(faceId);
    if (!emb) {
      throw Object.assign(new Error("Face has no embedding to use as avatar seed"), {
        code: "invalid",
      });
    }
    overlay
      .prepare(
        `UPDATE person SET avatar_embedding = ?, avatar_updated_at = ?, thumbnail_face_id = ?
         WHERE id = ?`,
      )
      .run(embeddingToBuffer(emb), Date.now(), faceId, personId);

    try {
      const crop = await loadFaceCropForId({
        dataDir: this.dataDir,
        overlay,
        catalogDbs: this.catalogDbEntries(),
        faceId,
      });
      if (crop?.buffer?.length) {
        ensurePersonAvatarDir(this.dataDir, profileId);
        fs.writeFileSync(personAvatarPath(this.dataDir, profileId, personId), crop.buffer);
      }
    } catch {
      /* crop generation is best-effort; embedding seed is what matching needs */
    }
  }

  async setPersonThumbnailFace(
    profileId: string,
    personId: string,
    faceId: string,
  ): Promise<void> {
    const overlay = this.getOverlayDb(profileId);
    const person = overlay.prepare(`SELECT id FROM person WHERE id = ?`).get(personId);
    if (!person) {
      throw Object.assign(new Error("Person not found"), { code: "not_found" });
    }
    const face = overlay
      .prepare(`SELECT 1 AS ok FROM face_assignment WHERE face_id = ? AND person_id = ?`)
      .get(faceId, personId);
    if (!face) {
      throw Object.assign(new Error("Face is not assigned to this person"), { code: "invalid" });
    }
    await this.snapshotPersonAvatar(profileId, personId, faceId);
  }

  /** Move all assignments from source onto target, then delete source. */
  mergePeople(profileId: string, sourceId: string, targetId: string): void {
    if (sourceId === targetId) {
      throw Object.assign(new Error("Cannot merge a person into themselves"), { code: "invalid" });
    }
    const overlay = this.getOverlayDb(profileId);
    const source = overlay
      .prepare(`SELECT id, avatar_embedding, avatar_updated_at FROM person WHERE id = ?`)
      .get(sourceId) as
      | { id: string; avatar_embedding: Buffer | null; avatar_updated_at: number | null }
      | undefined;
    const target = overlay
      .prepare(`SELECT id, avatar_embedding FROM person WHERE id = ?`)
      .get(targetId) as { id: string; avatar_embedding: Buffer | null } | undefined;
    if (!source || !target) {
      throw Object.assign(new Error("Person not found"), { code: "not_found" });
    }
    overlay
      .prepare(`UPDATE face_assignment SET person_id = ? WHERE person_id = ?`)
      .run(targetId, sourceId);
    reassignPersonFileTags(overlay, sourceId, targetId);
    if (!target.avatar_embedding && source.avatar_embedding) {
      overlay
        .prepare(
          `UPDATE person SET avatar_embedding = ?, avatar_updated_at = ? WHERE id = ?`,
        )
        .run(source.avatar_embedding, source.avatar_updated_at ?? Date.now(), targetId);
      copyPersonAvatarFile(this.dataDir, profileId, sourceId, targetId);
    }
    overlay.prepare(`DELETE FROM person WHERE id = ?`).run(sourceId);
    deletePersonAvatarFile(this.dataDir, profileId, sourceId);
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

  private iosDecryptContext(
    catalogId: string,
    profileId?: string | null,
    locationId?: string | null,
  ): IosDecryptContext | null {
    const info = this.catalogInfo(catalogId);
    if (!info) return null;
    let password: string | null = null;
    if (profileId && locationId) {
      password = getRememberedPassword(this.getOverlayDb(profileId), this.dataDir, locationId);
    }
    return {
      backupRoot: info.rootPath,
      dataDir: this.dataDir,
      catalogId,
      password,
    };
  }

  phoneBrowserForCatalog(
    catalogId: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): PhoneBrowserPayload {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const kind = (info.backupKind as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    return phoneBrowserPayload(
      this.getCatalogDb(catalogId),
      info.rootPath,
      kind ?? undefined,
      this.dataDir,
      catalogId,
      decrypt,
    );
  }

  phoneCategoryList(
    catalogId: string,
    category: PhoneBrowserCategory,
    search?: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): PhoneListItem[] {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const kind = (info.backupKind as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    const mediaRoot = mediaRootFor(this.getCatalogDb(catalogId), this.dataDir, catalogId, info.rootPath);
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    return listPhoneCategory(category, {
      backupRoot: info.rootPath,
      mediaRoot,
      kind,
      search,
      catalogDb: this.getCatalogDb(catalogId),
      decrypt,
    });
  }

  phoneChatMessages(
    catalogId: string,
    chatId: string,
    opts: {
      beforeId?: string;
      afterId?: string;
      aroundId?: string;
      aroundFileId?: string;
      limit?: number;
      profileId?: string;
      locationId?: string;
    } = {},
  ): PhoneChatMessagesResult {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    return listChatMessages(chatId, {
      backupRoot: info.rootPath,
      mediaRoot,
      beforeId: opts.beforeId,
      afterId: opts.afterId,
      aroundId: opts.aroundId,
      aroundFileId: opts.aroundFileId,
      limit: opts.limit,
      catalogDb,
      decrypt,
      dataDir: this.dataDir,
      catalogId,
    });
  }

  phoneResolveMessageOrigin(
    catalogId: string,
    fileId: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): MessageOrigin | null {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    return resolveMessageOrigin(fileId, {
      backupRoot: info.rootPath,
      mediaRoot,
      catalogDb,
      decrypt,
      persist: true,
    });
  }

  phoneChatMedia(
    catalogId: string,
    chatId: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): PhoneChatMediaResult {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    return listChatMedia(chatId, {
      backupRoot: info.rootPath,
      mediaRoot,
      catalogDb,
      decrypt,
      dataDir: this.dataDir,
      catalogId,
    });
  }

  phoneContactDetail(
    catalogId: string,
    contactId: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): PhoneContactDetail {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const kind = (info.backupKind as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    const detail = getPhoneContact(contactId, {
      backupRoot: info.rootPath,
      mediaRoot,
      kind,
      catalogDb,
      decrypt,
    });
    if (!detail) throw Object.assign(new Error("contact not found"), { code: "not_found" });
    return detail;
  }

  phoneNoteDetail(
    catalogId: string,
    noteId: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): PhoneNoteDetail {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const kind = (info.backupKind as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    const detail = getPhoneNote(noteId, {
      backupRoot: info.rootPath,
      mediaRoot,
      kind,
      catalogDb,
      decrypt,
    });
    if (!detail) throw Object.assign(new Error("note not found"), { code: "not_found" });
    return detail;
  }

  phoneCalendarDetail(
    catalogId: string,
    eventId: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): PhoneCalendarDetail {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const kind = (info.backupKind as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    const detail = getPhoneCalendarEvent(eventId, {
      backupRoot: info.rootPath,
      mediaRoot,
      kind,
      catalogDb,
      decrypt,
    });
    if (!detail) throw Object.assign(new Error("calendar event not found"), { code: "not_found" });
    return detail;
  }

  phoneMailDetail(
    catalogId: string,
    mailId: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): PhoneMailDetail {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const kind = (info.backupKind as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    const detail = getPhoneMail(mailId, {
      backupRoot: info.rootPath,
      mediaRoot,
      kind,
      catalogDb,
      decrypt,
    });
    if (!detail) throw Object.assign(new Error("mail not found"), { code: "not_found" });
    return detail;
  }

  phoneCallDetail(
    catalogId: string,
    callId: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): PhoneCallDetail {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const kind = (info.backupKind as BackupKind | null) ?? detectBackupRoot(info.rootPath)?.kind;
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    const detail = getPhoneCall(callId, {
      backupRoot: info.rootPath,
      mediaRoot,
      kind,
      catalogDb,
      decrypt,
    });
    if (!detail) throw Object.assign(new Error("call not found"), { code: "not_found" });
    return detail;
  }

  phoneVoicemailAudioPath(
    catalogId: string,
    voicemailId: string,
    opts: { profileId?: string; locationId?: string } = {},
  ): string | null {
    const info = this.catalogInfo(catalogId);
    if (!info) return null;
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    return resolveVoicemailAudioPath(voicemailId, {
      backupRoot: info.rootPath,
      mediaRoot,
      decrypt,
    });
  }

  phoneAppChats(
    catalogId: string,
    app: string,
    opts: { profileId?: string; locationId?: string; appKey?: string } = {},
  ) {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const catalogDb = this.getCatalogDb(catalogId);
    const mediaRoot = mediaRootFor(catalogDb, this.dataDir, catalogId, info.rootPath);
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    return listAppChats(app, {
      backupRoot: info.rootPath,
      mediaRoot,
      decrypt,
      dataDir: this.dataDir,
      catalogId,
      appKey: opts.appKey,
      catalogDb,
    });
  }

  phoneUnlockApp(
    catalogId: string,
    app: string,
    opts: { key: string; profileId?: string; locationId?: string; remember?: boolean } ,
  ): { ok: boolean; reason?: string } {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    // Persist app key in meta for subsequent reads
    this.setMeta(catalogId, `app_key_${app}`, opts.key);
    if (opts.remember && opts.locationId && opts.profileId) {
      setRememberedPassword(
        this.getOverlayDb(opts.profileId),
        this.dataDir,
        `${opts.locationId}:app:${app}`,
        opts.key,
      );
    }
    const chats = this.phoneAppChats(catalogId, app, {
      profileId: opts.profileId,
      locationId: opts.locationId,
      appKey: opts.key,
    });
    return { ok: true, reason: chats.length ? undefined : "unlocked but no chats readable yet" };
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
            if (locationKind === "ios" || locationKind === "ios_legacy") {
              healSkippedIosBackupFiles(db);
            }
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
        if (!hooks.shouldCancel()) {
          try {
            // Pair still+motion for every folder (origin_path for backups, relative_path otherwise).
            linkLivePhotos(db);
          } catch (e) {
            console.error("[scan] live photo link failed", e);
          }
        }
        if (
          !hooks.shouldCancel() &&
          locationKind &&
          locationKind !== "takeout" &&
          locationKind !== "icloud_stub"
        ) {
          try {
            const decrypt =
              opts.locationId
                ? this.iosDecryptContext(catalogId, profileId, opts.locationId)
                : null;
            linkMessageAttachments(db, info.rootPath, this.dataDir, catalogId, decrypt);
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
    knownRevision?: number,
  ): QueryResult {
    const overlay = this.getOverlayDb(profileId);
    let effective = { ...filter };
    if (filter.smartAlbumId) {
      const smart = getSmartAlbumFilter(overlay, filter.smartAlbumId);
      if (smart) effective = { ...smart, ...filter, smartAlbumId: undefined };
    }

    const vaultCatalogId = this.getSecureVaultCatalogId(profileId);
    if (effective.secureVault) {
      if (!vaultCatalogId) {
        return { items: [], total: 0, revision: 0, mapPoints: [] };
      }
      if (!this.vaultSessions.has(profileId)) {
        const err = new Error("Vault is locked");
        (err as Error & { code: string }).code = "vault_locked";
        throw err;
      }
      catalogIds = [vaultCatalogId];
      // Vault items are plain uploads — strip library/backup filters that would hide them all.
      effective = {
        sort: effective.sort,
        kind: effective.kind,
        text: effective.text,
        secureVault: true,
        hideLiveCompanions: effective.hideLiveCompanions,
        showStackMembers: effective.showStackMembers,
        limit: effective.limit,
        offset: effective.offset,
        nsfwMode: effective.nsfwMode,
      };
    } else if (vaultCatalogId) {
      catalogIds = catalogIds.filter((id) => id !== vaultCatalogId);
    }

    if (effective.recentlyDeleted) {
      const deleted = this.listDeleted(profileId);
      return {
        items: deleted.map((d) => ({
          id: d.fileId,
          catalogId: d.catalogId,
          relativePath: d.originalRelativePath,
          name: d.name,
          kind: d.kind ?? ("photo" as const),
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
          raw: !!d.raw,
          hasThumb: !!d.hasThumb,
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
      if (knownRevision != null && knownRevision === revision) {
        return {
          items: [],
          total: merged.length,
          revision,
          unchanged: true,
          mapPoints: [],
        };
      }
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

  /**
   * Ingest vision caption / scene tags / auto NSFW for one file (profile overlay + shared NSFW).
   */
  ingestAnalysis(opts: {
    catalogId: string;
    profileId: string;
    fileId: string;
    force?: boolean;
    writeCaption?: boolean;
    writeTags?: boolean;
    caption?: string;
    tags?: Array<{ tag: string; confidence?: number }>;
    nsfwScore?: number;
    nsfwReason?: string;
    nsfwFlagged?: boolean;
    clearAutoNsfw?: boolean;
    nsfwThreshold?: number;
    nsfwMethod?: string;
  }): { ok: boolean } {
    const overlay = this.getOverlayDb(opts.profileId);
    const existing = overlay
      .prepare(`SELECT file_id FROM overlay WHERE file_id = ?`)
      .get(opts.fileId);
    if (!existing) {
      overlay
        .prepare(
          `INSERT INTO overlay(file_id, caption, notes, rating, date_override, gps_lat, gps_lon, gps_cleared, archived, caption_source)
           VALUES (?, NULL, NULL, NULL, NULL, NULL, NULL, 0, 0, NULL)`,
        )
        .run(opts.fileId);
    }

    if (opts.writeCaption && typeof opts.caption === "string") {
      const row = overlay
        .prepare(`SELECT caption, caption_source FROM overlay WHERE file_id = ?`)
        .get(opts.fileId) as { caption: string | null; caption_source: string | null } | undefined;
      const canWrite =
        !!opts.force ||
        !row?.caption ||
        row.caption_source === "ai" ||
        row.caption_source == null;
      if (canWrite && opts.caption.trim()) {
        overlay
          .prepare(`UPDATE overlay SET caption = ?, caption_source = 'ai' WHERE file_id = ?`)
          .run(opts.caption.trim(), opts.fileId);
      }
    }

    if (opts.writeTags && opts.tags) {
      const dismissed = new Set(
        (
          overlay
            .prepare(
              `SELECT tag FROM overlay_tag WHERE file_id = ? AND kind = 'dismissed_scene'`,
            )
            .all(opts.fileId) as { tag: string }[]
        ).map((t) => t.tag.toLowerCase()),
      );
      const accepted = new Set(
        (
          overlay
            .prepare(
              `SELECT tag FROM overlay_tag WHERE file_id = ? AND kind IN ('user','accepted_scene')`,
            )
            .all(opts.fileId) as { tag: string }[]
        ).map((t) => t.tag.toLowerCase()),
      );
      // Keep existing nsfw/nudity llm tags (ONNX may have written them); clearAutoNsfw removes them.
      overlay
        .prepare(
          `DELETE FROM overlay_tag WHERE file_id = ? AND kind = 'llm' AND tag NOT IN ('nsfw','nudity')`,
        )
        .run(opts.fileId);
      const insert = overlay.prepare(
        `INSERT OR IGNORE INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, ?, 'llm', ?)`,
      );
      for (const t of opts.tags) {
        const tag = t.tag.trim().toLowerCase();
        if (!tag) continue;
        if (dismissed.has(tag) || accepted.has(tag)) continue;
        if (isNsfwContentTag(tag)) {
          overlay
            .prepare(`DELETE FROM overlay_tag WHERE file_id = ? AND tag = ? AND kind = 'llm'`)
            .run(opts.fileId, tag);
        }
        insert.run(opts.fileId, tag, t.confidence ?? null);
      }
    }

    if (opts.nsfwScore !== undefined || opts.nsfwFlagged !== undefined || opts.clearAutoNsfw) {
      const db = this.getCatalogDb(opts.catalogId);
      const method = (opts.nsfwMethod?.trim() || "auto").slice(0, 32);
      const prev = db
        .prepare(`SELECT flagged, score, method FROM nsfw_cache WHERE file_id = ?`)
        .get(opts.fileId) as { flagged: number; score: number | null; method: string | null } | undefined;
      if (prev?.method === "manual") {
        /* leave manual flags alone */
      } else if (opts.nsfwFlagged) {
        db.prepare(
          `INSERT INTO nsfw_cache(file_id, flagged, score, method) VALUES (?, 1, ?, ?)
           ON CONFLICT(file_id) DO UPDATE SET flagged = 1, score = excluded.score, method = excluded.method`,
        ).run(opts.fileId, opts.nsfwScore ?? 1, method);
        this.writeNsfwContentTags(overlay, opts.fileId, opts.nsfwReason);
      } else if (opts.clearAutoNsfw) {
        db.prepare(
          `INSERT INTO nsfw_cache(file_id, flagged, score, method) VALUES (?, 0, ?, ?)
           ON CONFLICT(file_id) DO UPDATE SET
             flagged = CASE WHEN nsfw_cache.method = 'manual' THEN nsfw_cache.flagged ELSE 0 END,
             score = CASE WHEN nsfw_cache.method = 'manual' THEN nsfw_cache.score ELSE excluded.score END,
             method = CASE WHEN nsfw_cache.method = 'manual' THEN nsfw_cache.method ELSE excluded.method END`,
        ).run(opts.fileId, opts.nsfwScore ?? 0, method);
        this.clearAutoNsfwContentTags(overlay, opts.fileId);
      }
    }

    return { ok: true };
  }

  /** Propose llm content tags on positive detect; skip dismissed / already-accepted. */
  private writeNsfwContentTags(overlay: CatalogDb, fileId: string, nsfwReason?: string): void {
    const reason = (nsfwReason || "").trim().toLowerCase();
    if (reason === "swimwear" || reason === "none") return;
    const tags: string[] = ["nsfw"];
    if (reason === "adult-nudity") tags.push("nudity");
    const dismissed = new Set(
      (
        overlay
          .prepare(`SELECT tag FROM overlay_tag WHERE file_id = ? AND kind = 'dismissed_scene'`)
          .all(fileId) as { tag: string }[]
      ).map((t) => t.tag.toLowerCase()),
    );
    const accepted = new Set(
      (
        overlay
          .prepare(
            `SELECT tag FROM overlay_tag WHERE file_id = ? AND kind IN ('user','accepted_scene')`,
          )
          .all(fileId) as { tag: string }[]
      ).map((t) => t.tag.toLowerCase()),
    );
    const insert = overlay.prepare(
      `INSERT OR IGNORE INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, ?, 'llm', ?)`,
    );
    for (const tag of tags) {
      if (dismissed.has(tag) || accepted.has(tag)) continue;
      overlay
        .prepare(`DELETE FROM overlay_tag WHERE file_id = ? AND tag = ? AND kind = 'llm'`)
        .run(fileId, tag);
      insert.run(fileId, tag, 1);
    }
  }

  private clearAutoNsfwContentTags(overlay: CatalogDb, fileId: string): void {
    for (const tag of NSFW_CONTENT_TAGS) {
      overlay
        .prepare(`DELETE FROM overlay_tag WHERE file_id = ? AND tag = ? AND kind = 'llm'`)
        .run(fileId, tag);
    }
  }

  acceptSceneTag(profileId: string, fileId: string, tag: string): void {
    const overlay = this.getOverlayDb(profileId);
    const t = tag.trim().toLowerCase();
    if (!t) return;
    overlay.prepare(`DELETE FROM overlay_tag WHERE file_id = ? AND tag = ? AND kind = 'llm'`).run(fileId, t);
    overlay.prepare(`DELETE FROM overlay_tag WHERE file_id = ? AND tag = ? AND kind = 'dismissed_scene'`).run(fileId, t);
    overlay
      .prepare(`INSERT OR IGNORE INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, ?, 'accepted_scene', NULL)`)
      .run(fileId, t);
    if (isNsfwContentTag(t)) {
      overlay.prepare(`DELETE FROM nsfw_dismissal WHERE file_id = ?`).run(fileId);
    }
  }

  private findCatalogIdForFile(fileId: string): string | null {
    const rows = this.registry
      .prepare(`SELECT id FROM catalog_registry`)
      .all() as { id: string }[];
    for (const row of rows) {
      const hit = this.getCatalogDb(row.id)
        .prepare(`SELECT 1 AS x FROM file WHERE id = ?`)
        .get(fileId);
      if (hit) return row.id;
    }
    return null;
  }

  dismissSceneTag(profileId: string, fileId: string, tag: string, catalogId?: string): void {
    const overlay = this.getOverlayDb(profileId);
    const t = tag.trim().toLowerCase();
    if (!t) return;
    overlay.prepare(`DELETE FROM overlay_tag WHERE file_id = ? AND tag = ? AND kind = 'llm'`).run(fileId, t);
    overlay
      .prepare(`INSERT OR IGNORE INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, ?, 'dismissed_scene', NULL)`)
      .run(fileId, t);
    if (isNsfwContentTag(t)) {
      overlay.prepare(`INSERT OR IGNORE INTO nsfw_dismissal(file_id) VALUES (?)`).run(fileId);
      const cat = catalogId || this.findCatalogIdForFile(fileId);
      if (cat) {
        const db = this.getCatalogDb(cat);
        const prev = db
          .prepare(`SELECT method FROM nsfw_cache WHERE file_id = ?`)
          .get(fileId) as { method: string | null } | undefined;
        if (prev?.method !== "manual") {
          db.prepare(
            `INSERT INTO nsfw_cache(file_id, flagged, score, method) VALUES (?, 0, 0, 'auto')
             ON CONFLICT(file_id) DO UPDATE SET
               flagged = CASE WHEN nsfw_cache.method = 'manual' THEN nsfw_cache.flagged ELSE 0 END,
               score = CASE WHEN nsfw_cache.method = 'manual' THEN nsfw_cache.score ELSE 0 END,
               method = CASE WHEN nsfw_cache.method = 'manual' THEN nsfw_cache.method ELSE 'auto' END`,
          ).run(fileId);
        }
      }
    }
  }

  /** Mark file safe: dismiss nsfw/nudity content tags and clear auto flag. */
  markNsfwSafe(profileId: string, fileId: string, catalogId?: string): void {
    for (const tag of NSFW_CONTENT_TAGS) {
      this.dismissSceneTag(profileId, fileId, tag, catalogId);
    }
  }

  listSuggestedTags(
    profileId: string,
    limit = 200,
  ): Array<{ fileId: string; tag: string; confidence: number | null }> {
    const overlay = this.getOverlayDb(profileId);
    const existingFiles = this.collectExistingFileIds();
    this.pruneOrphanOverlayFileRows(overlay, existingFiles);
    const rows = overlay
      .prepare(
        `SELECT file_id AS fileId, tag, confidence FROM overlay_tag WHERE kind = 'llm' LIMIT ?`,
      )
      .all(Math.max(limit * 4, limit)) as Array<{
      fileId: string;
      tag: string;
      confidence: number | null;
    }>;
    return rows.filter((r) => existingFiles.has(r.fileId)).slice(0, limit);
  }

  private listProfileIds(): string[] {
    const profileIds = new Set<string>(this.overlays.keys());
    const profilesDir = path.join(this.dataDir, "profiles");
    if (fs.existsSync(profilesDir)) {
      for (const name of fs.readdirSync(profilesDir)) {
        if (fs.existsSync(path.join(profilesDir, name, "overlay.sqlite"))) profileIds.add(name);
      }
    }
    return [...profileIds];
  }

  /** Face ids that still exist in at least one mounted catalog. */
  private collectExistingFaceIds(): Set<string> {
    const ids = new Set<string>();
    for (const { db } of this.catalogDbEntries()) {
      for (const row of db.prepare(`SELECT id FROM face_detection`).all() as Array<{ id: string }>) {
        ids.add(row.id);
      }
    }
    return ids;
  }

  /** File ids that still exist in at least one mounted catalog. */
  private collectExistingFileIds(): Set<string> {
    const ids = new Set<string>();
    for (const { db } of this.catalogDbEntries()) {
      for (const row of db.prepare(`SELECT id FROM file`).all() as Array<{ id: string }>) {
        ids.add(row.id);
      }
    }
    return ids;
  }

  /**
   * Drop overlay face_assignment rows (and person thumbnail pointers) whose
   * detections no longer exist — e.g. after a catalog purge left orphans.
   */
  private pruneOrphanFaceAssignments(overlay: CatalogDb, existing: Set<string>): number {
    const rows = overlay.prepare(`SELECT face_id FROM face_assignment`).all() as Array<{
      face_id: string;
    }>;
    if (!rows.length) return 0;
    const del = overlay.prepare(`DELETE FROM face_assignment WHERE face_id = ?`);
    const clearThumb = overlay.prepare(
      `UPDATE person SET thumbnail_face_id = NULL WHERE thumbnail_face_id = ?`,
    );
    let removed = 0;
    const tx = overlay.transaction(() => {
      for (const { face_id } of rows) {
        if (existing.has(face_id)) continue;
        del.run(face_id);
        clearThumb.run(face_id);
        removed += 1;
      }
    });
    tx();
    return removed;
  }

  /**
   * Drop per-file overlay rows (tags, captions, album items, …) for files that
   * no longer exist in any catalog — e.g. after purging all locations.
   */
  private pruneOrphanOverlayFileRows(overlay: CatalogDb, existingFiles: Set<string>): number {
    const fileIdSets: string[][] = [
      (overlay.prepare(`SELECT DISTINCT file_id AS id FROM overlay_tag`).all() as Array<{ id: string }>).map(
        (r) => r.id,
      ),
      (overlay.prepare(`SELECT file_id AS id FROM overlay`).all() as Array<{ id: string }>).map((r) => r.id),
      (overlay.prepare(`SELECT file_id AS id FROM nsfw_dismissal`).all() as Array<{ id: string }>).map(
        (r) => r.id,
      ),
      (overlay.prepare(`SELECT file_id AS id FROM edit_project`).all() as Array<{ id: string }>).map(
        (r) => r.id,
      ),
      (
        overlay.prepare(`SELECT DISTINCT file_id AS id FROM person_file_tag`).all() as Array<{ id: string }>
      ).map((r) => r.id),
      (overlay.prepare(`SELECT DISTINCT file_id AS id FROM album_item`).all() as Array<{ id: string }>).map(
        (r) => r.id,
      ),
    ];
    const candidates = new Set<string>();
    for (const list of fileIdSets) for (const id of list) candidates.add(id);
    if (!candidates.size) return 0;

    const delTag = overlay.prepare(`DELETE FROM overlay_tag WHERE file_id = ?`);
    const delOverlay = overlay.prepare(`DELETE FROM overlay WHERE file_id = ?`);
    const delNsfw = overlay.prepare(`DELETE FROM nsfw_dismissal WHERE file_id = ?`);
    const delEdit = overlay.prepare(`DELETE FROM edit_project WHERE file_id = ?`);
    const delPersonTag = overlay.prepare(`DELETE FROM person_file_tag WHERE file_id = ?`);
    const delAlbumItem = overlay.prepare(`DELETE FROM album_item WHERE file_id = ?`);
    const clearAlbumCover = overlay.prepare(
      `UPDATE album SET cover_file_id = NULL WHERE cover_file_id = ?`,
    );
    const clearSmartCover = overlay.prepare(
      `UPDATE smart_album SET cover_file_id = NULL WHERE cover_file_id = ?`,
    );

    let removed = 0;
    const tx = overlay.transaction(() => {
      for (const fileId of candidates) {
        if (existingFiles.has(fileId)) continue;
        delTag.run(fileId);
        delOverlay.run(fileId);
        delNsfw.run(fileId);
        delEdit.run(fileId);
        delPersonTag.run(fileId);
        delAlbumItem.run(fileId);
        clearAlbumCover.run(fileId);
        clearSmartCover.run(fileId);
        removed += 1;
      }
    });
    tx();
    return removed;
  }

  /** Remove overlay rows tied to a catalog that is about to be deleted. */
  private removeOverlayRowsForCatalog(catalogId: string): void {
    let catalog: CatalogDb;
    try {
      catalog = this.getCatalogDb(catalogId);
    } catch {
      return;
    }
    const faceIds = (
      catalog.prepare(`SELECT id FROM face_detection`).all() as Array<{ id: string }>
    ).map((r) => r.id);
    const fileIds = (catalog.prepare(`SELECT id FROM file`).all() as Array<{ id: string }>).map(
      (r) => r.id,
    );
    if (!faceIds.length && !fileIds.length) return;

    for (const profileId of this.listProfileIds()) {
      const overlay = this.getOverlayDb(profileId);
      const delFace = overlay.prepare(`DELETE FROM face_assignment WHERE face_id = ?`);
      const clearThumb = overlay.prepare(
        `UPDATE person SET thumbnail_face_id = NULL WHERE thumbnail_face_id = ?`,
      );
      const delTag = overlay.prepare(`DELETE FROM overlay_tag WHERE file_id = ?`);
      const delOverlay = overlay.prepare(`DELETE FROM overlay WHERE file_id = ?`);
      const delNsfw = overlay.prepare(`DELETE FROM nsfw_dismissal WHERE file_id = ?`);
      const delEdit = overlay.prepare(`DELETE FROM edit_project WHERE file_id = ?`);
      const delPersonTag = overlay.prepare(`DELETE FROM person_file_tag WHERE file_id = ?`);
      const delAlbumItem = overlay.prepare(
        `DELETE FROM album_item WHERE catalog_id = ? OR file_id = ?`,
      );
      const clearAlbumCover = overlay.prepare(
        `UPDATE album SET cover_file_id = NULL WHERE cover_file_id = ?`,
      );
      const clearSmartCover = overlay.prepare(
        `UPDATE smart_album SET cover_file_id = NULL WHERE cover_file_id = ?`,
      );
      const tx = overlay.transaction(() => {
        for (const faceId of faceIds) {
          delFace.run(faceId);
          clearThumb.run(faceId);
        }
        for (const fileId of fileIds) {
          delTag.run(fileId);
          delOverlay.run(fileId);
          delNsfw.run(fileId);
          delEdit.run(fileId);
          delPersonTag.run(fileId);
          delAlbumItem.run(catalogId, fileId);
          clearAlbumCover.run(fileId);
          clearSmartCover.run(fileId);
        }
      });
      tx();
    }
  }

  reviewBadgeCounts(profileId: string): {
    faces: number;
    tags: number;
  } {
    const overlay = this.getOverlayDb(profileId);
    const existingFaces = this.collectExistingFaceIds();
    const existingFiles = this.collectExistingFileIds();
    this.pruneOrphanFaceAssignments(overlay, existingFaces);
    this.pruneOrphanOverlayFileRows(overlay, existingFiles);
    const pending = overlay
      .prepare(
        `SELECT face_id FROM face_assignment WHERE status IN ('unassigned','suggested','uncertain')`,
      )
      .all() as Array<{ face_id: string }>;
    const faces = pending.reduce((n, row) => n + (existingFaces.has(row.face_id) ? 1 : 0), 0);
    const tagRows = overlay
      .prepare(`SELECT DISTINCT file_id AS fileId FROM overlay_tag WHERE kind = 'llm'`)
      .all() as Array<{ fileId: string }>;
    const tags = tagRows.reduce((n, row) => n + (existingFiles.has(row.fileId) ? 1 : 0), 0);
    return { faces, tags };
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
    return listRecentlyDeleted(this.getOverlayDb(profileId), profileId).map((d) => {
      try {
        const row = this.getCatalogDb(d.catalogId)
          .prepare(`SELECT has_thumb, kind, is_raw FROM file WHERE id = ?`)
          .get(d.fileId) as { has_thumb: number; kind: string; is_raw: number } | undefined;
        if (!row) return d;
        const thumbPath = path.join(cacheDir(this.dataDir, d.catalogId), `${d.fileId}.jpg`);
        const kind =
          row.kind === "photo" || row.kind === "video" || row.kind === "audio"
            ? row.kind
            : ("photo" as const);
        return {
          ...d,
          kind,
          raw: !!row.is_raw,
          hasThumb: !!row.has_thumb || fs.existsSync(thumbPath),
        };
      } catch {
        return d;
      }
    });
  }

  /** True when the file is in this profile's Recently deleted (allows media/thumb access). */
  getRecentlyDeletedFile(
    profileId: string,
    catalogId: string,
    fileId: string,
  ): { name: string; holdingPath: string | null } | null {
    const row = this.getOverlayDb(profileId)
      .prepare(
        `SELECT name, holding_path FROM recently_deleted
         WHERE profile_id = ? AND catalog_id = ? AND file_id = ?`,
      )
      .get(profileId, catalogId, fileId) as { name: string; holding_path: string | null } | undefined;
    if (!row) return null;
    return { name: row.name, holdingPath: row.holding_path };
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

  // —— Secure vault ——
  private readSecureVaultRow(profileId: string): SecureVaultRow | null {
    const overlay = this.getOverlayDb(profileId);
    const row = overlay
      .prepare(
        `SELECT catalog_id, salt, wrapped_dek, kdf_n, kdf_r, kdf_p, created_at FROM secure_vault WHERE id = 1`,
      )
      .get() as
      | {
          catalog_id: string;
          salt: Buffer;
          wrapped_dek: string;
          kdf_n: number;
          kdf_r: number;
          kdf_p: number;
          created_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      catalog_id: row.catalog_id,
      salt: Buffer.isBuffer(row.salt) ? row.salt : Buffer.from(row.salt),
      wrapped_dek: row.wrapped_dek,
      kdf_n: row.kdf_n,
      kdf_r: row.kdf_r,
      kdf_p: row.kdf_p,
      created_at: row.created_at,
    };
  }

  getSecureVaultCatalogId(profileId: string): string | null {
    return this.readSecureVaultRow(profileId)?.catalog_id ?? null;
  }

  isSecureVaultCatalog(profileId: string, catalogId: string): boolean {
    const id = this.getSecureVaultCatalogId(profileId);
    return !!id && id === catalogId;
  }

  listSecureVaultCatalogIds(): Set<string> {
    const ids = new Set<string>();
    const profilesDir = path.join(this.dataDir, "profiles");
    if (!fs.existsSync(profilesDir)) return ids;
    for (const name of fs.readdirSync(profilesDir)) {
      try {
        const id = this.getSecureVaultCatalogId(name);
        if (id) ids.add(id);
      } catch {
        /* ignore */
      }
    }
    return ids;
  }

  secureVaultStatus(profileId: string): {
    configured: boolean;
    unlocked: boolean;
    catalogId: string | null;
  } {
    const row = this.readSecureVaultRow(profileId);
    return {
      configured: !!row,
      unlocked: this.vaultSessions.has(profileId),
      catalogId: row?.catalog_id ?? null,
    };
  }

  async setupSecureVault(
    profileId: string,
    passphrase: string,
  ): Promise<{ configured: boolean; unlocked: boolean; catalogId: string }> {
    if (this.readSecureVaultRow(profileId)) {
      const err = new Error("Vault already configured");
      (err as Error & { code: string }).code = "conflict";
      throw err;
    }
    const cryptoSetup = await setupVaultCrypto(passphrase);
    const root = ensureSecureVaultDirs(this.dataDir, profileId);
    const created = findOrCreateCatalog(this.registry, root);
    this.getCatalogDb(created.catalogId);
    const overlay = this.getOverlayDb(profileId);
    overlay
      .prepare(
        `INSERT INTO secure_vault(id, catalog_id, salt, wrapped_dek, kdf_n, kdf_r, kdf_p, created_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        created.catalogId,
        cryptoSetup.salt,
        cryptoSetup.wrappedDek,
        cryptoSetup.kdf.n,
        cryptoSetup.kdf.r,
        cryptoSetup.kdf.p,
        Date.now(),
      );
    this.vaultSessions.set(profileId, cryptoSetup.dek);
    return { configured: true, unlocked: true, catalogId: created.catalogId };
  }

  async unlockSecureVault(
    profileId: string,
    passphrase: string,
  ): Promise<{ unlocked: boolean; catalogId: string }> {
    const row = this.readSecureVaultRow(profileId);
    if (!row) {
      const err = new Error("Vault not configured");
      (err as Error & { code: string }).code = "not_found";
      throw err;
    }
    const dek = await unlockVaultCrypto(passphrase, row);
    this.vaultSessions.set(profileId, dek);
    ensureSecureVaultDirs(this.dataDir, profileId);
    return { unlocked: true, catalogId: row.catalog_id };
  }

  lockSecureVault(profileId: string): { locked: boolean } {
    this.vaultSessions.delete(profileId);
    wipeOpenCache(this.dataDir, profileId);
    return { locked: true };
  }

  async changeSecureVaultPassphrase(
    profileId: string,
    oldPassphrase: string,
    newPassphrase: string,
  ): Promise<{ ok: boolean }> {
    const row = this.readSecureVaultRow(profileId);
    if (!row) {
      const err = new Error("Vault not configured");
      (err as Error & { code: string }).code = "not_found";
      throw err;
    }
    const next = await rewrapVaultCrypto(oldPassphrase, newPassphrase, row);
    this.getOverlayDb(profileId)
      .prepare(
        `UPDATE secure_vault SET salt = ?, wrapped_dek = ?, kdf_n = ?, kdf_r = ?, kdf_p = ? WHERE id = 1`,
      )
      .run(next.salt, next.wrappedDek, next.kdf.n, next.kdf.r, next.kdf.p);
    this.vaultSessions.set(profileId, next.dek);
    return { ok: true };
  }

  requireVaultDek(profileId: string): Buffer {
    const dek = this.vaultSessions.get(profileId);
    if (!dek) {
      const err = new Error("Vault is locked");
      (err as Error & { code: string }).code = "vault_locked";
      throw err;
    }
    return dek;
  }

  /**
   * Decrypt a vault ciphertext into `.open/` for serving. Returns plaintext path + content type.
   */
  materializeSecureOpen(
    profileId: string,
    fileId: string,
    opts: { variant: "original" | "thumb" | "preview"; name: string; extension: string },
  ): { path: string; contentType: string } {
    const dek = this.requireVaultDek(profileId);
    const openDir = secureVaultOpenDir(this.dataDir, profileId);
    if (opts.variant === "thumb" || opts.variant === "preview") {
      const encThumb = secureVaultThumbPath(this.dataDir, profileId, fileId);
      const out = path.join(openDir, `${fileId}.jpg`);
      if (!fs.existsSync(out)) {
        if (!fs.existsSync(encThumb)) {
          const err = new Error("Thumb not found");
          (err as Error & { code: string }).code = "not_found";
          throw err;
        }
        const plain = decryptFileBytes(dek, fs.readFileSync(encThumb));
        fs.writeFileSync(out, plain);
      }
      return { path: out, contentType: "image/jpeg" };
    }
    const enc = secureVaultFilePath(this.dataDir, profileId, fileId);
    if (!fs.existsSync(enc)) {
      const err = new Error("Media not found");
      (err as Error & { code: string }).code = "not_found";
      throw err;
    }
    const ext = opts.extension || path.extname(opts.name) || "";
    const out = path.join(openDir, `${fileId}${ext}`);
    if (!fs.existsSync(out)) {
      const plain = decryptFileBytes(dek, fs.readFileSync(enc));
      fs.writeFileSync(out, plain);
    }
    return { path: out, contentType: guessContentType(opts.name) };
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

    const secure = !!batch.secure;
    if (!secure) {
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
    } else if (!this.vaultSessions.has(batch.profileId)) {
      const file: UploadFileProgress = {
        name: path.basename(opts.relativePath),
        relativePath: opts.relativePath,
        state: "failure",
        message: "Vault is locked",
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

    const overlayDb = this.getOverlayDb(batch.profileId);
    const result = secure
      ? await ingestSecureUploadFile({
          catalogDb: this.getCatalogDb(batch.catalogId),
          catalogId: batch.catalogId,
          profileId: batch.profileId,
          dataDir: this.dataDir,
          dek: this.requireVaultDek(batch.profileId),
          relativeUnderUploads: opts.relativePath,
          bytes: opts.bytes,
          duplicatePolicy: batch.duplicatePolicy,
          overlayDb,
        })
      : await ingestUploadFile({
          catalogDb: this.getCatalogDb(batch.catalogId),
          catalogId: batch.catalogId,
          rootPath: this.catalogInfo(batch.catalogId)!.rootPath,
          dataDir: this.dataDir,
          relativeUnderUploads: opts.relativePath,
          bytes: opts.bytes,
          duplicatePolicy: batch.duplicatePolicy,
          overlayDb,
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
    if (result.state === "success") {
      this.browseCache = null;
    }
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
    opts: { format?: "jpeg" | "png" | "webp"; quality?: number } = {},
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
      format: opts.format,
      quality: opts.quality,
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
    const task = this.startRepairRecover(catalogId, profileId, {
      fileIds: [fileId],
      scopeMode: "all",
      aiFillGreen: false,
    });
    return { ok: true, task, message: "repair_recover_started" };
  }

  /** Resolve sibling absolute paths that share an exact-duplicate group with fileId. */
  private siblingPathsFor(catalogId: string, fileId: string, rootPath: string): string[] {
    const db = this.getCatalogDb(catalogId);
    const groups = findExactDuplicates(db);
    const group = groups.find((g) => g.fileIds.includes(fileId));
    if (!group) return [];
    const paths: string[] = [];
    for (const id of group.fileIds) {
      if (id === fileId) continue;
      const row = db
        .prepare(`SELECT relative_path, missing FROM file WHERE id = ?`)
        .get(id) as { relative_path: string; missing: number } | undefined;
      if (!row || row.missing) continue;
      paths.push(path.join(rootPath, row.relative_path));
    }
    return paths;
  }

  private eligibleRepairRows(
    catalogId: string,
    fileIds?: string[],
  ): Array<{ id: string; relative_path: string; extension: string }> {
    const db = this.getCatalogDb(catalogId);
    if (fileIds?.length) {
      const out: Array<{ id: string; relative_path: string; extension: string }> = [];
      for (const id of fileIds) {
        const row = db
          .prepare(
            `SELECT id, relative_path, extension, kind, is_raw, missing FROM file WHERE id = ?`,
          )
          .get(id) as
          | {
              id: string;
              relative_path: string;
              extension: string;
              kind: string;
              is_raw: number;
              missing: number;
            }
          | undefined;
        if (!row || row.missing || row.is_raw || row.kind !== "photo") continue;
        out.push({ id: row.id, relative_path: row.relative_path, extension: row.extension });
      }
      return out;
    }
    return db
      .prepare(
        `SELECT id, relative_path, extension FROM file
         WHERE missing = 0 AND kind = 'photo' AND is_raw = 0
           AND lower(extension) IN ('.jpg','.jpeg','.jpe','.jfif','.png','.webp','.bmp','.dib','.heic','.heif')`,
      )
      .all() as Array<{ id: string; relative_path: string; extension: string }>;
  }

  startRepairRecover(
    catalogId: string,
    profileId: string,
    opts: {
      fileIds?: string[];
      scopeMode?: "unhealthy" | "all";
      strategies?: RepairStrategyId[];
      aiFillGreen?: boolean;
    } = {},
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
    const scopeMode = opts.scopeMode ?? "unhealthy";
    const aiFillGreen =
      opts.aiFillGreen ?? (opts.fileIds?.length ? true : false);
    const taskId = newId();
    this.active = {
      taskId,
      catalogId,
      profileId,
      cancel: false,
      taskType: "repair_recover",
    };
    const task = this.taskSnapshot(
      taskId,
      catalogId,
      profileId,
      "running",
      "recovering",
      0,
      undefined,
      "repair_recover",
    );
    this.emitTask("task.progress", task);
    const rows = this.eligibleRepairRows(catalogId, opts.fileIds);
    const cacheRoot = cacheDir(this.dataDir, catalogId);
    void (async () => {
      const fileResults: RepairManifest["files"] = [];
      let recovered = 0;
      let failed = 0;
      let skipped = 0;
      let done = 0;
      for (const row of rows) {
        if (this.active?.cancel) break;
        const abs = path.join(info.rootPath, row.relative_path);
        const outDir = recoverFileDir(cacheRoot, taskId, row.id);
        try {
          const result = await recoverFile({
            fileId: row.id,
            absPath: abs,
            extension: row.extension || path.extname(row.relative_path),
            thumbPath: path.join(cacheRoot, `${row.id}.jpg`),
            siblingPaths: this.siblingPathsFor(catalogId, row.id, info.rootPath),
            outDir,
            enabledStrategies: opts.strategies,
            aiFillGreen,
          });
          if (scopeMode === "unhealthy" && result.status === "skipped_healthy") {
            skipped += 1;
            // Drop empty out dir for healthy skips
            try {
              fs.rmSync(outDir, { recursive: true, force: true });
            } catch {
              /* ignore */
            }
          } else {
            fileResults.push(result);
            if (result.status === "candidates") recovered += 1;
            else if (result.status === "skipped_healthy") skipped += 1;
            else failed += 1;
          }
        } catch (e) {
          failed += 1;
          fileResults.push({
            fileId: row.id,
            status: "failed",
            probe: {
              healthy: false,
              width: 0,
              height: 0,
              fillRatio: 1,
              goodHeight: 0,
              goodWidth: 0,
              missingEoi: false,
              error: e instanceof Error ? e.message : String(e),
            },
            candidates: [],
            errors: [e instanceof Error ? e.message : String(e)],
          });
        }
        done += 1;
        this.emitTask(
          "task.progress",
          this.taskSnapshot(
            taskId,
            catalogId,
            profileId,
            "running",
            "recovering",
            done / Math.max(1, rows.length),
            `Recovered ${recovered} · skipped ${skipped} · failed ${failed}`,
            "repair_recover",
          ),
        );
      }
      const manifest: RepairManifest = {
        jobId: taskId,
        catalogId,
        createdAt: Date.now(),
        scopeMode,
        aiFillGreen,
        files: fileResults,
        recovered,
        failed,
        skipped,
        total: rows.length,
      };
      writeRepairManifest(cacheRoot, manifest);
      const summary = {
        jobId: taskId,
        recovered,
        failed,
        skipped,
        total: rows.length,
        items: fileResults.slice(0, 40).map((f) => ({
          fileId: f.fileId,
          status: f.status,
          candidates: f.candidates.map((c) => c.strategyId),
        })),
      };
      this.emitTask(
        "task.finished",
        this.taskSnapshot(
          taskId,
          catalogId,
          profileId,
          this.active?.cancel ? "cancelled" : "done",
          "finished",
          1,
          JSON.stringify(summary),
          "repair_recover",
        ),
      );
      if (this.active?.taskId === taskId) this.active = null;
    })();
    return task;
  }

  startRepairScan(catalogId: string, profileId: string): TaskProgress {
    return this.startRepairRecover(catalogId, profileId, {
      scopeMode: "unhealthy",
      aiFillGreen: false,
    });
  }

  getRepairManifest(catalogId: string, jobId: string): RepairManifest | null {
    return readRepairManifest(cacheDir(this.dataDir, catalogId), jobId);
  }

  resolveRepairCandidatePath(
    catalogId: string,
    jobId: string,
    fileId: string,
    strategyId: string,
    preview = false,
  ): string | null {
    const manifest = this.getRepairManifest(catalogId, jobId);
    const file = manifest?.files.find((f) => f.fileId === fileId);
    const cand = file?.candidates.find((c) => c.strategyId === strategyId);
    if (!cand) return null;
    const dir = recoverFileDir(cacheDir(this.dataDir, catalogId), jobId, fileId);
    const name = preview ? cand.previewFileName : cand.fileName;
    const abs = path.join(dir, name);
    return fs.existsSync(abs) ? abs : null;
  }

  startRepairApply(
    catalogId: string,
    profileId: string,
    jobId: string,
    selections: Array<{ fileId: string; strategyId: string }>,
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
    const manifest = this.getRepairManifest(catalogId, jobId);
    if (!manifest) throw Object.assign(new Error("manifest_not_found"), { code: "not_found" });
    const taskId = newId();
    this.active = {
      taskId,
      catalogId,
      profileId,
      cancel: false,
      taskType: "repair_apply",
    };
    const task = this.taskSnapshot(
      taskId,
      catalogId,
      profileId,
      "running",
      "applying",
      0,
      undefined,
      "repair_apply",
    );
    this.emitTask("task.progress", task);
    void (async () => {
      let done = 0;
      let applied = 0;
      const errors: string[] = [];
      for (const sel of selections) {
        if (this.active?.cancel) break;
        try {
          const fileRow = this.getCatalogDb(catalogId)
            .prepare(`SELECT relative_path FROM file WHERE id = ?`)
            .get(sel.fileId) as { relative_path: string } | undefined;
          const candPath = this.resolveRepairCandidatePath(
            catalogId,
            jobId,
            sel.fileId,
            sel.strategyId,
            false,
          );
          if (!fileRow || !candPath) {
            errors.push(`${sel.fileId}: candidate missing`);
          } else {
            const abs = path.join(info.rootPath, fileRow.relative_path);
            await applyRepairCandidate({
              originalPath: abs,
              candidatePath: candPath,
              copyMetadataFrom: abs,
            });
            invalidateFileCaches(this.getCatalogDb(catalogId), this.dataDir, catalogId, sel.fileId);
            const fileEntry = manifest.files.find((f) => f.fileId === sel.fileId);
            const cand = fileEntry?.candidates.find((c) => c.strategyId === sel.strategyId);
            this.audit(catalogId, profileId, "repair", sel.fileId, {
              strategy: sel.strategyId,
              jobId,
              fidelity: cand?.fidelity,
            });
            applied += 1;
          }
        } catch (e) {
          errors.push(`${sel.fileId}: ${e instanceof Error ? e.message : String(e)}`);
        }
        done += 1;
        this.emitTask(
          "task.progress",
          this.taskSnapshot(
            taskId,
            catalogId,
            profileId,
            "running",
            "applying",
            done / Math.max(1, selections.length),
            `Applied ${applied}/${selections.length}`,
            "repair_apply",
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
          JSON.stringify({ applied, total: selections.length, errors: errors.slice(0, 20), jobId }),
          "repair_apply",
        ),
      );
      if (this.active?.taskId === taskId) this.active = null;
    })();
    return task;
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

  exportPhoneForensic(
    catalogId: string,
    outDir: string,
    opts: { profileId?: string; locationId?: string } = {},
  ) {
    const info = this.catalogInfo(catalogId);
    if (!info) throw Object.assign(new Error("not_found"), { code: "not_found" });
    const decrypt = this.iosDecryptContext(catalogId, opts.profileId, opts.locationId);
    return exportPhoneBackupForensic({
      catalogDb: this.getCatalogDb(catalogId),
      backupRoot: info.rootPath,
      dataDir: this.dataDir,
      catalogId,
      outDir,
      decrypt,
    });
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

  mergeBackupExport(catalogIds: string[], outDir: string) {
    const sources = catalogIds.map((catalogId) => {
      const info = this.catalogInfo(catalogId);
      if (!info) throw Object.assign(new Error(`catalog not found: ${catalogId}`), { code: "not_found" });
      return {
        catalogDb: this.getCatalogDb(catalogId),
        rootPath: info.rootPath,
        label: info.rootPath,
      };
    });
    return mergeBackupExportPackages(sources, outDir);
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
  ): Array<{
    id: string;
    fileId: string;
    catalogId: string;
    status: string;
    personId: string | null;
    personName: string | null;
    x: number;
    y: number;
    w: number;
    h: number;
    score: number | null;
    source: "onnx" | "stub";
  }> {
    const overlay = this.getOverlayDb(profileId);
    const personNames = new Map<string, string>();
    for (const row of overlay.prepare(`SELECT id, name FROM person`).all() as Array<{ id: string; name: string }>) {
      personNames.set(row.id, row.name);
    }
    const catalogs = this.registry
      .prepare(`SELECT id FROM catalog_registry`)
      .all() as { id: string }[];
    const out: Array<{
      id: string;
      fileId: string;
      catalogId: string;
      status: string;
      personId: string | null;
      personName: string | null;
      x: number;
      y: number;
      w: number;
      h: number;
      score: number | null;
      source: "onnx" | "stub";
    }> = [];
    for (const { id: catalogId } of catalogs) {
      const faces = this.getCatalogDb(catalogId)
        .prepare(
          // Only the embedding byte-length is needed to flag onnx vs stub —
          // avoid materializing the full BLOBs for up to 500 faces per catalog.
          `SELECT id, file_id, x, y, w, h, length(embedding) AS emb_len FROM face_detection ORDER BY created_at DESC LIMIT 500`,
        )
        .all() as Array<{
        id: string;
        file_id: string;
        x: number;
        y: number;
        w: number;
        h: number;
        emb_len: number | null;
      }>;
      for (const f of faces) {
        const assignment = overlay
          .prepare(`SELECT person_id, status, score FROM face_assignment WHERE face_id = ?`)
          .get(f.id) as { person_id: string | null; status: string; score: number | null } | undefined;
        const status = assignment?.status ?? "unassigned";
        if (filter !== "all") {
          if (filter === "unassigned" && status !== "unassigned") continue;
          if (filter === "assigned" && status !== "assigned") continue;
          if (filter === "suggested" && status !== "suggested") continue;
          if (filter === "uncertain" && status !== "uncertain") continue;
          if (filter === "reviewed" && status !== "reviewed") continue;
        }
        const personId = assignment?.person_id ?? null;
        out.push({
          id: f.id,
          fileId: f.file_id,
          catalogId,
          status,
          personId,
          personName: personId ? personNames.get(personId) ?? null : null,
          x: f.x,
          y: f.y,
          w: f.w,
          h: f.h,
          score: assignment?.score ?? null,
          source: f.emb_len != null && f.emb_len > 0 ? "onnx" : "stub",
        });
      }
    }
    return out.slice(0, 200);
  }

  listPhotoIdsForScan(
    catalogId: string,
    opts: {
      force?: boolean;
      alreadyEmbeddedFileIds?: string[];
      includeVideos?: boolean;
    } = {},
  ): string[] {
    const db = this.getCatalogDb(catalogId);
    const kindSql = opts.includeVideos
      ? `kind IN ('photo','video')`
      : `kind = 'photo'`;
    const rows = db
      .prepare(
        `SELECT id FROM file WHERE missing = 0 AND ${kindSql} ORDER BY relative_path`,
      )
      .all() as Array<{ id: string }>;
    if (opts.force) return rows.map((r) => r.id);

    const withOnnx = new Set(
      (
        db
          .prepare(
            `SELECT DISTINCT file_id AS id FROM face_detection WHERE embedding IS NOT NULL AND length(embedding) > 0`,
          )
          .all() as Array<{ id: string }>
      ).map((r) => r.id),
    );
    for (const id of opts.alreadyEmbeddedFileIds ?? []) withOnnx.add(id);
    return rows.map((r) => r.id).filter((id) => !withOnnx.has(id));
  }

  /** Kind + duration (+ name) for analyze video seek planning. */
  getFileAnalyzeMeta(
    catalogId: string,
    fileId: string,
  ): { kind: string; duration: number | null; name: string | null } | null {
    const db = this.getCatalogDb(catalogId);
    const row = db
      .prepare(`SELECT kind, duration, name FROM file WHERE id = ?`)
      .get(fileId) as { kind: string; duration: number | null; name: string } | undefined;
    if (!row) return null;
    return { kind: row.kind, duration: row.duration ?? null, name: row.name ?? null };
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

  unassignFacePerson(profileId: string, faceId: string): void {
    unassignFacePersonInOverlay(this.getOverlayDb(profileId), faceId);
  }

  markFaceReviewed(profileId: string, faceId: string): void {
    markFaceReviewedInOverlay(this.getOverlayDb(profileId), faceId);
  }

  includeFaceBack(profileId: string, faceId: string): void {
    includeFaceBackInOverlay(this.getOverlayDb(profileId), faceId);
  }

  /**
   * Rank known people against a face embedding for the assign dialog.
   */
  faceMatchSuggestions(
    profileId: string,
    faceId: string,
    opts: { preset?: keyof typeof LIKENESS_PRESETS } = {},
  ): PersonMatchCandidate[] {
    const overlay = this.getOverlayDb(profileId);
    let embedding: Float32Array | null = null;
    for (const { db } of this.catalogDbEntries()) {
      const row = db
        .prepare(`SELECT embedding FROM face_detection WHERE id = ?`)
        .get(faceId) as { embedding: Buffer | null } | undefined;
      if (!row) continue;
      embedding = bufferToEmbedding(row.embedding);
      break;
    }
    if (!embedding) return [];

    const assignment = overlay
      .prepare(`SELECT excluded_person_ids FROM face_assignment WHERE face_id = ?`)
      .get(faceId) as { excluded_person_ids: string | null } | undefined;
    const excludedPersonIds = parseExcludedPersonIds(assignment?.excluded_person_ids);

    const people = overlay.prepare(`SELECT id, name FROM person`).all() as Array<{
      id: string;
      name: string;
    }>;
    const seeds = this.loadPersonSeedEmbeddings(overlay);
    const assignedByPerson = new Map<string, Float32Array[]>();
    for (const { db } of this.catalogDbEntries()) {
      const rows = db
        .prepare(`SELECT id, embedding FROM face_detection WHERE embedding IS NOT NULL`)
        .all() as Array<{ id: string; embedding: Buffer }>;
      for (const row of rows) {
        const a = overlay
          .prepare(`SELECT person_id, status FROM face_assignment WHERE face_id = ?`)
          .get(row.id) as { person_id: string | null; status: string } | undefined;
        if (!a || a.status !== "assigned" || !a.person_id) continue;
        const emb = bufferToEmbedding(row.embedding);
        if (!emb) continue;
        const list = assignedByPerson.get(a.person_id) ?? [];
        list.push(emb);
        assignedByPerson.set(a.person_id, list);
      }
    }

    const profiles: Array<{ id: string; name: string; exemplars: Float32Array[] }> = [];
    for (const person of people) {
      const exemplars = [...(assignedByPerson.get(person.id) ?? [])];
      const seed = seeds.get(person.id);
      if (seed && seed.length > 0) exemplars.push(seed);
      if (!exemplars.length) continue;
      profiles.push({ id: person.id, name: person.name, exemplars });
    }

    const thresholds = LIKENESS_PRESETS[opts.preset ?? "balanced"];
    return rankFaceMatches(embedding, profiles, thresholds, { excludedPersonIds });
  }

  /**
   * Faces similar to a person (avatar seed + assigned centroid): unmatched and mismatched pools.
   */
  listSimilarFacesForPerson(
    profileId: string,
    personId: string,
    opts: { limit?: number; preset?: keyof typeof LIKENESS_PRESETS } = {},
  ): Array<{
    faceId: string;
    fileId: string;
    score: number;
    bucket: "unmatched" | "mismatched";
    status: string;
    personId: string | null;
    personName: string | null;
  }> {
    const overlay = this.getOverlayDb(profileId);
    const person = overlay.prepare(`SELECT id, name FROM person WHERE id = ?`).get(personId) as
      | { id: string; name: string }
      | undefined;
    if (!person) {
      throw Object.assign(new Error("Person not found"), { code: "not_found" });
    }

    const assigned: Float32Array[] = [];
    for (const { db } of this.catalogDbEntries()) {
      const rows = db
        .prepare(`SELECT id, embedding FROM face_detection WHERE embedding IS NOT NULL`)
        .all() as Array<{ id: string; embedding: Buffer }>;
      for (const row of rows) {
        const a = overlay
          .prepare(`SELECT person_id, status FROM face_assignment WHERE face_id = ?`)
          .get(row.id) as { person_id: string | null; status: string } | undefined;
        if (!a || a.status !== "assigned" || a.person_id !== personId) continue;
        const emb = bufferToEmbedding(row.embedding);
        if (emb) assigned.push(emb);
      }
    }
    const centroid = personCentroid(assigned, this.readPersonAvatarSeed(overlay, personId));
    if (!centroid) return [];

    const thresholds = LIKENESS_PRESETS[opts.preset ?? "balanced"];
    const minScore = minReviewSuggestScore(thresholds);
    const limit = Math.max(1, Math.min(200, opts.limit ?? 50));

    const nameById = new Map(
      (
        overlay.prepare(`SELECT id, name FROM person`).all() as Array<{ id: string; name: string }>
      ).map((p) => [p.id, p.name]),
    );

    const hits: Array<{
      faceId: string;
      fileId: string;
      score: number;
      bucket: "unmatched" | "mismatched";
      status: string;
      personId: string | null;
      personName: string | null;
    }> = [];

    for (const { db } of this.catalogDbEntries()) {
      const rows = db
        .prepare(
          `SELECT id, file_id, embedding FROM face_detection WHERE embedding IS NOT NULL`,
        )
        .all() as Array<{ id: string; file_id: string; embedding: Buffer }>;
      for (const row of rows) {
        const a = overlay
          .prepare(`SELECT person_id, status, excluded_person_ids FROM face_assignment WHERE face_id = ?`)
          .get(row.id) as
          | { person_id: string | null; status: string; excluded_person_ids: string | null }
          | undefined;
        const status = a?.status ?? "unassigned";
        const assignedPersonId = a?.person_id ?? null;
        if (status === "assigned" && assignedPersonId === personId) continue;
        if (status === "reviewed") continue;
        const excluded = parseExcludedPersonIds(a?.excluded_person_ids);
        if (excluded.includes(personId)) continue;

        const emb = bufferToEmbedding(row.embedding);
        if (!emb) continue;
        const score = cosineSimilarity(emb, centroid);
        if (score < minScore) continue;

        let bucket: "unmatched" | "mismatched" | null = null;
        if (status === "assigned" && assignedPersonId && assignedPersonId !== personId) {
          bucket = "mismatched";
        } else if (
          status === "unassigned" ||
          status === "suggested" ||
          status === "uncertain"
        ) {
          bucket = "unmatched";
        }
        if (!bucket) continue;

        hits.push({
          faceId: row.id,
          fileId: row.file_id,
          score,
          bucket,
          status,
          personId: assignedPersonId,
          personName: assignedPersonId ? nameById.get(assignedPersonId) ?? null : null,
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit);
  }

  /** Durable avatar bytes if present. */
  personAvatarJpeg(profileId: string, personId: string): Buffer | null {
    const p = personAvatarPath(this.dataDir, profileId, personId);
    if (!fs.existsSync(p)) return null;
    try {
      return fs.readFileSync(p);
    } catch {
      return null;
    }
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
      embeddingBase64?: string | null;
      tier?: string;
      source?: string;
      origin?: string;
    }>,
    opts: { force?: boolean } = {},
  ): number {
    const db = this.getCatalogDb(catalogId);
    const overlay = this.getOverlayDb(profileId);
    const fileIds = [...new Set(faces.map((f) => f.fileId))];

    for (const fileId of fileIds) {
      const existing = db
        .prepare(`SELECT id, origin FROM face_detection WHERE file_id = ?`)
        .all(fileId) as Array<{ id: string; origin: string | null }>;
      for (const row of existing) {
        if (row.origin === "manual") continue;
        const assignment = overlay
          .prepare(`SELECT status FROM face_assignment WHERE face_id = ?`)
          .get(row.id) as { status: string } | undefined;
        if (assignment?.status === "assigned") continue;
        // Replace non-assigned, non-manual detections when re-scanning this file
        if (opts.force || faces.some((f) => f.fileId === fileId)) {
          db.prepare(`DELETE FROM face_detection WHERE id = ?`).run(row.id);
          overlay.prepare(`DELETE FROM face_assignment WHERE face_id = ?`).run(row.id);
        }
      }
    }

    // Keep manual + assigned boxes; skip new detections that heavily overlap them.
    const keptByFile = new Map<string, Array<{ x: number; y: number; w: number; h: number }>>();
    for (const fileId of fileIds) {
      const kept = db
        .prepare(`SELECT id, x, y, w, h, origin FROM face_detection WHERE file_id = ?`)
        .all(fileId) as Array<{
        id: string;
        x: number;
        y: number;
        w: number;
        h: number;
        origin: string | null;
      }>;
      keptByFile.set(
        fileId,
        kept.map((row) => ({ x: row.x, y: row.y, w: row.w, h: row.h })),
      );
    }

    const insert = db.prepare(
      `INSERT OR REPLACE INTO face_detection(id, file_id, x, y, w, h, embedding, tier, created_at, origin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const assign = overlay.prepare(
      `INSERT OR IGNORE INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
       VALUES (?, NULL, 'unassigned', NULL, '[]')`,
    );
    let n = 0;
    for (const face of faces) {
      const kept = keptByFile.get(face.fileId) ?? [];
      const overlapsKept =
        face.origin !== "manual" &&
        face.source !== "manual" &&
        kept.some((box) => facesOverlap(box, face, FACE_OVERLAP_IOU));
      if (overlapsKept) continue;

      const id = face.id || newId();
      let embedding: Buffer | null = face.embedding ?? null;
      if (!embedding && face.embeddingBase64) {
        const vec = base64ToEmbedding(face.embeddingBase64);
        embedding = vec ? Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength) : null;
      }
      // Stub / missing models: store box with NULL embedding
      if (face.source === "stub") embedding = null;
      const origin =
        face.origin ??
        (face.source === "manual" ? "manual" : face.source === "stub" ? "stub" : "onnx");
      insert.run(
        id,
        face.fileId,
        face.x,
        face.y,
        face.w,
        face.h,
        embedding,
        face.tier ?? "essential",
        Date.now(),
        origin,
      );
      assign.run(id);
      kept.push({ x: face.x, y: face.y, w: face.w, h: face.h });
      keptByFile.set(face.fileId, kept);
      n += 1;
    }
    return n;
  }

  createManualFace(
    catalogId: string,
    profileId: string,
    face: {
      fileId: string;
      x: number;
      y: number;
      w: number;
      h: number;
      personId?: string | null;
      embeddingBase64?: string | null;
    },
  ): { id: string } {
    const id = newId();
    this.ingestFaceDetections(
      catalogId,
      profileId,
      [
        {
          id,
          fileId: face.fileId,
          x: face.x,
          y: face.y,
          w: face.w,
          h: face.h,
          embeddingBase64: face.embeddingBase64,
          source: "manual",
          origin: "manual",
          tier: "essential",
        },
      ],
      { force: false },
    );
    if (face.personId) {
      this.assignFacePerson(profileId, id, face.personId);
    }
    return { id };
  }

  deleteManualFace(catalogId: string, profileId: string, faceId: string): void {
    this.deleteFace(catalogId, profileId, faceId);
  }

  deleteFace(catalogId: string, profileId: string, faceId: string): void {
    const db = this.getCatalogDb(catalogId);
    const row = db
      .prepare(`SELECT id FROM face_detection WHERE id = ?`)
      .get(faceId) as { id: string } | undefined;
    if (!row) throw Object.assign(new Error("Face not found"), { code: "not_found" });
    db.prepare(`DELETE FROM face_detection WHERE id = ?`).run(faceId);
    const overlay = this.getOverlayDb(profileId);
    overlay.prepare(`DELETE FROM face_assignment WHERE face_id = ?`).run(faceId);
    overlay
      .prepare(`UPDATE person SET thumbnail_face_id = NULL WHERE thumbnail_face_id = ?`)
      .run(faceId);
  }

  updateFaceBox(
    catalogId: string,
    faceId: string,
    box: { x: number; y: number; w: number; h: number },
  ): void {
    const db = this.getCatalogDb(catalogId);
    const row = db
      .prepare(`SELECT id FROM face_detection WHERE id = ?`)
      .get(faceId) as { id: string } | undefined;
    if (!row) throw Object.assign(new Error("Face not found"), { code: "not_found" });
    const x = Math.min(1, Math.max(0, box.x));
    const y = Math.min(1, Math.max(0, box.y));
    const w = Math.min(1 - x, Math.max(0.02, box.w));
    const h = Math.min(1 - y, Math.max(0.02, box.h));
    db.prepare(`UPDATE face_detection SET x = ?, y = ?, w = ?, h = ? WHERE id = ?`).run(
      x,
      y,
      w,
      h,
      faceId,
    );
  }

  updateFaceEmbedding(
    catalogId: string,
    faceId: string,
    embeddingBase64: string,
  ): void {
    const vec = base64ToEmbedding(embeddingBase64);
    if (!vec) throw Object.assign(new Error("Invalid embedding"), { code: "invalid" });
    const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
    this.getCatalogDb(catalogId)
      .prepare(`UPDATE face_detection SET embedding = ? WHERE id = ?`)
      .run(buf, faceId);
  }

  /**
   * Cluster face embeddings for a profile across all catalogs (or one catalog).
   * Preview mode returns counts without writing.
   */
  clusterFaces(
    profileId: string,
    opts: {
      catalogId?: string;
      preset?: keyof typeof LIKENESS_PRESETS | "custom";
      thresholds?: LikenessThresholds;
      previewOnly?: boolean;
      autoAssign?: boolean;
    } = {},
  ): {
    suggested: number;
    created: number;
    uncertain: number;
    assigned: number;
    wouldAssign: number;
    wouldCreate: number;
  } {
    const overlay = this.getOverlayDb(profileId);
    const thresholds =
      opts.thresholds ??
      LIKENESS_PRESETS[opts.preset === "custom" || !opts.preset ? "balanced" : opts.preset];
    const catalogs = opts.catalogId
      ? [{ id: opts.catalogId }]
      : (this.registry.prepare(`SELECT id FROM catalog_registry`).all() as { id: string }[]);

    const people = overlay.prepare(`SELECT id, name FROM person`).all() as Array<{
      id: string;
      name: string;
    }>;
    const seedEmbeddings = this.loadPersonSeedEmbeddings(overlay);
    const dateOverrides = new Map<string, number>();
    for (const row of overlay
      .prepare(`SELECT file_id, date_override FROM overlay WHERE date_override IS NOT NULL`)
      .all() as Array<{ file_id: string; date_override: number }>) {
      dateOverrides.set(row.file_id, row.date_override);
    }
    const faceInputs: Array<{
      id: string;
      embedding: Float32Array;
      status: string;
      personId: string | null;
      excludedPersonIds: string[];
      sortMs: number;
    }> = [];

    for (const { id: catalogId } of catalogs) {
      const rows = this.getCatalogDb(catalogId)
        .prepare(
          `SELECT d.id, d.embedding, d.file_id, f.capture_time, f.mtime
           FROM face_detection d
           JOIN file f ON f.id = d.file_id
           WHERE d.embedding IS NOT NULL`,
        )
        .all() as Array<{
        id: string;
        embedding: Buffer;
        file_id: string;
        capture_time: number | null;
        mtime: number;
      }>;
      for (const row of rows) {
        const emb = bufferToEmbedding(row.embedding);
        if (!emb) continue;
        const assignment = overlay
          .prepare(`SELECT person_id, status, excluded_person_ids FROM face_assignment WHERE face_id = ?`)
          .get(row.id) as
          | { person_id: string | null; status: string; excluded_person_ids: string | null }
          | undefined;
        const sortMs =
          dateOverrides.get(row.file_id) ?? row.capture_time ?? row.mtime;
        faceInputs.push({
          id: row.id,
          embedding: emb,
          status: assignment?.status ?? "unassigned",
          personId: assignment?.person_id ?? null,
          excludedPersonIds: parseExcludedPersonIds(assignment?.excluded_person_ids),
          sortMs,
        });
      }
    }

    const plan = planFaceClusters(faceInputs, thresholds, people, {
      autoAssign: !!opts.autoAssign,
      seedEmbeddings,
    });

    if (opts.previewOnly) {
      return {
        suggested: plan.suggestions.filter((s) => s.status === "suggested").length,
        created: 0,
        uncertain: plan.uncertain,
        assigned: 0,
        wouldAssign: plan.wouldAssign,
        wouldCreate: plan.wouldCreate,
      };
    }

    // Clear previous suggested/uncertain (not assigned or reviewed)
    overlay
      .prepare(
        `UPDATE face_assignment
         SET person_id = NULL, status = 'unassigned', score = NULL
         WHERE status IN ('suggested', 'uncertain')`,
      )
      .run();

    let suggested = 0;
    let uncertain = 0;
    for (const s of plan.suggestions) {
      overlay
        .prepare(
          `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
           VALUES (?, ?, ?, ?, '[]')
           ON CONFLICT(face_id) DO UPDATE SET
             person_id = excluded.person_id,
             status = excluded.status,
             score = excluded.score
           WHERE face_assignment.status != 'assigned'`,
        )
        .run(s.faceId, s.personId, s.status, s.score);
      if (s.status === "suggested") suggested += 1;
      else uncertain += 1;
    }

    const names = planUnnamedNames(
      plan.newPeople.length,
      people.map((p) => p.name),
    );
    let created = 0;
    for (let i = 0; i < plan.newPeople.length; i++) {
      const group = plan.newPeople[i]!;
      const personId = newId();
      const name = names[i]!;
      overlay
        .prepare(
          `INSERT INTO person(id, name, thumbnail_face_id, created_at) VALUES (?, ?, ?, ?)`,
        )
        .run(personId, name, group.thumbnailFaceId, Date.now());
      created += 1;
      // Durable avatar seed from the cluster thumbnail face (best-effort).
      void this.snapshotPersonAvatar(profileId, personId, group.thumbnailFaceId).catch(() => undefined);
      for (const faceId of group.faceIds) {
        const score = group.scores[faceId] ?? null;
        overlay
          .prepare(
            `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
             VALUES (?, ?, 'suggested', ?, '[]')
             ON CONFLICT(face_id) DO UPDATE SET
               person_id = excluded.person_id,
               status = 'suggested',
               score = excluded.score
             WHERE face_assignment.status != 'assigned'`,
          )
          .run(faceId, personId, score);
        suggested += 1;
      }
    }

    let assigned = 0;
    if (opts.autoAssign) {
      const candidates = overlay
        .prepare(
          `SELECT face_id, person_id, score, excluded_person_ids FROM face_assignment
           WHERE status = 'suggested' AND person_id IS NOT NULL AND score IS NOT NULL AND score >= ?`,
        )
        .all(thresholds.match) as Array<{
        face_id: string;
        person_id: string;
        score: number;
        excluded_person_ids: string | null;
      }>;
      for (const row of candidates) {
        if (parseExcludedPersonIds(row.excluded_person_ids).includes(row.person_id)) continue;
        overlay
          .prepare(`UPDATE face_assignment SET status = 'assigned', score = ? WHERE face_id = ? AND status = 'suggested'`)
          .run(row.score, row.face_id);
        assigned += 1;
      }
    }

    return {
      suggested,
      created,
      uncertain,
      assigned,
      wouldAssign: plan.wouldAssign,
      wouldCreate: plan.wouldCreate,
    };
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

  async resolveMediaPath(
    catalogId: string,
    fileId: string,
    variant: "original" | "thumb" | "preview" | "edited",
    profileId?: string,
    opts?: { preferOriginalBytes?: boolean },
  ): Promise<{ path: string; contentType: string; videoCodec?: string | null; name?: string } | null> {
    const info = this.catalogInfo(catalogId);
    if (!info || info.offline) return null;
    const db = this.getCatalogDb(catalogId);
    const row = db
      .prepare(
        `SELECT relative_path, name, kind, has_thumb, is_raw, extension, video_codec, missing
         FROM file WHERE id = ?`,
      )
      .get(fileId) as
      | {
          relative_path: string;
          name: string;
          kind: string;
          has_thumb: number;
          is_raw: number;
          extension: string;
          video_codec: string | null;
          missing: number;
        }
      | undefined;
    if (!row) return null;

    // Recently deleted files stay in the DB with missing=1; allow thumbs (and holding originals).
    let deletedHolding: string | null = null;
    if (row.missing) {
      if (!profileId) return null;
      const deleted = this.getRecentlyDeletedFile(profileId, catalogId, fileId);
      if (!deleted) return null;
      deletedHolding = deleted.holdingPath;
    }

    if (profileId && this.isSecureVaultCatalog(profileId, catalogId) && !row.missing) {
      try {
        const v = variant === "edited" ? "original" : variant;
        const opened = this.materializeSecureOpen(profileId, fileId, {
          variant: v,
          name: row.name,
          extension: row.extension || path.extname(row.name),
        });
        return { ...opened, name: row.name, videoCodec: row.video_codec ?? null };
      } catch (e) {
        const code = (e as Error & { code?: string }).code;
        if (code === "vault_locked") throw e;
        return null;
      }
    }

    if (variant === "thumb" || variant === "preview") {
      const thumb = path.join(cacheDir(this.dataDir, catalogId), `${fileId}.jpg`);
      if (fs.existsSync(thumb)) return { path: thumb, contentType: "image/jpeg", name: row.name };
      if (variant === "thumb") {
        if (row.kind === "photo" && !row.is_raw) {
          const mediaRoot = this.mediaRootForCatalog(catalogId) ?? info.rootPath;
          const abs = row.missing
            ? deletedHolding && fs.existsSync(deletedHolding)
              ? deletedHolding
              : null
            : path.join(mediaRoot, row.relative_path);
          if (abs && fs.existsSync(abs)) {
            try {
              await writePhotoThumbnail(abs, row.extension || path.extname(row.name), thumb);
              db.prepare(`UPDATE file SET has_thumb = 1, thumb_failed = 0 WHERE id = ?`).run(fileId);
              db.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'metadata')`).run(fileId);
              return { path: thumb, contentType: "image/jpeg" };
            } catch (e) {
              db.prepare(`UPDATE file SET thumb_failed = 1 WHERE id = ?`).run(fileId);
              console.error(`[media] on-demand thumb failed ${abs}:`, e);
            }
          } else if (!row.missing) {
            db.prepare(`UPDATE file SET missing = 1 WHERE id = ?`).run(fileId);
            db.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'missing')`).run(fileId);
          }
        }
        return null;
      }
    }
    if (row.missing) {
      if (deletedHolding && fs.existsSync(deletedHolding)) {
        return {
          path: deletedHolding,
          contentType: guessContentType(row.name),
          videoCodec: row.video_codec ?? null,
          name: row.name,
        };
      }
      return null;
    }
    const mediaRoot = this.mediaRootForCatalog(catalogId) ?? info.rootPath;
    const abs = path.join(mediaRoot, row.relative_path);
    if (!fs.existsSync(abs)) {
      db.prepare(`UPDATE file SET missing = 1 WHERE id = ?`).run(fileId);
      db.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'missing')`).run(fileId);
      return null;
    }
    if (
      !opts?.preferOriginalBytes &&
      needsImageProxy(row.name) &&
      (variant === "original" || variant === "preview")
    ) {
      const heicDir = path.join(this.dataDir, "caches", catalogId, "heic");
      const heicJpeg = path.join(heicDir, `${fileId}.jpg`);
      if (fs.existsSync(heicJpeg)) {
        return { path: heicJpeg, contentType: "image/jpeg", name: row.name };
      }
      // Prefer an existing thumb over a synchronous full-res HEIC decode (can crash under load).
      const thumb = path.join(cacheDir(this.dataDir, catalogId), `${fileId}.jpg`);
      if (fs.existsSync(thumb)) {
        return { path: thumb, contentType: "image/jpeg", name: row.name };
      }
      try {
        fs.mkdirSync(heicDir, { recursive: true });
        await writeDisplayJpeg(abs, row.extension || path.extname(row.name), heicJpeg);
        return { path: heicJpeg, contentType: "image/jpeg", name: row.name };
      } catch (e) {
        console.error(`[media] on-demand HEIC proxy failed ${abs}:`, e);
      }
    }
    return {
      path: abs,
      contentType: guessContentType(row.name),
      videoCodec: row.video_codec ?? null,
      name: row.name,
    };
  }

  /** Persist a probed QuickTime/MP4 video codec when serving media. */
  persistVideoCodec(catalogId: string, fileId: string, videoCodec: string): void {
    const db = this.getCatalogDb(catalogId);
    db.prepare(
      `UPDATE file SET video_codec = COALESCE(video_codec, ?) WHERE id = ? AND missing = 0`,
    ).run(videoCodec, fileId);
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
    // Clear overlay face/tag/file rows before the catalog DB is deleted.
    this.removeOverlayRowsForCatalog(catalogId);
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
    case ".avif":
      return "image/avif";
    case ".mp4":
    case ".m4v":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".3gp":
      return "video/3gpp";
    case ".ts":
      return "video/mp2t";
    case ".mp3":
      return "audio/mpeg";
    case ".amr":
      return "audio/amr";
    default:
      return "application/octet-stream";
  }
}
