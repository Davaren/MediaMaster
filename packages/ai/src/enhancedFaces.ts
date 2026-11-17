/**
 * Enhanced face pipeline: SCRFD-10G detect + glintr100 ArcFace embed (AuraFace).
 * Weights under models/auraface/ from auraFaceDownload.ts.
 */
import fs from "node:fs";
import { newId } from "@mediamaster/shared";
import { resolveEnhancedModels, modelsPresent, type FaceBox } from "./faces.js";

const SCRFD_INPUT = 640;
const SCRFD_STRIDES = [8, 16, 32] as const;
const SCRFD_FMC = 3;
const SCRFD_NUM_ANCHORS = 2;
const SCRFD_DET_THRESH = 0.5;
const SCRFD_NMS_THRESH = 0.4;
const ARC_SIZE = 112;

const dynamicImport = new Function("m", "return import(m)") as (m: string) => Promise<unknown>;

type OrtSession = {
  run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>;
  inputNames: string[];
  outputNames: string[];
};

type OrtModule = {
  InferenceSession: { create: (p: string) => Promise<OrtSession> };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
};

/** Tolerate truncated / phone-backup JPEGs (same as catalogue edit path). */
const SHARP_OPEN = { failOn: "none" as const };

type SharpLike = (input: string | Buffer, opts?: { failOn?: string }) => {
  resize: (w: number, h: number, o?: { fit?: string }) => SharpChain;
  removeAlpha: () => SharpChain;
  ensureAlpha: () => SharpChain;
  raw: () => SharpChain;
  extract: (region: { left: number; top: number; width: number; height: number }) => SharpChain;
  toBuffer: (o: { resolveWithObject: boolean }) => Promise<{
    data: Buffer;
    info: { width: number; height: number; channels: number };
  }>;
  metadata: () => Promise<{ width?: number; height?: number }>;
};

type SharpChain = {
  resize: (w: number, h: number, o?: { fit?: string }) => SharpChain;
  removeAlpha: () => SharpChain;
  ensureAlpha: () => SharpChain;
  raw: () => SharpChain;
  extract: (region: { left: number; top: number; width: number; height: number }) => SharpChain;
  toBuffer: (o: { resolveWithObject: boolean }) => Promise<{
    data: Buffer;
    info: { width: number; height: number; channels: number };
  }>;
};

type ScrfdDet = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
  kps: number[];
};

const anchorCache = new Map<string, Array<[number, number]>>();

function l2Normalize(vec: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i]! * vec[i]!;
  const norm = Math.sqrt(sum);
  if (norm < 1e-12) return vec.slice();
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i]! / norm;
  return out;
}

function getAnchorCenters(height: number, width: number, stride: number): Array<[number, number]> {
  const key = `${height}x${width}x${stride}`;
  const cached = anchorCache.get(key);
  if (cached) return cached;
  const centers: Array<[number, number]> = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let a = 0; a < SCRFD_NUM_ANCHORS; a++) {
        centers.push([x * stride, y * stride]);
      }
    }
  }
  anchorCache.set(key, centers);
  return centers;
}

function nms(dets: ScrfdDet[], thresh: number): ScrfdDet[] {
  const sorted = [...dets].sort((a, b) => b.score - a.score);
  const kept: ScrfdDet[] = [];
  const suppressed = new Set<number>();
  const area = (d: ScrfdDet) => Math.max(0, d.x2 - d.x1) * Math.max(0, d.y2 - d.y1);
  const iou = (a: ScrfdDet, b: ScrfdDet) => {
    const xx1 = Math.max(a.x1, b.x1);
    const yy1 = Math.max(a.y1, b.y1);
    const xx2 = Math.min(a.x2, b.x2);
    const yy2 = Math.min(a.y2, b.y2);
    const inter = Math.max(0, xx2 - xx1) * Math.max(0, yy2 - yy1);
    const union = area(a) + area(b) - inter;
    return union <= 0 ? 1 : inter / union;
  };
  for (let i = 0; i < sorted.length; i++) {
    if (suppressed.has(i)) continue;
    kept.push(sorted[i]!);
    for (let j = i + 1; j < sorted.length; j++) {
      if (suppressed.has(j)) continue;
      if (iou(sorted[i]!, sorted[j]!) >= thresh) suppressed.add(j);
    }
  }
  return kept;
}

async function loadSharp(): Promise<SharpLike | null> {
  try {
    const sharpMod = (await dynamicImport("sharp")) as { default: SharpLike };
    return sharpMod.default;
  } catch {
    return null;
  }
}

function isImageDecodeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /VipsJpeg|VipsPng|VipsWebP|VipsTiff|corrupt|Input file|Premature end|datastream contains no image|unsupported image|bad seek/i.test(
    msg,
  );
}

