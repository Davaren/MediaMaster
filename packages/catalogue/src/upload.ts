import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  extensionOf,
  isRawExtension,
  isSupportedMediaName,
  kindFromExtension,
  newId,
  type UploadBatch,
  type UploadFileProgress,
} from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";
import { cacheDir } from "./db/catalog.js";
import sharp from "sharp";
import { extractVideoPosterBuffer } from "./ffmpeg.js";
import {
  encryptFileBytes,
  secureVaultFilePath,
  secureVaultThumbPath,
  SECURE_VAULT_FILE_EXT,
} from "./secureVault.js";

export type UploadHooks = {
  onProgress: (batch: UploadBatch) => void;
  shouldCancel: () => boolean;
};

function uniquePath(dir: string, fileName: string): string {
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  let candidate = path.join(dir, fileName);
  let i = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
    i += 1;
  }
  return candidate;
}

type HashHit = {
  file_id: string;
  missing: number;
  relative_path: string;
  name: string;
};

/** Active duplicate → skip; soft-deleted only → revive candidate. */
function resolveHashDuplicate(
  catalogDb: CatalogDb,
  sha256: string,
): { kind: "active"; fileId: string } | { kind: "missing"; hit: HashHit } | { kind: "none" } {
  const hits = catalogDb
    .prepare(
      `SELECT fh.file_id AS file_id, f.missing AS missing, f.relative_path AS relative_path, f.name AS name
       FROM file_hash fh
       JOIN file f ON f.id = fh.file_id
       WHERE fh.sha256 = ?
       ORDER BY f.missing ASC, f.mtime DESC`,
    )
    .all(sha256) as HashHit[];
  if (!hits.length) return { kind: "none" };
  const active = hits.find((h) => !h.missing);
  if (active) return { kind: "active", fileId: active.file_id };
  return { kind: "missing", hit: hits[0]! };
}

function clearRecentlyDeletedForFile(overlayDb: CatalogDb | undefined, fileId: string): void {
  if (!overlayDb) return;
  try {
    const rows = overlayDb
      .prepare(`SELECT holding_path FROM recently_deleted WHERE file_id = ?`)
      .all(fileId) as Array<{ holding_path: string | null }>;
    for (const row of rows) {
      if (row.holding_path && fs.existsSync(row.holding_path)) {
        fs.rmSync(row.holding_path, { force: true });
      }
    }
    overlayDb.prepare(`DELETE FROM recently_deleted WHERE file_id = ?`).run(fileId);
  } catch {
    /* older overlay */
  }
}

