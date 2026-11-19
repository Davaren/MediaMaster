/**
 * Multi-pass still recovery: local copies → bitstream → salvage → reconstruct.
 * Candidates are written under cacheDir/recover/{jobId}/{fileId}/.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { extractFfmpegFrame, ffmpegBinaryPath } from "./ffmpeg.js";
import { openImageForSharp } from "./imageDecode.js";

export type RepairFidelity = "original" | "partial" | "interpolated" | "generative" | "preview";

export type RepairStrategyId =
  | "restore_bak"
  | "sibling_copy"
  | "cached_thumb"
  | "sharp_tolerant"
  | "ffmpeg_still"
  | "external_decode"
  | "jpeg_header_repair"
  | "jpeg_prefix_search"
  | "jpeg_truncate"
  | "jpeg_rst_resync"
  | "jpeg_progressive"
  | "jpeg_luma"
  | "jpeg_embedded_spans"
  | "bmp_header_repair"
  | "bmp_clamp_height"
  | "png_idat_truncate"
  | "partial_salvage"
  | "embedded_thumbnail"
  | "block_smooth"
  | "conceal_extend"
  | "ai_fill_green";

export type RepairCandidate = {
  strategyId: RepairStrategyId;
  fidelity: RepairFidelity;
  keptPixelRatio: number;
  width: number;
  height: number;
  /** Relative to the file's recover folder (e.g. sharp_tolerant.jpg). */
  fileName: string;
  previewFileName: string;
  label: string;
};

export type RepairProbe = {
  healthy: boolean;
  width: number;
  height: number;
  fillRatio: number;
  /** Row index where contiguous good content from the top ends (0-based). */
  goodHeight: number;
  /** Column index for contiguous good content from the left. */
  goodWidth: number;
  missingEoi: boolean;
  error?: string;
};

export type FileRecoverResult = {
  fileId: string;
  status: "skipped_healthy" | "candidates" | "failed";
  probe: RepairProbe;
  candidates: RepairCandidate[];
  errors: string[];
};

export type RepairManifest = {
  jobId: string;
  catalogId: string;
  createdAt: number;
  scopeMode: "unhealthy" | "all";
  aiFillGreen: boolean;
  files: FileRecoverResult[];
  recovered: number;
  failed: number;
  skipped: number;
  total: number;
};

export type RecoverFileContext = {
  fileId: string;
  absPath: string;
  extension: string;
  /** Absolute path to catalogue thumb if present. */
  thumbPath?: string;
  /** Absolute paths of exact-duplicate siblings that may be healthier. */
  siblingPaths?: string[];
  outDir: string;
  enabledStrategies?: RepairStrategyId[];
  aiFillGreen?: boolean;
  /** Optional AI inpaint: write repaired pixels to outPath; return true on success. */
  aiFill?: (args: {
    sourcePath: string;
    maskPath: string;
    outPath: string;
  }) => Promise<boolean>;
};

const FIDELITY_RANK: Record<RepairFidelity, number> = {
  original: 5,
  partial: 4,
  interpolated: 3,
  generative: 2,
  preview: 1,
};

const MAX_CANDIDATES = 8;
const FILL_RATIO_UNHEALTHY = 0.12;
const PREVIEW_EDGE = 320;

const JPEG_EXTS = new Set([".jpg", ".jpeg", ".jpe", ".jfif"]);
const PNG_EXTS = new Set([".png"]);
const BMP_EXTS = new Set([".bmp", ".dib"]);
const WEBP_EXTS = new Set([".webp"]);
const HEIC_EXTS = new Set([".heic", ".heif"]);

export function compareCandidates(a: RepairCandidate, b: RepairCandidate): number {
  const fd = FIDELITY_RANK[b.fidelity] - FIDELITY_RANK[a.fidelity];
  if (fd !== 0) return fd;
  const kd = b.keptPixelRatio - a.keptPixelRatio;
  if (kd !== 0) return kd;
  return b.width * b.height - a.width * a.height;
}

export function recoverJobDir(cacheRoot: string, jobId: string): string {
  return path.join(cacheRoot, "recover", jobId);
}

export function recoverFileDir(cacheRoot: string, jobId: string, fileId: string): string {
  return path.join(recoverJobDir(cacheRoot, jobId), fileId);
}

export function readRepairManifest(cacheRoot: string, jobId: string): RepairManifest | null {
  const p = path.join(recoverJobDir(cacheRoot, jobId), "manifest.json");
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as RepairManifest;
  } catch {
    return null;
  }
}