let decodeSkipLogged = 0;

function logEnhancedDecodeSkip(err: unknown): void {
  decodeSkipLogged += 1;
  if (decodeSkipLogged > 3 && decodeSkipLogged % 50 !== 0) return;
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(
    `[ai] Skipping unreadable image for Enhanced faces (${decodeSkipLogged}): ${msg}`,
  );
}

/**
 * InsightFace SCRFD preprocess (same as MediaManager): letterbox to 640,
 * BGR channels, (pixel - 127.5) / 128.
 */
async function loadLetterbox(
  sharp: SharpLike,
  absPath: string,
): Promise<{ tensor: Float32Array; scale: number; width: number; height: number } | null> {
  try {
    const meta = await sharp(absPath, SHARP_OPEN).metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (width < 8 || height < 8) return null;
    const imRatio = height / width;
    let newWidth: number;
    let newHeight: number;
    if (imRatio > 1) {
      newHeight = SCRFD_INPUT;
      newWidth = Math.max(1, Math.round(newHeight / imRatio));
    } else {
      newWidth = SCRFD_INPUT;
      newHeight = Math.max(1, Math.round(newWidth * imRatio));
    }
    const scale = newHeight / height;
    const { data, info } = await sharp(absPath, SHARP_OPEN)
      .resize(newWidth, newHeight, { fit: "fill" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const tensor = new Float32Array(1 * 3 * SCRFD_INPUT * SCRFD_INPUT);
    // Zero-pad (letterbox); write BGR into NCHW
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const si = (y * info.width + x) * info.channels;
        const r = data[si] ?? 0;
        const g = data[si + 1] ?? 0;
        const b = data[si + 2] ?? 0;
        const di = y * SCRFD_INPUT + x;
        tensor[di] = (b - 127.5) / 128;
        tensor[SCRFD_INPUT * SCRFD_INPUT + di] = (g - 127.5) / 128;
        tensor[2 * SCRFD_INPUT * SCRFD_INPUT + di] = (r - 127.5) / 128;
      }
    }
    return { tensor, scale, width, height };
  } catch (e) {
    if (isImageDecodeError(e)) {
      logEnhancedDecodeSkip(e);
      return null;
    }
    throw e;
  }
}

function decodeScrfd(
  outputs: Record<string, { data: Float32Array; dims: number[] }>,
  outputNames: string[],
  scale: number,
): ScrfdDet[] {
  // AuraFace exports numeric output names; order is scores[8,16,32], bbox[8,16,32], kps[8,16,32].
  const dets: ScrfdDet[] = [];
  for (let idx = 0; idx < SCRFD_STRIDES.length; idx++) {
    const stride = SCRFD_STRIDES[idx]!;
    const scores = outputs[outputNames[idx]!]?.data;
    const bboxPreds = outputs[outputNames[idx + SCRFD_FMC]!]?.data;
    const kpsPreds = outputs[outputNames[idx + SCRFD_FMC * 2]!]?.data;
    if (!scores || !bboxPreds || !kpsPreds) continue;

    const gridH = SCRFD_INPUT / stride;
    const gridW = SCRFD_INPUT / stride;
    const centers = getAnchorCenters(gridH, gridW, stride);
    for (let i = 0; i < centers.length; i++) {
      const score = scores[i] ?? 0;
      if (score < SCRFD_DET_THRESH) continue;
      const [cx, cy] = centers[i]!;
      const o = i * 4;
      const x1 = (cx - (bboxPreds[o] ?? 0) * stride) / scale;
      const y1 = (cy - (bboxPreds[o + 1] ?? 0) * stride) / scale;
      const x2 = (cx + (bboxPreds[o + 2] ?? 0) * stride) / scale;
      const y2 = (cy + (bboxPreds[o + 3] ?? 0) * stride) / scale;
      const kps: number[] = [];
      const ko = i * 10;
      for (let k = 0; k < 5; k++) {
        kps.push((cx + (kpsPreds[ko + k * 2] ?? 0) * stride) / scale);
        kps.push((cy + (kpsPreds[ko + k * 2 + 1] ?? 0) * stride) / scale);
      }
      dets.push({ x1, y1, x2, y2, score, kps });
    }
  }
  return nms(dets, SCRFD_NMS_THRESH).filter((d) => d.x2 > d.x1 && d.y2 > d.y1);
}

