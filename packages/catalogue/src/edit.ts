import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  editHasChanges,
  emptyEditDocument,
  normalizeEditDocument,
  type EditDocument,
  type ExportMode,
} from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";
import { cacheDir } from "./db/catalog.js";

export function getEditProject(overlay: CatalogDb, fileId: string): {
  document: EditDocument;
  revision: number;
  hasEdits: boolean;
} {
  const row = overlay
    .prepare(`SELECT revision, document_json, has_edits FROM edit_project WHERE file_id = ?`)
    .get(fileId) as
    | { revision: number; document_json: string; has_edits: number }
    | undefined;
  if (!row) {
    return { document: emptyEditDocument(), revision: 0, hasEdits: false };
  }
  return {
    document: normalizeEditDocument(JSON.parse(row.document_json)),
    revision: row.revision,
    hasEdits: !!row.has_edits,
  };
}

export function saveEditProject(overlay: CatalogDb, fileId: string, document: EditDocument): {
  revision: number;
  hasEdits: boolean;
} {
  const hasEdits = editHasChanges(document);
  const existing = overlay.prepare(`SELECT revision FROM edit_project WHERE file_id = ?`).get(fileId) as
    | { revision: number }
    | undefined;
  const revision = (existing?.revision ?? 0) + 1;
  overlay
    .prepare(
      `INSERT INTO edit_project(file_id, revision, document_json, has_edits, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(file_id) DO UPDATE SET
         revision = excluded.revision,
         document_json = excluded.document_json,
         has_edits = excluded.has_edits,
         updated_at = excluded.updated_at`,
    )
    .run(fileId, revision, JSON.stringify(document), hasEdits ? 1 : 0, Date.now());
  return { revision, hasEdits };
}

export function revertEditProject(overlay: CatalogDb, fileId: string): void {
  overlay.prepare(`DELETE FROM edit_project WHERE file_id = ?`).run(fileId);
}

export async function renderEdit(
  sourcePath: string,
  document: EditDocument,
  outPath: string,
): Promise<void> {
  let pipeline = sharp(sourcePath, { failOn: "none" }).rotate(); // honor EXIF first
  const meta = await sharp(sourcePath, { failOn: "none" }).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;

  if (document.crop && w > 0 && h > 0) {
    const left = Math.max(0, Math.floor(document.crop.x * w));
    const top = Math.max(0, Math.floor(document.crop.y * h));
    const width = Math.max(1, Math.floor(document.crop.width * w));
    const height = Math.max(1, Math.floor(document.crop.height * h));
    pipeline = pipeline.extract({
      left,
      top,
      width: Math.min(width, w - left),
      height: Math.min(height, h - top),
    });
  }

  const angle = ((document.rotate + document.straightenDeg) % 360) as number;
  if (angle) pipeline = pipeline.rotate(angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } });
  if (document.flipH) pipeline = pipeline.flop();
  if (document.flipV) pipeline = pipeline.flip();

  const brightness = document.adjustments.brightness ?? 0;
  const contrast = document.adjustments.contrast ?? 0;
  const saturation = document.adjustments.saturation ?? 0;
  const hue = document.adjustments.hue ?? 0;
  if (brightness || contrast || saturation || hue) {
    pipeline = pipeline.modulate({
      brightness: 1 + brightness,
      saturation: 1 + saturation,
      hue: hue ? hue * 180 : undefined,
    });
    if (contrast) {
      const factor = 1 + contrast;
      pipeline = pipeline.linear(factor, -(128 * (factor - 1)));
    }
  }
  for (const layer of document.layers ?? []) {
    if (!layer.visible) continue;
    const amount =
      layer.opacity *
      (layer.type === "adjustment" && "amount" in layer && typeof layer.amount === "number"
        ? layer.amount
        : 1);
    if (layer.type === "adjustment") {
      switch (layer.adjustment) {
        case "bw":
          pipeline = pipeline.greyscale();
          break;
        case "sepia":
          pipeline = pipeline.tint({ r: 112, g: 66, b: 20 });
          break;
        case "invert":
          pipeline = pipeline.negate();
          break;
        case "posterize":
          pipeline = pipeline.modulate({ brightness: 1, saturation: 1 - amount * 0.5 });
          break;
        case "brightness":
        case "contrast":
        case "saturation":
        case "hue":
          /* covered by flat adjustments block */
          break;
        default:
          break;
      }
    }
    if (layer.type === "effect") {
      switch (layer.effect) {
        case "blurGaussian":
        case "blurBox":
        case "softPortrait":
          pipeline = pipeline.blur(Math.max(0.3, amount * 6));
          break;
        case "blurMotion":
          pipeline = pipeline.blur(Math.max(0.5, amount * 8));
          break;
        case "sharpen":
        case "unsharp":
          pipeline = pipeline.sharpen({ sigma: 0.5 + amount, m1: 1, m2: 0.5 + amount });
          break;
        case "median":
          pipeline = pipeline.median(Math.min(5, Math.max(1, Math.round(amount * 3))));
          break;
        case "pixelate":
          pipeline = pipeline.median(3).blur(1 + amount * 3);
          break;
        case "edge":
        case "emboss":
        case "outline":
          pipeline = pipeline.convolve({
            width: 3,
            height: 3,
            kernel: layer.effect === "emboss" ? [-2, -1, 0, -1, 1, 1, 0, 1, 2] : [0, -1, 0, -1, 4, -1, 0, -1, 0],
          });
          break;
        case "noise":
          pipeline = pipeline.modulate({ brightness: 1 + amount * 0.05 });
          break;
        case "vignette":
          /* approximated in client; export leaves unchanged */
          break;
        default:
          break;
      }
    }
  }
  if (document.canvasWidth && document.canvasHeight) {
    pipeline = pipeline.resize(document.canvasWidth, document.canvasHeight, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    });
  }
  if (document.resizeWidth && document.resizeHeight) {
    pipeline = pipeline.resize(document.resizeWidth, document.resizeHeight, { fit: "fill" });
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await pipeline.jpeg({ quality: 92 }).toFile(outPath);
}

