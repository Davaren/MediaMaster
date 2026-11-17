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

export type RenderEditOptions = {
  format?: "jpeg" | "png" | "webp";
  quality?: number;
};

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** 3-point curve mid control → per-channel LUT (0–255). */
export function buildCurveLut(mid = 0.5): Buffer {
  const m = clamp01(mid);
  const lut = Buffer.alloc(256);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    // Quadratic Bezier from (0,0) through (0.5, m) to (1,1)
    const y = 2 * (1 - x) * x * m + x * x;
    lut[i] = Math.max(0, Math.min(255, Math.round(y * 255)));
  }
  return lut;
}

function shapeSvg(opts: {
  width: number;
  height: number;
  shape: "rect" | "ellipse" | "line" | "freeform" | "text";
  points: Array<{ x: number; y: number }>;
  stroke: string;
  fill: string;
  opacity: number;
  text?: string;
}): Buffer {
  const { width, height, shape, points, stroke, fill, opacity, text } = opts;
  const px = (p: { x: number; y: number }) => ({
    x: clamp01(p.x) * width,
    y: clamp01(p.y) * height,
  });
  let body = "";
  if (shape === "rect" && points.length >= 2) {
    const a = px(points[0]!);
    const b = px(points[1]!);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.max(1, Math.abs(b.x - a.x));
    const h = Math.max(1, Math.abs(b.y - a.y));
    body = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`;
  } else if (shape === "ellipse" && points.length >= 2) {
    const a = px(points[0]!);
    const b = px(points[1]!);
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    const rx = Math.max(1, Math.abs(b.x - a.x) / 2);
    const ry = Math.max(1, Math.abs(b.y - a.y) / 2);
    body = `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`;
  } else if (shape === "line" && points.length >= 2) {
    const a = px(points[0]!);
    const b = px(points[1]!);
    body = `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${stroke}" stroke-width="3"/>`;
  } else if (shape === "freeform" && points.length >= 2) {
    const d = points.map((p, i) => {
      const q = px(p);
      return `${i === 0 ? "M" : "L"}${q.x},${q.y}`;
    }).join(" ");
    body = `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="2"/>`;
  } else if (shape === "text" && points.length >= 1) {
    const a = px(points[0]!);
    const safe = (text || "Text").replace(/[<>&"]/g, "");
    body = `<text x="${a.x}" y="${a.y}" fill="${fill || stroke}" font-size="${Math.max(16, height * 0.04)}" font-family="sans-serif">${safe}</text>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g opacity="${clamp01(opacity)}">${body}</g></svg>`;
  return Buffer.from(svg);
}

function decodeDataUrl(dataUrl: string): Buffer | null {
  const m = /^data:[^;,]+(;base64)?,([\s\S]*)$/.exec(dataUrl.trim());
  if (!m) return null;
  try {
    return Buffer.from(m[2]!, m[1] ? "base64" : "utf8");
  } catch {
    return null;
  }
}

export async function renderEdit(
  sourcePath: string,
  document: EditDocument,
  outPath: string,
  opts: RenderEditOptions = {},
): Promise<void> {
  let pipeline = sharp(sourcePath, { failOn: "none" }).rotate(); // honor EXIF first
  const meta = await sharp(sourcePath, { failOn: "none" }).metadata();
  let w = meta.width ?? 0;
  let h = meta.height ?? 0;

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
    w = Math.min(width, w - left);
    h = Math.min(height, h - top);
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
    const modulate: { brightness?: number; saturation?: number; hue?: number } = {};
    if (brightness || saturation) {
      modulate.brightness = 1 + brightness;
      modulate.saturation = 1 + saturation;
    }
    if (hue) modulate.hue = hue * 180;
    if (Object.keys(modulate).length) pipeline = pipeline.modulate(modulate);
    if (contrast) {
      const factor = 1 + contrast;
      pipeline = pipeline.linear(factor, -(128 * (factor - 1)));
    }
  }

  const composites: sharp.OverlayOptions[] = [];

  for (const layer of document.layers ?? []) {
    if (!layer.visible) continue;
    const amount =
      layer.opacity *
      (("amount" in layer && typeof layer.amount === "number" ? layer.amount : 1) as number);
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
        case "levels": {
          const black = clamp01(layer.params?.black ?? 0) * 255;
          const white = Math.max(black + 1, clamp01(layer.params?.white ?? 1) * 255);
          const scale = 255 / (white - black);
          const offset = -black * scale;
          pipeline = pipeline.linear(scale, offset);
          break;
        }
        case "curves": {
          const mid = layer.params?.mid ?? amount;
          if (Math.abs(mid - 0.5) > 0.01) {
            const lut = buildCurveLut(mid);
            const buf = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
            const data = Buffer.from(buf.data);
            for (let i = 0; i < data.length; i += buf.info.channels) {
              data[i] = lut[data[i]!]!;
              data[i + 1] = lut[data[i + 1]!]!;
              data[i + 2] = lut[data[i + 2]!]!;
            }
            pipeline = sharp(data, {
              raw: { width: buf.info.width, height: buf.info.height, channels: buf.info.channels },
            });
            w = buf.info.width;
            h = buf.info.height;
          }
          break;
        }
        case "autoLevel": {
          const stats = await pipeline.clone().stats();
          const channels = stats.channels.slice(0, 3);
          const mins = channels.map((c) => c.min);
          const maxs = channels.map((c) => c.max);
          const minV = Math.min(...mins);
          const maxV = Math.max(...maxs);
          if (maxV > minV) {
            const scale = 255 / (maxV - minV);
            pipeline = pipeline.linear(scale, -minV * scale);
          }
          break;
        }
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
        case "vignette": {
          if (w > 0 && h > 0) {
            const strength = Math.round(amount * 180);
            const svg = Buffer.from(
              `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
                <defs><radialGradient id="g" cx="50%" cy="50%" r="65%">
                  <stop offset="60%" stop-color="black" stop-opacity="0"/>
                  <stop offset="100%" stop-color="black" stop-opacity="${clamp01(amount)}"/>
                </radialGradient></defs>
                <rect width="100%" height="100%" fill="url(#g)"/>
              </svg>`.replace(/\s+/g, " "),
            );
            composites.push({ input: svg, blend: "over" });
            void strength;
          }
          break;
        }
        default:
          // oil/glow/redeye/softPortrait remain follow-ups when sharp cannot approximate them
          break;
      }
    }
    if (layer.type === "shape" && w > 0 && h > 0) {
      composites.push({
        input: shapeSvg({
          width: w,
          height: h,
          shape: layer.shape,
          points: layer.points,
          stroke: layer.stroke || "#ffffff",
          fill: layer.fill || "transparent",
          opacity: layer.opacity,
          text: layer.text,
        }),
        blend: "over",
      });
    }
    if (layer.type === "raster" && layer.dataUrl && w > 0 && h > 0) {
      const buf = decodeDataUrl(layer.dataUrl);
      if (buf) {
        const overlay = sharp(buf).resize(w, h, { fit: "fill" }).ensureAlpha();
        if (layer.opacity < 1) {
          const raw = await overlay.raw().toBuffer({ resolveWithObject: true });
          const data = Buffer.from(raw.data);
          for (let i = 3; i < data.length; i += raw.info.channels) {
            data[i] = Math.round((data[i]! / 255) * layer.opacity * 255);
          }
          composites.push({
            input: await sharp(data, {
              raw: {
                width: raw.info.width,
                height: raw.info.height,
                channels: raw.info.channels,
              },
            })
              .png()
              .toBuffer(),
            blend:
              layer.blend === "multiply" || layer.blend === "screen" || layer.blend === "overlay"
                ? layer.blend
                : "over",
          });
        } else {
          composites.push({
            input: await overlay.png().toBuffer(),
            blend:
              layer.blend === "multiply" || layer.blend === "screen" || layer.blend === "overlay"
                ? layer.blend
                : "over",
          });
        }
      }
    }
  }

  if (composites.length) {
    pipeline = pipeline.composite(composites);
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
  const format = opts.format ?? "jpeg";
  const quality = Math.min(100, Math.max(1, opts.quality ?? 92));
  if (format === "png") {
    await pipeline.png().toFile(outPath);
  } else if (format === "webp") {
    await pipeline.webp({ quality }).toFile(outPath);
  } else {
    await pipeline.jpeg({ quality }).toFile(outPath);
  }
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
  format?: "jpeg" | "png" | "webp";
  quality?: number;
}): Promise<{ path: string; mode: ExportMode }> {
  const format = opts.format ?? "jpeg";
  const ext = format === "png" ? ".png" : format === "webp" ? ".webp" : ".jpg";
  const renderOpts: RenderEditOptions = { format, quality: opts.quality };
  const abs = path.join(opts.rootPath, opts.relativePath);
  if (opts.mode === "download") {
    const tmp = path.join(opts.rootPath, "Uploads", `export-${Date.now()}${ext}`);
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    await renderEdit(opts.sourcePath, opts.document, tmp, renderOpts);
    return { path: tmp, mode: "download" };
  }
  if (opts.mode === "alongside" || opts.isRaw) {
    const out = abs.replace(/\.[^.]+$/, "") + `.edited${ext}`;
    await renderEdit(opts.sourcePath, opts.document, out, renderOpts);
    return { path: out, mode: opts.isRaw ? "alongside" : "alongside" };
  }
  // overwrite — writable non-RAW stills; sibling .bak first (Assumption Q25 pattern)
  const bak = `${abs}.bak`;
  if (fs.existsSync(abs) && !fs.existsSync(bak)) fs.copyFileSync(abs, bak);
  const tmp = `${abs}.tmp-export${ext}`;
  await renderEdit(opts.sourcePath, opts.document, tmp, renderOpts);
  if (format === "jpeg" && /\.jpe?g$/i.test(abs)) {
    fs.renameSync(tmp, abs);
    return { path: abs, mode: "overwrite" };
  }
  const out = abs.replace(/\.[^.]+$/, "") + ext;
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