async function embedCrop(
  sharp: SharpLike,
  absPath: string,
  imgW: number,
  imgH: number,
  det: ScrfdDet,
  ort: OrtModule,
  embedder: OrtSession,
): Promise<Float32Array | null> {
  const pad = 0.15;
  const bw = det.x2 - det.x1;
  const bh = det.y2 - det.y1;
  let left = Math.floor(det.x1 - bw * pad);
  let top = Math.floor(det.y1 - bh * pad);
  let width = Math.ceil(bw * (1 + 2 * pad));
  let height = Math.ceil(bh * (1 + 2 * pad));
  left = Math.max(0, left);
  top = Math.max(0, top);
  width = Math.min(imgW - left, Math.max(8, width));
  height = Math.min(imgH - top, Math.max(8, height));
  const { data, info } = await sharp(absPath, SHARP_OPEN)
    .extract({ left, top, width, height })
    .resize(ARC_SIZE, ARC_SIZE, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const nchw = new Float32Array(1 * 3 * ARC_SIZE * ARC_SIZE);
  for (let i = 0; i < ARC_SIZE * ARC_SIZE; i++) {
    const si = i * info.channels;
    const r = data[si] ?? 0;
    const g = data[si + 1] ?? 0;
    const b = data[si + 2] ?? 0;
    // InsightFace ArcFace: BGR + (pixel - 127.5) / 127.5
    nchw[i] = (b - 127.5) / 127.5;
    nchw[ARC_SIZE * ARC_SIZE + i] = (g - 127.5) / 127.5;
    nchw[2 * ARC_SIZE * ARC_SIZE + i] = (r - 127.5) / 127.5;
  }
  const inputName = embedder.inputNames[0] || "data";
  const out = await embedder.run({
    [inputName]: new ort.Tensor("float32", nchw, [1, 3, ARC_SIZE, ARC_SIZE]),
  });
  const name = embedder.outputNames[0];
  const tensor = name ? out[name] : Object.values(out)[0];
  if (!tensor?.data?.length) return null;
  return l2Normalize(tensor.data.slice());
}

export type EnhancedSession = {
  ort: OrtModule;
  detector: OrtSession;
  embedder: OrtSession;
};

export async function openEnhancedSession(modelsDir: string): Promise<EnhancedSession | null> {
  const models = resolveEnhancedModels(modelsDir);
  if (!modelsPresent(models) || !models.detectorPath || !models.embedderPath) return null;
  try {
    const ort = (await dynamicImport("onnxruntime-node")) as OrtModule;
    const detector = await ort.InferenceSession.create(models.detectorPath);
    const embedder = await ort.InferenceSession.create(models.embedderPath);
    return { ort, detector, embedder };
  } catch {
    return null;
  }
}

/**
 * Run Enhanced SCRFD+ArcFace.
 * Returns [] when inference succeeds with no faces (do not invent stubs).
 * Returns null when models/runtime are unavailable (caller may fall back).
 */
export async function detectEnhancedFaces(
  fileId: string,
  absPath: string | null,
  modelsDir: string,
  session?: EnhancedSession | null,
): Promise<FaceBox[] | null> {
  if (!absPath || !fs.existsSync(absPath)) return null;
  if (!modelsPresent(resolveEnhancedModels(modelsDir))) return null;
  const sharp = await loadSharp();
  if (!sharp) return null;
  let sess = session ?? null;
  if (!sess) sess = await openEnhancedSession(modelsDir);
  if (!sess) return null;

  try {
    const letter = await loadLetterbox(sharp, absPath);
    // null = unreadable / too small — skip file (do not fall back to Essential on same bad bytes)
    if (!letter) return [];
    const inputName = sess.detector.inputNames[0] || "input.1";
    const detOut = await sess.detector.run({
      [inputName]: new sess.ort.Tensor("float32", letter.tensor, [1, 3, SCRFD_INPUT, SCRFD_INPUT]),
    });
    const dets = decodeScrfd(detOut, sess.detector.outputNames, letter.scale);
    const boxes: FaceBox[] = [];
    for (const det of dets.slice(0, 8)) {
      let embedding: Float32Array | null = null;
      try {
        embedding = await embedCrop(
          sharp,
          absPath,
          letter.width,
          letter.height,
          det,
          sess.ort,
          sess.embedder,
        );
      } catch (e) {
        if (!isImageDecodeError(e)) throw e;
        logEnhancedDecodeSkip(e);
      }
      boxes.push({
        id: newId(),
        fileId,
        x: Math.min(0.95, Math.max(0, det.x1 / letter.width)),
        y: Math.min(0.95, Math.max(0, det.y1 / letter.height)),
        w: Math.min(0.9, Math.max(0.05, (det.x2 - det.x1) / letter.width)),
        h: Math.min(0.9, Math.max(0.05, (det.y2 - det.y1) / letter.height)),
        embedding: embedding ?? undefined,
        tier: "enhanced",
        source: embedding ? "onnx" : "stub",
      });
    }
    return boxes;
  } catch (e) {
    if (isImageDecodeError(e)) {
      logEnhancedDecodeSkip(e);
      return [];
    }
    console.warn(
      `[ai] Enhanced face inference failed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
}