export function writeRepairManifest(cacheRoot: string, manifest: RepairManifest): void {
  const dir = recoverJobDir(cacheRoot, manifest.jobId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
}

function strategyEnabled(ctx: RecoverFileContext, id: RepairStrategyId): boolean {
  if (!ctx.enabledStrategies?.length) return true;
  return ctx.enabledStrategies.includes(id);
}

function isJpeg(ext: string): boolean {
  return JPEG_EXTS.has(ext.toLowerCase());
}
function isPng(ext: string): boolean {
  return PNG_EXTS.has(ext.toLowerCase());
}
function isBmp(ext: string): boolean {
  return BMP_EXTS.has(ext.toLowerCase());
}
function isWebp(ext: string): boolean {
  return WEBP_EXTS.has(ext.toLowerCase());
}
function isHeic(ext: string): boolean {
  return HEIC_EXTS.has(ext.toLowerCase());
}

/** Sample raw RGB for fill / good-region heuristics. */
async function analyzeRgb(
  input: string | Buffer,
  maxEdge = 256,
): Promise<{
  width: number;
  height: number;
  fillRatio: number;
  goodHeight: number;
  goodWidth: number;
  meanG: number;
  meanR: number;
  meanB: number;
}> {
  const { data, info } = await sharp(input, { failOn: "none" })
    .rotate()
    .resize(maxEdge, maxEdge, { fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const channels = info.channels;
  let fill = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  const total = w * h;
  const rowFill = new Array<number>(h).fill(0);
  const colFill = new Array<number>(w).fill(0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * channels;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      sumR += r;
      sumG += g;
      sumB += b;
      const nearSolid =
        (Math.abs(r - g) < 12 && Math.abs(g - b) < 12 && (r < 18 || r > 240)) ||
        (g > r + 40 && g > b + 40 && g > 80) ||
        (r < 8 && g < 8 && b < 8);
      if (nearSolid) {
        fill += 1;
        rowFill[y]! += 1;
        colFill[x]! += 1;
      }
    }
  }
  let goodHeight = h;
  for (let y = 0; y < h; y++) {
    if (rowFill[y]! / w > 0.55) {
      goodHeight = Math.max(1, y);
      break;
    }
  }
  let goodWidth = w;
  for (let x = 0; x < w; x++) {
    if (colFill[x]! / h > 0.55) {
      goodWidth = Math.max(1, x);
      break;
    }
  }
  // Prefer the larger contiguous top-left rectangle.
  if (goodHeight < h * 0.15 && goodWidth > goodHeight) {
    /* keep both */
  }
  return {
    width: w,
    height: h,
    fillRatio: total ? fill / total : 1,
    goodHeight,
    goodWidth,
    meanR: sumR / Math.max(1, total),
    meanG: sumG / Math.max(1, total),
    meanB: sumB / Math.max(1, total),
  };
}

export async function probeImage(absPath: string, extension: string): Promise<RepairProbe> {
  const missingEoi = isJpeg(extension) ? !hasJpegEoi(fs.readFileSync(absPath)) : false;
  try {
    const source = await openImageForSharp(absPath, extension);
    const meta = await sharp(source, { failOn: "none" }).metadata();
    const fullW = meta.width ?? 0;
    const fullH = meta.height ?? 0;
    const a = await analyzeRgb(source);
    const scaleX = fullW && a.width ? fullW / a.width : 1;
    const scaleY = fullH && a.height ? fullH / a.height : 1;
    const fillRatio = a.fillRatio;
    const healthy = fillRatio < FILL_RATIO_UNHEALTHY && fullW > 0 && fullH > 0 && !missingEoi;
    return {
      healthy,
      width: fullW,
      height: fullH,
      fillRatio,
      goodHeight: Math.max(1, Math.round(a.goodHeight * scaleY)),
      goodWidth: Math.max(1, Math.round(a.goodWidth * scaleX)),
      missingEoi,
    };
  } catch (e) {
    return {
      healthy: false,
      width: 0,
      height: 0,
      fillRatio: 1,
      goodHeight: 0,
      goodWidth: 0,
      missingEoi,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

function hasJpegEoi(buf: Buffer): boolean {
  for (let i = buf.length - 2; i >= 0; i--) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd9) return true;
  }
  return false;
}

function findJpegEoiOffset(buf: Buffer): number {
  for (let i = buf.length - 2; i >= 0; i--) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd9) return i + 2;
  }
  return -1;
}

/** Find SOI…EOI spans in a buffer (including nested EXIF thumbs). */
export function findJpegSpans(buf: Buffer): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  let i = 0;
  while (i < buf.length - 1) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd8) {
      const start = i;
      let j = i + 2;
      while (j < buf.length - 1) {
        if (buf[j] === 0xff && buf[j + 1] === 0xd9) {
          spans.push({ start, end: j + 2 });
          i = j + 2;
          break;
        }
        j += 1;
      }
      if (j >= buf.length - 1) break;
    } else {
      i += 1;
    }
  }
  return spans;
}