export function editedCachePath(dataDir: string, catalogId: string, fileId: string, revision: number): string {
  const dir = path.join(cacheDir(dataDir, catalogId), "edited");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${fileId}-r${revision}.jpg`);
}

export async function ensureEditedRender(opts: {
  dataDir: string;
  catalogId: string;
  fileId: string;
  sourcePath: string;
  overlay: CatalogDb;
}): Promise<string | null> {
  const project = getEditProject(opts.overlay, opts.fileId);
  if (!project.hasEdits) return null;
  const out = editedCachePath(opts.dataDir, opts.catalogId, opts.fileId, project.revision);
  if (!fs.existsSync(out)) {
    await renderEdit(opts.sourcePath, project.document, out);
  }
  return out;
}

export async function exportEdited(opts: {
  sourcePath: string;
  document: EditDocument;
  mode: ExportMode;
  rootPath: string;
  relativePath: string;
  isRaw: boolean;
}): Promise<{ path: string; mode: ExportMode }> {
  const abs = path.join(opts.rootPath, opts.relativePath);
  if (opts.mode === "download") {
    const tmp = path.join(opts.rootPath, "Uploads", `export-${Date.now()}.jpg`);
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    await renderEdit(opts.sourcePath, opts.document, tmp);
    return { path: tmp, mode: "download" };
  }
  if (opts.mode === "alongside" || opts.isRaw) {
    const out = abs.replace(/\.[^.]+$/, "") + ".edited.jpg";
    await renderEdit(opts.sourcePath, opts.document, out);
    return { path: out, mode: opts.isRaw ? "alongside" : "alongside" };
  }
  // overwrite — writable non-RAW stills; sibling .bak first (Assumption Q25 pattern)
  const bak = `${abs}.bak`;
  if (fs.existsSync(abs) && !fs.existsSync(bak)) fs.copyFileSync(abs, bak);
  const tmp = `${abs}.tmp-export.jpg`;
  await renderEdit(opts.sourcePath, opts.document, tmp);
  if (/\.jpe?g$/i.test(abs)) {
    fs.renameSync(tmp, abs);
    return { path: abs, mode: "overwrite" };
  }
  const out = abs.replace(/\.[^.]+$/, "") + ".jpg";
  fs.renameSync(tmp, out);
  return { path: out, mode: "overwrite" };
}

export async function rotateInPlace(absPath: string, degrees: 90 | 180 | 270): Promise<void> {
  const bak = `${absPath}.bak`;
  if (!fs.existsSync(bak)) fs.copyFileSync(absPath, bak);
  const tmp = `${absPath}.rotate-tmp.jpg`;
  await sharp(absPath, { failOn: "none" }).rotate(degrees).jpeg({ quality: 95 }).toFile(tmp);
  fs.renameSync(tmp, absPath);
}

export async function straightenInPlace(absPath: string, degrees: number): Promise<void> {
  const bak = `${absPath}.bak`;
  if (!fs.existsSync(bak)) fs.copyFileSync(absPath, bak);
  const tmp = `${absPath}.straighten-tmp.jpg`;
  await sharp(absPath, { failOn: "none" })
    .rotate(degrees, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .jpeg({ quality: 95 })
    .toFile(tmp);
  fs.renameSync(tmp, absPath);
}

export async function repairInPlace(absPath: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const bak = `${absPath}.bak`;
    if (!fs.existsSync(bak)) fs.copyFileSync(absPath, bak);
    const tmp = `${absPath}.repair-tmp.jpg`;
    await sharp(absPath, { failOn: "none" }).jpeg({ quality: 95 }).toFile(tmp);
    fs.renameSync(tmp, absPath);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "repair failed" };
  }
}

export function invalidateFileCaches(
  catalogDb: CatalogDb,
  dataDir: string,
  catalogId: string,
  fileId: string,
): void {
  catalogDb
    .prepare(`UPDATE file SET has_thumb = 0, enriched = 0 WHERE id = ?`)
    .run(fileId);
  catalogDb.prepare(`DELETE FROM file_hash WHERE file_id = ?`).run(fileId);
  const thumb = path.join(cacheDir(dataDir, catalogId), `${fileId}.jpg`);
  fs.rmSync(thumb, { force: true });
  const editedDir = path.join(cacheDir(dataDir, catalogId), "edited");
  if (fs.existsSync(editedDir)) {
    for (const name of fs.readdirSync(editedDir)) {
      if (name.startsWith(`${fileId}-`)) fs.rmSync(path.join(editedDir, name), { force: true });
    }
  }
  catalogDb.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'pixels')`).run(fileId);
}
