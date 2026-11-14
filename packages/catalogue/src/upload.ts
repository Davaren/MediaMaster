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

export async function ingestUploadFile(opts: {
  catalogDb: CatalogDb;
  catalogId: string;
  rootPath: string;
  dataDir: string;
  relativeUnderUploads: string;
  bytes: Buffer;
  duplicatePolicy: "skip" | "keep-both";
}): Promise<{ state: UploadFileProgress["state"]; fileId?: string; message?: string; relativePath?: string }> {
  const { catalogDb, catalogId, rootPath, dataDir, relativeUnderUploads, bytes, duplicatePolicy } =
    opts;
  const name = path.basename(relativeUnderUploads);
  if (!isSupportedMediaName(name)) {
    return { state: "failure", message: "Unsupported file type" };
  }

  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  if (duplicatePolicy === "skip") {
    const existing = catalogDb
      .prepare(
        `SELECT file_id FROM file_hash WHERE sha256 = ? LIMIT 1`,
      )
      .get(sha256) as { file_id: string } | undefined;
    if (existing) {
      return { state: "skip", fileId: existing.file_id, message: "Duplicate SHA-256" };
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

export function createUploadBatch(partial: Omit<UploadBatch, "files" | "state"> & { files: UploadFileProgress[] }): UploadBatch {
  return { ...partial, state: "running" };
}