async function writeCandidateFromBuffer(
  outDir: string,
  strategyId: RepairStrategyId,
  buffer: Buffer,
  fidelity: RepairFidelity,
  keptPixelRatio: number,
  label: string,
  format: "jpeg" | "png" | "webp" = "jpeg",
): Promise<RepairCandidate | null> {
  try {
    const a = await analyzeRgb(buffer);
    if (fidelity === "original" && a.fillRatio >= 0.55) return null;
    if ((fidelity === "original" || fidelity === "partial") && a.fillRatio >= 0.85) return null;
    const ext = format === "png" ? ".png" : format === "webp" ? ".webp" : ".jpg";
    const fileName = `${strategyId}${ext}`;
    const previewFileName = `${strategyId}.preview.jpg`;
    const fullPath = path.join(outDir, fileName);
    const previewPath = path.join(outDir, previewFileName);
    let pipeline = sharp(buffer, { failOn: "none" });
    if (format === "png") pipeline = pipeline.png();
    else if (format === "webp") pipeline = pipeline.webp({ quality: 90 });
    else pipeline = pipeline.jpeg({ quality: 92 });
    await pipeline.toFile(fullPath);
    const meta = await sharp(fullPath, { failOn: "none" }).metadata();
    await sharp(fullPath, { failOn: "none" })
      .resize(PREVIEW_EDGE, PREVIEW_EDGE, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toFile(previewPath);
    return {
      strategyId,
      fidelity,
      keptPixelRatio: Math.max(0, Math.min(1, keptPixelRatio)),
      width: meta.width ?? a.width,
      height: meta.height ?? a.height,
      fileName,
      previewFileName,
      label,
    };
  } catch {
    return null;
  }
}

async function writeCandidateFromPath(
  outDir: string,
  strategyId: RepairStrategyId,
  absPath: string,
  fidelity: RepairFidelity,
  keptPixelRatio: number,
  label: string,
  format: "jpeg" | "png" | "webp" = "jpeg",
): Promise<RepairCandidate | null> {
  try {
    const buf = await sharp(absPath, { failOn: "none" }).toBuffer();
    return writeCandidateFromBuffer(outDir, strategyId, buf, fidelity, keptPixelRatio, label, format);
  } catch {
    return null;
  }
}

async function encodePreserving(
  source: string | Buffer,
  extension: string,
): Promise<{ buffer: Buffer; format: "jpeg" | "png" | "webp" }> {
  const ext = extension.toLowerCase();
  const img = sharp(source, { failOn: "none" }).rotate();
  if (isPng(ext)) {
    return { buffer: await img.png().toBuffer(), format: "png" };
  }
  if (isWebp(ext)) {
    return { buffer: await img.webp({ quality: 92 }).toBuffer(), format: "webp" };
  }
  return { buffer: await img.jpeg({ quality: 92 }).toBuffer(), format: "jpeg" };
}

async function tryDecodeBuffer(buf: Buffer): Promise<Buffer | null> {
  try {
    return await sharp(buf, { failOn: "none" }).jpeg({ quality: 90 }).toBuffer();
  } catch {
    return null;
  }
}

/** Longest prefix that decodes with fillRatio below threshold (binary search). */
export async function jpegPrefixSearch(buf: Buffer): Promise<{ buffer: Buffer; fillRatio: number } | null> {
  if (buf.length < 64) return null;
  const tryLen = async (len: number) => {
    const slice = ensureJpegSoiEoi(buf.subarray(0, len));
    const decoded = await tryDecodeBuffer(slice);
    if (!decoded) return null;
    const a = await analyzeRgb(decoded);
    if (a.width <= 0) return null;
    return { buffer: decoded, fillRatio: a.fillRatio };
  };
  // Prefer the full buffer with EOI patched when it already looks usable.
  const fullTry = await tryLen(buf.length);
  if (fullTry && fullTry.fillRatio < 0.55) return fullTry;

  let lo = Math.min(1024, buf.length);
  let hi = buf.length;
  let best: { buffer: Buffer; fillRatio: number } | null = fullTry;
  for (let iter = 0; iter < 18 && lo <= hi; iter++) {
    const mid = Math.floor((lo + hi) / 2);
    const decoded = await tryLen(mid);
    if (!decoded) {
      hi = mid - 1;
      continue;
    }
    if (decoded.fillRatio < 0.85) {
      best = decoded;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function ensureJpegSoiEoi(buf: Buffer): Buffer {
  let out = buf;
  if (out.length < 2 || out[0] !== 0xff || out[1] !== 0xd8) {
    out = Buffer.concat([Buffer.from([0xff, 0xd8]), out]);
  }
  if (!hasJpegEoi(out)) {
    out = Buffer.concat([out, Buffer.from([0xff, 0xd9])]);
  }
  return out;
}

/** Minimal standard luminance/chrominance DQT + DHT rebuild is best-effort: SOI/EOI + strip broken markers. */
export function jpegHeaderRepairBytes(buf: Buffer): Buffer {
  let repaired = ensureJpegSoiEoi(buf);
  // If no SOF0/SOF2 found, we cannot invent dimensions — return SOI/EOI fixed buffer only.
  return repaired;
}

function parseBmpInfo(buf: Buffer): {
  dataOffset: number;
  width: number;
  height: number;
  bitCount: number;
  rowStride: number;
} | null {
  if (buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d) return null;
  const dataOffset = buf.readUInt32LE(10);
  const width = buf.readInt32LE(18);
  const height = Math.abs(buf.readInt32LE(22));
  const bitCount = buf.readUInt16LE(28);
  const rowStride = Math.floor((width * bitCount + 31) / 32) * 4;
  return { dataOffset, width, height, bitCount, rowStride };
}

export function bmpClampHeightBuffer(buf: Buffer): Buffer | null {
  const info = parseBmpInfo(buf);
  if (!info || info.rowStride <= 0) return null;
  const available = Math.max(0, buf.length - info.dataOffset);
  const maxRows = Math.floor(available / info.rowStride);
  if (maxRows <= 0 || maxRows >= info.height) return null;
  const out = Buffer.from(buf);
  const signed = buf.readInt32LE(22);
  out.writeInt32LE(signed < 0 ? -maxRows : maxRows, 22);
  const newSize = info.dataOffset + maxRows * info.rowStride;
  out.writeUInt32LE(newSize, 2);
  out.writeUInt32LE(maxRows * info.rowStride, 34);
  return out.subarray(0, Math.min(out.length, newSize));
}

export function bmpHeaderRepairBuffer(buf: Buffer): Buffer | null {
  if (buf.length < 54) return null;
  let out = Buffer.from(buf);
  if (out[0] !== 0x42 || out[1] !== 0x4d) {
    out = Buffer.concat([Buffer.from([0x42, 0x4d]), out]);
  }
  const info = parseBmpInfo(out);
  if (!info) return null;
  let dataOffset = info.dataOffset;
  if (dataOffset < 54 || dataOffset > out.length) {
    dataOffset = 54;
    out.writeUInt32LE(dataOffset, 10);
  }
  const bitCount = info.bitCount || 24;
  out.writeUInt16LE(bitCount, 28);
  const width = Math.max(1, info.width);
  out.writeInt32LE(width, 18);
  const rowStride = Math.floor((width * bitCount + 31) / 32) * 4;
  const maxRows = Math.floor(Math.max(0, out.length - dataOffset) / Math.max(1, rowStride));
  if (maxRows <= 0) return null;
  const signed = out.readInt32LE(22);
  const height = Math.min(info.height || maxRows, maxRows);
  out.writeInt32LE(signed < 0 ? -height : height, 22);
  const newSize = dataOffset + height * rowStride;
  out.writeUInt32LE(newSize, 2);
  out.writeUInt32LE(height * rowStride, 34);
  return out.subarray(0, Math.min(out.length, newSize));
}

/** Drop truncated trailing IDAT; keep IHDR..complete IDATs..IEND. */
export function pngIdatTruncate(buf: Buffer): Buffer | null {
  if (buf.length < 8) return null;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buf.subarray(0, 8).equals(sig)) return null;
  const chunks: Buffer[] = [sig];
  let i = 8;
  let sawIdat = false;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.subarray(i + 4, i + 8).toString("ascii");
    const total = 12 + len;
    if (i + total > buf.length) {
      // Truncated chunk — stop before it.
      break;
    }
    const chunk = buf.subarray(i, i + total);
    if (type === "IDAT") sawIdat = true;
    if (type === "IEND") {
      chunks.push(chunk);
      break;
    }
    chunks.push(chunk);
    i += total;
  }
  if (!sawIdat) return null;
  const last = chunks[chunks.length - 1];
  if (!last || last.subarray(4, 8).toString("ascii") !== "IEND") {
    // Append IEND
    const iend = Buffer.alloc(12);
    iend.writeUInt32BE(0, 0);
    iend.write("IEND", 4);
    // CRC for empty IEND
    iend.writeUInt32BE(0xae426082, 8);
    chunks.push(iend);
  }
  return Buffer.concat(chunks);
}

async function extractEmbeddedThumbnail(buf: Buffer): Promise<Buffer | null> {
  const spans = findJpegSpans(buf);
  // Skip the outermost if it is the whole file; prefer smaller inner spans first (EXIF thumbs).
  const sorted = [...spans].sort((a, b) => a.end - a.start - (b.end - b.start));
  for (const span of sorted) {
    if (span.end - span.start < 500) continue;
    if (span.start === 0 && span.end === buf.length) continue;
    const slice = buf.subarray(span.start, span.end);
    const decoded = await tryDecodeBuffer(slice);
    if (decoded) {
      const a = await analyzeRgb(decoded);
      if (a.fillRatio < 0.35 && a.width >= 32) return decoded;
    }
  }
  return null;
}

async function partialSalvage(
  source: string | Buffer,
  probe: RepairProbe,
): Promise<{ buffer: Buffer; kept: number } | null> {
  if (probe.width <= 0 || probe.height <= 0) return null;
  const cropW = Math.max(8, Math.min(probe.width, probe.goodWidth || probe.width));
  const cropH = Math.max(8, Math.min(probe.height, probe.goodHeight || probe.height));
  if (cropW * cropH > probe.width * probe.height * 0.95 && probe.fillRatio < FILL_RATIO_UNHEALTHY) {
    return null;
  }
  try {
    const buffer = await sharp(source, { failOn: "none" })
      .extract({ left: 0, top: 0, width: cropW, height: cropH })
      .jpeg({ quality: 92 })
      .toBuffer();
    const kept = (cropW * cropH) / Math.max(1, probe.width * probe.height);
    return { buffer, kept };
  } catch {
    return null;
  }
}

async function concealExtend(
  source: string | Buffer,
  probe: RepairProbe,
): Promise<Buffer | null> {
  if (probe.width <= 0 || probe.height <= 0) return null;
  const goodH = Math.max(1, Math.min(probe.height, probe.goodHeight || 1));
  try {
    const base = sharp(source, { failOn: "none" }).ensureAlpha();
    const meta = await base.metadata();
    const w = meta.width ?? probe.width;
    const h = meta.height ?? probe.height;
    const rowH = Math.max(1, Math.min(goodH, h));
    const goodRow = await sharp(source, { failOn: "none" })
      .extract({ left: 0, top: Math.max(0, rowH - 1), width: w, height: 1 })
      .resize(w, h - rowH + 1, { kernel: "nearest" })
      .ensureAlpha()
      .toBuffer();
    const top = await sharp(source, { failOn: "none" })
      .extract({ left: 0, top: 0, width: w, height: rowH })
      .ensureAlpha()
      .toBuffer();
    return await sharp({
      create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
    })
      .composite([
        { input: top, top: 0, left: 0 },
        { input: goodRow, top: Math.max(0, rowH - 1), left: 0 },
      ])
      .jpeg({ quality: 90 })
      .toBuffer();
  } catch {
    return null;
  }
}

async function blockSmooth(source: string | Buffer, probe: RepairProbe): Promise<Buffer | null> {
  try {
    const img = sharp(source, { failOn: "none" });
    const meta = await img.metadata();
    const w = meta.width ?? probe.width;
    const h = meta.height ?? probe.height;
    if (!w || !h) return null;
    const goodH = Math.max(1, Math.min(h, probe.goodHeight || Math.floor(h * (1 - probe.fillRatio))));
    const blurred = await sharp(source, { failOn: "none" })
      .blur(12)
      .ensureAlpha()
      .toBuffer();
    const top = await sharp(source, { failOn: "none" })
      .extract({ left: 0, top: 0, width: w, height: goodH })
      .ensureAlpha()
      .toBuffer();
    // Feather: use blurred full frame under sharp top strip.
    return await sharp(blurred)
      .composite([{ input: top, top: 0, left: 0 }])
      .jpeg({ quality: 90 })
      .toBuffer();
  } catch {
    return null;
  }
}

async function jpegLumaBuffer(buf: Buffer): Promise<Buffer | null> {
  try {
    return await sharp(buf, { failOn: "none" }).grayscale().jpeg({ quality: 90 }).toBuffer();
  } catch {
    return null;
  }
}

async function pushCandidate(
  list: RepairCandidate[],
  errors: string[],
  strategy: RepairStrategyId,
  run: () => Promise<RepairCandidate | null>,
): Promise<void> {
  try {
    const c = await run();
    if (c) list.push(c);
  } catch (e) {
    errors.push(`${strategy}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Run multi-pass recovery for one file. Writes candidates under ctx.outDir.
 */
export async function recoverFile(ctx: RecoverFileContext): Promise<FileRecoverResult> {
  fs.mkdirSync(ctx.outDir, { recursive: true });
  const ext = ctx.extension.toLowerCase();
  const probe = await probeImage(ctx.absPath, ext);
  const errors: string[] = [];
  const candidates: RepairCandidate[] = [];

  const skipHealthy = probe.healthy;
  // Still allow local-copy strategies even when "healthy" if caller wants all — handled by caller scope.

  // --- A. Local copies ---
  if (strategyEnabled(ctx, "restore_bak")) {
    const bak = `${ctx.absPath}.bak`;
    if (fs.existsSync(bak)) {
      await pushCandidate(candidates, errors, "restore_bak", async () => {
        const bakProbe = await probeImage(bak, ext);
        if (!bakProbe.healthy && bakProbe.fillRatio >= probe.fillRatio) return null;
        const enc = await encodePreserving(bak, ext);
        return writeCandidateFromBuffer(
          ctx.outDir,
          "restore_bak",
          enc.buffer,
          "original",
          1,
          "Previous .bak backup",
          enc.format,
        );
      });
    }
  }

  if (strategyEnabled(ctx, "sibling_copy") && ctx.siblingPaths?.length) {
    for (const sib of ctx.siblingPaths) {
      if (!fs.existsSync(sib) || path.resolve(sib) === path.resolve(ctx.absPath)) continue;
      await pushCandidate(candidates, errors, "sibling_copy", async () => {
        const sp = await probeImage(sib, path.extname(sib));
        if (!sp.healthy) return null;
        const enc = await encodePreserving(sib, path.extname(sib) || ext);
        return writeCandidateFromBuffer(
          ctx.outDir,
          "sibling_copy",
          enc.buffer,
          "original",
          1,
          "Exact duplicate sibling",
          enc.format,
        );
      });
      if (candidates.some((c) => c.strategyId === "sibling_copy")) break;
    }
  }

  if (strategyEnabled(ctx, "cached_thumb") && ctx.thumbPath && fs.existsSync(ctx.thumbPath)) {
    await pushCandidate(candidates, errors, "cached_thumb", async () =>
      writeCandidateFromPath(
        ctx.outDir,
        "cached_thumb",
        ctx.thumbPath!,
        "preview",
        0.05,
        "Library thumbnail",
      ),
    );
  }

  if (skipHealthy && candidates.length === 0) {
    return {
      fileId: ctx.fileId,
      status: "skipped_healthy",
      probe,
      candidates: [],
      errors,
    };
  }

  let fileBuf: Buffer | null = null;
  try {
    fileBuf = fs.readFileSync(ctx.absPath);
  } catch (e) {
    errors.push(`read: ${e instanceof Error ? e.message : String(e)}`);
    return { fileId: ctx.fileId, status: "failed", probe, candidates, errors };
  }

  // --- B. Bitstream ---
  if (strategyEnabled(ctx, "sharp_tolerant")) {
    await pushCandidate(candidates, errors, "sharp_tolerant", async () => {
      const source = await openImageForSharp(ctx.absPath, ext);
      const enc = await encodePreserving(source, ext);
      return writeCandidateFromBuffer(
        ctx.outDir,
        "sharp_tolerant",
        enc.buffer,
        "original",
        1 - probe.fillRatio,
        "Sharp tolerant re-encode",
        enc.format,
      );
    });
  }

  if (strategyEnabled(ctx, "ffmpeg_still") && ffmpegBinaryPath()) {
    await pushCandidate(candidates, errors, "ffmpeg_still", async () => {
      const { buffer } = await extractFfmpegFrame(ctx.absPath);
      return writeCandidateFromBuffer(
        ctx.outDir,
        "ffmpeg_still",
        buffer,
        "original",
        1 - probe.fillRatio,
        "ffmpeg still decode",
      );
    });
  }

  if (strategyEnabled(ctx, "external_decode") && (isHeic(ext) || isBmp(ext))) {
    await pushCandidate(candidates, errors, "external_decode", async () => {
      const source = await openImageForSharp(ctx.absPath, ext);
      const enc = await encodePreserving(source, ".jpg");
      return writeCandidateFromBuffer(
        ctx.outDir,
        "external_decode",
        enc.buffer,
        "original",
        1 - probe.fillRatio,
        "External decode (HEIC/BMP)",
      );
    });
  }

  if (isJpeg(ext) && fileBuf) {
    if (strategyEnabled(ctx, "jpeg_header_repair")) {
      await pushCandidate(candidates, errors, "jpeg_header_repair", async () => {
        const repaired = jpegHeaderRepairBytes(fileBuf!);
        const decoded = await tryDecodeBuffer(repaired);
        if (!decoded) return null;
        return writeCandidateFromBuffer(
          ctx.outDir,
          "jpeg_header_repair",
          decoded,
          "original",
          1 - probe.fillRatio,
          "JPEG SOI/EOI header repair",
        );
      });
    }

    if (strategyEnabled(ctx, "jpeg_prefix_search")) {
      await pushCandidate(candidates, errors, "jpeg_prefix_search", async () => {
        const found = await jpegPrefixSearch(fileBuf!);
        if (!found) return null;
        return writeCandidateFromBuffer(
          ctx.outDir,
          "jpeg_prefix_search",
          found.buffer,
          "partial",
          1 - found.fillRatio,
          "Longest decodable JPEG prefix",
        );
      });
    }

    if (strategyEnabled(ctx, "jpeg_truncate")) {
      await pushCandidate(candidates, errors, "jpeg_truncate", async () => {
        const eoi = findJpegEoiOffset(fileBuf!);
        let slice = eoi > 0 ? fileBuf!.subarray(0, eoi) : ensureJpegSoiEoi(fileBuf!);
        const decoded = await tryDecodeBuffer(slice);
        if (!decoded) return null;
        return writeCandidateFromBuffer(
          ctx.outDir,
          "jpeg_truncate",
          decoded,
          "partial",
          1 - probe.fillRatio,
          "Truncate at EOI / strip trailer",
        );
      });
    }

    if (strategyEnabled(ctx, "jpeg_rst_resync")) {
      await pushCandidate(candidates, errors, "jpeg_rst_resync", async () => {
        // Best-effort: cut at last restart marker then EOI.
        const buf = fileBuf!;
        let lastRst = -1;
        for (let i = 0; i < buf.length - 1; i++) {
          if (buf[i] === 0xff && buf[i + 1]! >= 0xd0 && buf[i + 1]! <= 0xd7) lastRst = i;
        }
        if (lastRst < 0) return null;
        const slice = ensureJpegSoiEoi(buf.subarray(0, lastRst));
        const decoded = await tryDecodeBuffer(slice);
        if (!decoded) return null;
        return writeCandidateFromBuffer(
          ctx.outDir,
          "jpeg_rst_resync",
          decoded,
          "partial",
          0.5,
          "JPEG restart-marker resync",
        );
      });
    }

    if (strategyEnabled(ctx, "jpeg_progressive")) {
      await pushCandidate(candidates, errors, "jpeg_progressive", async () => {
        // Sharp/libvips decodes progressive scans available; re-encode what we get.
        const decoded = await tryDecodeBuffer(fileBuf!);
        if (!decoded) return null;
        const a = await analyzeRgb(decoded);
        if (a.fillRatio > 0.6) return null;
        return writeCandidateFromBuffer(
          ctx.outDir,
          "jpeg_progressive",
          decoded,
          "partial",
          1 - a.fillRatio,
          "Progressive JPEG early scans",
        );
      });
    }

    if (strategyEnabled(ctx, "jpeg_luma")) {
      await pushCandidate(candidates, errors, "jpeg_luma", async () => {
        const a = await analyzeRgb(fileBuf!);
        // Green cast: G dominates.
        if (!(a.meanG > a.meanR + 25 && a.meanG > a.meanB + 25) && a.fillRatio < 0.2) return null;
        const luma = await jpegLumaBuffer(fileBuf!);
        if (!luma) return null;
        return writeCandidateFromBuffer(
          ctx.outDir,
          "jpeg_luma",
          luma,
          "partial",
          0.7,
          "Luminance-only decode",
        );
      });
    }

    if (strategyEnabled(ctx, "jpeg_embedded_spans")) {
      await pushCandidate(candidates, errors, "jpeg_embedded_spans", async () => {
        const spans = findJpegSpans(fileBuf!);
        let best: Buffer | null = null;
        let bestArea = 0;
        for (const span of spans) {
          if (span.start === 0 && span.end === fileBuf!.length) continue;
          const slice = fileBuf!.subarray(span.start, span.end);
          const decoded = await tryDecodeBuffer(slice);
          if (!decoded) continue;
          const meta = await sharp(decoded, { failOn: "none" }).metadata();
          const area = (meta.width ?? 0) * (meta.height ?? 0);
          const an = await analyzeRgb(decoded);
          if (an.fillRatio > 0.4) continue;
          if (area > bestArea) {
            bestArea = area;
            best = decoded;
          }
        }
        if (!best) return null;
        return writeCandidateFromBuffer(
          ctx.outDir,
          "jpeg_embedded_spans",
          best,
          "preview",
          0.2,
          "Embedded JPEG span",
        );
      });
    }
  }

  if (isBmp(ext) && fileBuf) {
    if (strategyEnabled(ctx, "bmp_header_repair")) {
      await pushCandidate(candidates, errors, "bmp_header_repair", async () => {
        const repaired = bmpHeaderRepairBuffer(fileBuf!);
        if (!repaired) return null;
        const enc = await encodePreserving(repaired, ".bmp");
        return writeCandidateFromBuffer(
          ctx.outDir,
          "bmp_header_repair",
          enc.buffer,
          "partial",
          0.8,
          "BMP header repair",
        );
      });
    }
    if (strategyEnabled(ctx, "bmp_clamp_height")) {
      await pushCandidate(candidates, errors, "bmp_clamp_height", async () => {
        const clamped = bmpClampHeightBuffer(fileBuf!);
        if (!clamped) return null;
        const enc = await encodePreserving(clamped, ".bmp");
        return writeCandidateFromBuffer(
          ctx.outDir,
          "bmp_clamp_height",
          enc.buffer,
          "partial",
          0.7,
          "BMP height clamp",
        );
      });
    }
  }

  if (isPng(ext) && fileBuf && strategyEnabled(ctx, "png_idat_truncate")) {
    await pushCandidate(candidates, errors, "png_idat_truncate", async () => {
      const truncated = pngIdatTruncate(fileBuf!);
      if (!truncated) return null;
      const enc = await encodePreserving(truncated, ".png");
      return writeCandidateFromBuffer(
        ctx.outDir,
        "png_idat_truncate",
        enc.buffer,
        "partial",
        0.7,
        "PNG truncated IDAT salvage",
        "png",
      );
    });
  }

  // --- C. Salvage ---
  let decodeSource: string | Buffer = ctx.absPath;
  try {
    decodeSource = await openImageForSharp(ctx.absPath, ext);
  } catch {
    /* keep path */
  }

  if (strategyEnabled(ctx, "partial_salvage") && (!probe.healthy || probe.fillRatio >= FILL_RATIO_UNHEALTHY)) {
    await pushCandidate(candidates, errors, "partial_salvage", async () => {
      const salvaged = await partialSalvage(decodeSource, probe);
      if (!salvaged) return null;
      return writeCandidateFromBuffer(
        ctx.outDir,
        "partial_salvage",
        salvaged.buffer,
        "partial",
        salvaged.kept,
        `Salvaged crop ${probe.goodWidth}×${probe.goodHeight}`,
      );
    });
  }

  if (isJpeg(ext) && fileBuf && strategyEnabled(ctx, "embedded_thumbnail")) {
    await pushCandidate(candidates, errors, "embedded_thumbnail", async () => {
      const thumb = await extractEmbeddedThumbnail(fileBuf!);
      if (!thumb) return null;
      return writeCandidateFromBuffer(
        ctx.outDir,
        "embedded_thumbnail",
        thumb,
        "preview",
        0.1,
        "Embedded preview (low res)",
      );
    });
  }

  // --- D. Reconstruct ---
  const needReconstruct = !probe.healthy || probe.fillRatio >= FILL_RATIO_UNHEALTHY;
  if (needReconstruct) {
    if (strategyEnabled(ctx, "block_smooth")) {
      await pushCandidate(candidates, errors, "block_smooth", async () => {
        const buf = await blockSmooth(decodeSource, probe);
        if (!buf) return null;
        return writeCandidateFromBuffer(
          ctx.outDir,
          "block_smooth",
          buf,
          "interpolated",
          1 - probe.fillRatio,
          "Block smooth / interpolate",
        );
      });
    }
    if (strategyEnabled(ctx, "conceal_extend")) {
      await pushCandidate(candidates, errors, "conceal_extend", async () => {
        const buf = await concealExtend(decodeSource, probe);
        if (!buf) return null;
        return writeCandidateFromBuffer(
          ctx.outDir,
          "conceal_extend",
          buf,
          "interpolated",
          1 - probe.fillRatio,
          "Conceal extend missing rows",
        );
      });
    }
    if (ctx.aiFillGreen && strategyEnabled(ctx, "ai_fill_green")) {
      await pushCandidate(candidates, errors, "ai_fill_green", async () => {
        const maskPath = path.join(ctx.outDir, "ai_fill_mask.png");
        const sourcePath = path.join(ctx.outDir, "ai_fill_source.jpg");
        const outPath = path.join(ctx.outDir, "ai_fill_green.jpg");
        const w = probe.width || 64;
        const h = probe.height || 64;
        const goodH = Math.max(1, Math.min(h, probe.goodHeight || 1));
        // Source: full decode attempt
        await sharp(decodeSource, { failOn: "none" }).jpeg({ quality: 90 }).toFile(sourcePath);
        // Mask: white = fill region
        const mask = Buffer.alloc(w * h, 0);
        for (let y = goodH; y < h; y++) {
          for (let x = 0; x < w; x++) mask[y * w + x] = 255;
        }
        await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).png().toFile(maskPath);

        if (ctx.aiFill) {
          const ok = await ctx.aiFill({ sourcePath, maskPath, outPath });
          if (ok && fs.existsSync(outPath)) {
            const buf = fs.readFileSync(outPath);
            return writeCandidateFromBuffer(
              ctx.outDir,
              "ai_fill_green",
              buf,
              "generative",
              1 - probe.fillRatio,
              "AI fill green / missing region",
            );
          }
        }
        // Fallback: blurred reconstruct labeled generative when AI unavailable
        const fallback = (await blockSmooth(decodeSource, probe)) ?? (await concealExtend(decodeSource, probe));
        if (!fallback) return null;
        fs.writeFileSync(outPath, fallback);
        return writeCandidateFromBuffer(
          ctx.outDir,
          "ai_fill_green",
          fallback,
          "generative",
          1 - probe.fillRatio,
          "AI fill (local fallback)",
        );
      });
    }
  }

  candidates.sort(compareCandidates);
  const capped = candidates.slice(0, MAX_CANDIDATES);
  // Remove files for dropped strategies
  const keep = new Set(capped.flatMap((c) => [c.fileName, c.previewFileName]));
  for (const name of fs.readdirSync(ctx.outDir)) {
    if (name.startsWith("ai_fill_")) continue;
    if (!keep.has(name) && (name.endsWith(".jpg") || name.endsWith(".png") || name.endsWith(".webp"))) {
      // keep only capped candidates
      if (!capped.some((c) => c.fileName === name || c.previewFileName === name)) {
        try {
          fs.rmSync(path.join(ctx.outDir, name), { force: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  return {
    fileId: ctx.fileId,
    status: capped.length ? "candidates" : errors.length ? "failed" : "failed",
    probe,
    candidates: capped,
    errors,
  };
}

/**
 * Apply a chosen candidate over the original path (.bak first).
 * Returns the absolute path written.
 */
export async function applyRepairCandidate(opts: {
  originalPath: string;
  candidatePath: string;
  copyMetadataFrom?: string;
}): Promise<void> {
  const bak = `${opts.originalPath}.bak`;
  if (fs.existsSync(opts.originalPath) && !fs.existsSync(bak)) {
    fs.copyFileSync(opts.originalPath, bak);
  }
  const ext = path.extname(opts.originalPath).toLowerCase();
  const tmp = `${opts.originalPath}.repair-apply-tmp${isPng(ext) ? ".png" : isWebp(ext) ? ".webp" : ".jpg"}`;
  let pipeline = sharp(opts.candidatePath, { failOn: "none" });
  if (opts.copyMetadataFrom && fs.existsSync(opts.copyMetadataFrom)) {
    try {
      pipeline = pipeline.withMetadata();
    } catch {
      /* ignore */
    }
  }
  if (isPng(ext)) await pipeline.png().toFile(tmp);
  else if (isWebp(ext)) await pipeline.webp({ quality: 92 }).toFile(tmp);
  else await pipeline.jpeg({ quality: 92 }).toFile(tmp);
  fs.renameSync(tmp, opts.originalPath);
}