export async function ingestUploadFile(opts: {
  catalogDb: CatalogDb;
  catalogId: string;
  rootPath: string;
  dataDir: string;
  relativeUnderUploads: string;
  bytes: Buffer;
  duplicatePolicy: "skip" | "keep-both";
  overlayDb?: CatalogDb;
}): Promise<{ state: UploadFileProgress["state"]; fileId?: string; message?: string; relativePath?: string }> {
  const {
    catalogDb,
    catalogId,
    rootPath,
    dataDir,
    relativeUnderUploads,
    bytes,
    duplicatePolicy,
    overlayDb,
  } = opts;
  const name = path.basename(relativeUnderUploads);
  if (!isSupportedMediaName(name)) {
    return { state: "failure", message: "Unsupported file type" };
  }

  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  if (duplicatePolicy === "skip") {
    const dup = resolveHashDuplicate(catalogDb, sha256);
    if (dup.kind === "active") {
      return { state: "skip", fileId: dup.fileId, message: "Duplicate SHA-256" };
    }
    if (dup.kind === "missing") {
      const abs = path.join(rootPath, dup.hit.relative_path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const partial = `${abs}.partial`;
      fs.writeFileSync(partial, bytes);
      try {
        fs.renameSync(partial, abs);
      } catch (e) {
        fs.rmSync(partial, { force: true });
        return { state: "failure", message: e instanceof Error ? e.message : "write failed" };
      }
      const st = fs.statSync(abs);
      const now = Math.trunc(st.mtimeMs);
      catalogDb
        .prepare(
          `UPDATE file SET missing = 0, size = ?, mtime = ?, birth_time = COALESCE(birth_time, ?),
           name = ?, has_thumb = 0, enriched = 0 WHERE id = ?`,
        )
        .run(st.size, now, now, name, dup.hit.file_id);
      catalogDb
        .prepare(`UPDATE file_hash SET size = ?, mtime = ? WHERE file_id = ?`)
        .run(st.size, now, dup.hit.file_id);
      catalogDb.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'add')`).run(dup.hit.file_id);
      clearRecentlyDeletedForFile(overlayDb, dup.hit.file_id);

      const ext = extensionOf(path.basename(abs));
      const kind = kindFromExtension(ext);
      if (kind === "photo" && !isRawExtension(ext)) {
        try {
          const thumbPath = path.join(cacheDir(dataDir, catalogId), `${dup.hit.file_id}.jpg`);
          const img = sharp(abs, { failOn: "none" }).rotate();
          const meta = await img.metadata();
          await img
            .resize(320, 320, { fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 80 })
            .toFile(thumbPath);
          catalogDb
            .prepare(
              `UPDATE file SET width = ?, height = ?, has_thumb = 1, enriched = 1 WHERE id = ?`,
            )
            .run(meta.width ?? null, meta.height ?? null, dup.hit.file_id);
        } catch {
          /* leave for enrich */
        }
      }
      return {
        state: "success",
        fileId: dup.hit.file_id,
        relativePath: dup.hit.relative_path,
        message: "Restored deleted file",
      };
    }
  }

  const uploadsRoot = path.join(rootPath, "Uploads");
  const destRel = path.join("Uploads", relativeUnderUploads).split(path.sep).join("/");
  const destDir = path.join(uploadsRoot, path.dirname(relativeUnderUploads));
  fs.mkdirSync(destDir, { recursive: true });
  let abs = path.join(rootPath, destRel);
  if (duplicatePolicy === "keep-both" && fs.existsSync(abs)) {
    abs = uniquePath(path.dirname(abs), path.basename(abs));
  }
  const finalRel = path.relative(rootPath, abs).split(path.sep).join("/");
  const partial = `${abs}.partial`;
  fs.writeFileSync(partial, bytes);

  try {
    fs.renameSync(partial, abs);
  } catch (e) {
    fs.rmSync(partial, { force: true });
    return { state: "failure", message: e instanceof Error ? e.message : "write failed" };
  }

  const st = fs.statSync(abs);
  const ext = extensionOf(name);
  const kind = kindFromExtension(ext)!;
  const id = newId();
  catalogDb
    .prepare(
      `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, birth_time, is_raw, missing, has_thumb, enriched)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0)`,
    )
    .run(
      id,
      finalRel,
      path.basename(abs),
      ext,
      kind,
      st.size,
      Math.trunc(st.mtimeMs),
      Math.trunc(st.birthtimeMs),
      isRawExtension(ext) ? 1 : 0,
    );
  catalogDb
    .prepare(
      `INSERT INTO file_hash(file_id, sha256, size, mtime) VALUES (?, ?, ?, ?)`,
    )
    .run(id, sha256, st.size, Math.trunc(st.mtimeMs));
  catalogDb.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'add')`).run(id);

  // Best-effort immediate thumb for photos
  if (kind === "photo" && !isRawExtension(ext)) {
    try {
      const thumbPath = path.join(cacheDir(dataDir, catalogId), `${id}.jpg`);
      const img = sharp(abs, { failOn: "none" }).rotate();
      const meta = await img.metadata();
      await img
        .resize(320, 320, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toFile(thumbPath);
      catalogDb
        .prepare(
          `UPDATE file SET width = ?, height = ?, has_thumb = 1, enriched = 1 WHERE id = ?`,
        )
        .run(meta.width ?? null, meta.height ?? null, id);
    } catch {
      /* leave for enrich */
    }
  } else if (kind === "video") {
    try {
      const poster = await extractVideoPosterBuffer(abs);
      const thumbPath = path.join(cacheDir(dataDir, catalogId), `${id}.jpg`);
      const img = sharp(poster.buffer, { failOn: "none" });
      const meta = await img.metadata();
      await img
        .resize(320, 320, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toFile(thumbPath);
      catalogDb
        .prepare(
          `UPDATE file SET width = ?, height = ?, duration = ?, has_thumb = 1, enriched = 1 WHERE id = ?`,
        )
        .run(meta.width ?? null, meta.height ?? null, poster.duration, id);
    } catch {
      /* leave for enrich */
    }
  }

  return { state: "success", fileId: id, relativePath: finalRel };
}

export async function ingestSecureUploadFile(opts: {
  catalogDb: CatalogDb;
  catalogId: string;
  profileId: string;
  dataDir: string;
  dek: Buffer;
  relativeUnderUploads: string;
  bytes: Buffer;
  duplicatePolicy: "skip" | "keep-both";
  overlayDb?: CatalogDb;
}): Promise<{ state: UploadFileProgress["state"]; fileId?: string; message?: string; relativePath?: string }> {
  const {
    catalogDb,
    profileId,
    dataDir,
    dek,
    relativeUnderUploads,
    bytes,
    duplicatePolicy,
    overlayDb,
  } = opts;
  const name = path.basename(relativeUnderUploads);
  if (!isSupportedMediaName(name)) {
    return { state: "failure", message: "Unsupported file type" };
  }

  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  if (duplicatePolicy === "skip") {
    const dup = resolveHashDuplicate(catalogDb, sha256);
    if (dup.kind === "active") {
      return { state: "skip", fileId: dup.fileId, message: "Duplicate SHA-256" };
    }
    if (dup.kind === "missing") {
      const id = dup.hit.file_id;
      const finalRel = dup.hit.relative_path.startsWith("files/")
        ? dup.hit.relative_path
        : `files/${id}${SECURE_VAULT_FILE_EXT}`;
      const abs = secureVaultFilePath(dataDir, profileId, id);
      const encrypted = encryptFileBytes(dek, bytes);
      const partial = `${abs}.partial`;
      fs.writeFileSync(partial, encrypted);
      try {
        fs.renameSync(partial, abs);
      } catch (e) {
        fs.rmSync(partial, { force: true });
        return { state: "failure", message: e instanceof Error ? e.message : "write failed" };
      }
      const now = Date.now();
      catalogDb
        .prepare(
          `UPDATE file SET missing = 0, relative_path = ?, name = ?, size = ?, mtime = ?,
           has_thumb = 0, enriched = 0 WHERE id = ?`,
        )
        .run(finalRel, name, bytes.length, now, id);
      catalogDb
        .prepare(`UPDATE file_hash SET size = ?, mtime = ? WHERE file_id = ?`)
        .run(bytes.length, now, id);
      catalogDb.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'add')`).run(id);
      clearRecentlyDeletedForFile(overlayDb, id);

      const ext = extensionOf(name);
      const kind = kindFromExtension(ext);
      if (kind === "photo" && !isRawExtension(ext)) {
        try {
          const img = sharp(bytes, { failOn: "none" }).rotate();
          const meta = await img.metadata();
          const thumbBuf = await img
            .resize(320, 320, { fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 80 })
            .toBuffer();
          fs.writeFileSync(secureVaultThumbPath(dataDir, profileId, id), encryptFileBytes(dek, thumbBuf));
          catalogDb
            .prepare(`UPDATE file SET width = ?, height = ?, has_thumb = 1, enriched = 1 WHERE id = ?`)
            .run(meta.width ?? null, meta.height ?? null, id);
        } catch {
          /* leave for enrich */
        }
      }
      return {
        state: "success",
        fileId: id,
        relativePath: finalRel,
        message: "Restored deleted file",
      };
    }
  }

  const id = newId();
  const finalRel = `files/${id}${SECURE_VAULT_FILE_EXT}`;
  const abs = secureVaultFilePath(dataDir, profileId, id);
  const encrypted = encryptFileBytes(dek, bytes);
  const partial = `${abs}.partial`;
  fs.writeFileSync(partial, encrypted);
  try {
    fs.renameSync(partial, abs);
  } catch (e) {
    fs.rmSync(partial, { force: true });
    return { state: "failure", message: e instanceof Error ? e.message : "write failed" };
  }

  const st = fs.statSync(abs);
  const ext = extensionOf(name);
  const kind = kindFromExtension(ext)!;
  const now = Date.now();
  catalogDb
    .prepare(
      `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, birth_time, is_raw, missing, has_thumb, enriched)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0)`,
    )
    .run(
      id,
      finalRel,
      name,
      ext,
      kind,
      bytes.length,
      now,
      now,
      isRawExtension(ext) ? 1 : 0,
    );
  catalogDb
    .prepare(`INSERT INTO file_hash(file_id, sha256, size, mtime) VALUES (?, ?, ?, ?)`)
    .run(id, sha256, bytes.length, now);
  catalogDb.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'add')`).run(id);
  void st;

  if (kind === "photo" && !isRawExtension(ext)) {
    try {
      const img = sharp(bytes, { failOn: "none" }).rotate();
      const meta = await img.metadata();
      const thumbBuf = await img
        .resize(320, 320, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      fs.writeFileSync(secureVaultThumbPath(dataDir, profileId, id), encryptFileBytes(dek, thumbBuf));
      catalogDb
        .prepare(`UPDATE file SET width = ?, height = ?, has_thumb = 1, enriched = 1 WHERE id = ?`)
        .run(meta.width ?? null, meta.height ?? null, id);
    } catch {
      /* leave for enrich */
    }
  } else if (kind === "video") {
    try {
      const tmp = path.join(path.dirname(abs), `${id}.src${ext || ".mp4"}`);
      fs.writeFileSync(tmp, bytes);
      try {
        const poster = await extractVideoPosterBuffer(tmp);
        const img = sharp(poster.buffer, { failOn: "none" });
        const meta = await img.metadata();
        const thumbBuf = await img
          .resize(320, 320, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer();
        fs.writeFileSync(secureVaultThumbPath(dataDir, profileId, id), encryptFileBytes(dek, thumbBuf));
        catalogDb
          .prepare(
            `UPDATE file SET width = ?, height = ?, duration = ?, has_thumb = 1, enriched = 1 WHERE id = ?`,
          )
          .run(meta.width ?? null, meta.height ?? null, poster.duration, id);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    } catch {
      /* leave for enrich */
    }
  }

  return { state: "success", fileId: id, relativePath: finalRel };
}

export function createUploadBatch(partial: Omit<UploadBatch, "files" | "state"> & { files: UploadFileProgress[] }): UploadBatch {
  return { ...partial, state: "running" };
}
