/**
 * Essential face pipeline (spec §15). Offline ONNX when models are present;
 * stub boxes (no embedding) otherwise so analysis jobs still write review rows.
 *
 * Expected ONNX contract (Essential):
 * - Input: NCHW float32 `1x3x128x128`, RGB in [0,1]
 * - Detector output: flat scores/boxes; each candidate uses stride ≈ length/16,
 *   with x,y,w,h at indices 0..3 and score at +4 (normalized boxes)
 * - Score gate 0.5, max 8 faces
 * - Embedder input: same NCHW crop of the face (padded), L2-normalized output
 */
import fs from "node:fs";
import path from "node:path";
import { newId } from "@mediamaster/shared";

export type FaceBox = {
  id: string;
  fileId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  embedding?: Float32Array;
  tier: "essential" | "enhanced" | "cloud";
  source: "onnx" | "stub";
};

export type FaceModels = {
  detectorPath: string | null;
  embedderPath: string | null;
};

const INPUT_SIZE = 128;
const SCORE_GATE = 0.5;
const MAX_FACES = 8;
const CROP_PAD = 0.15;
/** IoU above this collapses overlapping detections into one box. */
export const FACE_NMS_IOU = 0.45;

type BoxLike = { x: number; y: number; w: number; h: number };

export function faceBoxIou(a: BoxLike, b: BoxLike): number {
  const ax2 = a.x + a.w;
  const ay2 = a.y + a.h;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;
  const xx1 = Math.max(a.x, b.x);
  const yy1 = Math.max(a.y, b.y);
  const xx2 = Math.min(ax2, bx2);
  const yy2 = Math.min(ay2, by2);
  const inter = Math.max(0, xx2 - xx1) * Math.max(0, yy2 - yy1);
  const union = Math.max(0, a.w) * Math.max(0, a.h) + Math.max(0, b.w) * Math.max(0, b.h) - inter;
  return union <= 0 ? 1 : inter / union;
}

/**
 * Drop redundant overlapping face boxes (NMS).
 * Prefer higher `scores` when provided; otherwise keep the larger box.
 */
export function suppressOverlappingFaceBoxes<T extends BoxLike>(
  boxes: T[],
  opts: { iouThreshold?: number; scores?: number[]; maxFaces?: number } = {},
): T[] {
  if (boxes.length <= 1) return boxes.slice(0, opts.maxFaces ?? boxes.length);
  const iouThreshold = opts.iouThreshold ?? FACE_NMS_IOU;
  const maxFaces = opts.maxFaces ?? boxes.length;
  const scores = opts.scores;
  const order = boxes
    .map((_, i) => i)
    .sort((ia, ib) => {
      const sa = scores?.[ia];
      const sb = scores?.[ib];
      if (sa != null && sb != null && sa !== sb) return sb - sa;
      const aa = boxes[ia]!.w * boxes[ia]!.h;
      const ab = boxes[ib]!.w * boxes[ib]!.h;
      return ab - aa;
    });
  const kept: T[] = [];
  const suppressed = new Set<number>();
  for (const i of order) {
    if (suppressed.has(i)) continue;
    kept.push(boxes[i]!);
    if (kept.length >= maxFaces) break;
    for (const j of order) {
      if (j === i || suppressed.has(j)) continue;
      if (faceBoxIou(boxes[i]!, boxes[j]!) >= iouThreshold) suppressed.add(j);
    }
  }
  return kept;
}

const dynamicImport = new Function("m", "return import(m)") as (m: string) => Promise<unknown>;

let onnxFailureLogged = false;
let layoutMismatchLogged = false;

type OrtSession = {
  run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>;
  inputNames: string[];
  outputNames: string[];
};

type OrtModule = {
  InferenceSession: {
    create: (p: string) => Promise<OrtSession>;
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
};

export type FaceSession = {
  ort: OrtModule;
  detector: OrtSession;
  embedder: OrtSession;
  models: FaceModels;
};

/** Tolerate truncated / phone-backup JPEGs (same as catalogue edit path). */
const SHARP_OPEN = { failOn: "none" as const };

type SharpLike = (input: string, opts?: { failOn?: string }) => {
  resize: (w: number, h: number, o?: { fit?: string }) => SharpChain;
  removeAlpha: () => SharpChain;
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
  raw: () => SharpChain;
  extract: (region: { left: number; top: number; width: number; height: number }) => SharpChain;
  toBuffer: (o: { resolveWithObject: boolean }) => Promise<{
    data: Buffer;
    info: { width: number; height: number; channels: number };
  }>;
};

function logOnnxFailureOnce(reason: unknown): void {
  if (onnxFailureLogged) return;
  onnxFailureLogged = true;
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.warn(`[ai] onnx face inference unavailable, using stub: ${msg}`);
}

function logLayoutMismatchOnce(): void {
  if (layoutMismatchLogged) return;
  layoutMismatchLogged = true;
  console.warn(
    "[ai] face ONNX output layout did not match Essential contract; skipping file (no invented boxes)",
  );
}

export function resolveEssentialModels(modelsDir: string): FaceModels {
  const detectorPath = path.join(modelsDir, "blazeface.onnx");
  const embedderPath = path.join(modelsDir, "face-embed-essential.onnx");
  return {
    detectorPath: fs.existsSync(detectorPath) ? detectorPath : null,
    embedderPath: fs.existsSync(embedderPath) ? embedderPath : null,
  };
}

export function resolveEnhancedModels(modelsDir: string): FaceModels {
  const detectorPath = path.join(modelsDir, "auraface", "scrfd_10g_bnkps.onnx");
  const embedderPath = path.join(modelsDir, "auraface", "glintr100.onnx");
  return {
    detectorPath: fs.existsSync(detectorPath) ? detectorPath : null,
    embedderPath: fs.existsSync(embedderPath) ? embedderPath : null,
  };
}

export function modelsPresent(models: FaceModels): boolean {
  return !!(models.detectorPath && models.embedderPath);
}

let enhancedMissingLogged = false;
function logEnhancedMissingOnce(): void {
  if (enhancedMissingLogged) return;
  enhancedMissingLogged = true;
  console.warn(
    "[ai] Enhanced face models missing; falling back to Essential or stub. Download them in Settings.",
  );
}

/** Stand-in detector for unit tests / missing models: one centered box, no embedding. */
export function stubDetectFaces(fileId: string, tier: FaceBox["tier"] = "essential"): FaceBox[] {
  return [
    {
      id: newId(),
      fileId,
      x: 0.35,
      y: 0.3,
      w: 0.3,
      h: 0.4,
      embedding: undefined,
      tier,
      source: "stub",
    },
  ];
}

export function l2Normalize(vec: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i]! * vec[i]!;
  const norm = Math.sqrt(sum);
  if (norm < 1e-12) return vec.slice();
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i]! / norm;
  return out;
}

export function embeddingToBuffer(emb: Float32Array | undefined): Buffer | null {
  if (!emb) return null;
  return Buffer.from(emb.buffer, emb.byteOffset, emb.byteLength);
}

export function embeddingToBase64(emb: Float32Array | undefined): string | null {
  const buf = embeddingToBuffer(emb);
  return buf ? buf.toString("base64") : null;
}

async function loadSharp(): Promise<SharpLike | null> {
  try {
    const sharpMod = (await dynamicImport("sharp")) as { default: SharpLike };
    return sharpMod.default;
  } catch {
    return null;
  }
}

function hwcToNchw(rgb: Float32Array, size: number): Float32Array {
  const nchw = new Float32Array(3 * size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 3;
      const base = y * size + x;
      nchw[base] = rgb[src]!;
      nchw[size * size + base] = rgb[src + 1]!;
      nchw[2 * size * size + base] = rgb[src + 2]!;
    }
  }
  return nchw;
}

async function loadDetectorTensor(sharp: SharpLike, absPath: string): Promise<Float32Array | null> {
  try {
    const { data, info } = await sharp(absPath, SHARP_OPEN)
      .resize(INPUT_SIZE, INPUT_SIZE, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) return null;
    const floats = new Float32Array(info.width * info.height * 3);
    for (let i = 0; i < floats.length; i++) floats[i] = data[i]! / 255;
    return hwcToNchw(floats, INPUT_SIZE);
  } catch {
    return null;
  }
}

async function cropFaceTensorFromPath(
  sharp: SharpLike,
  absPath: string,
  full: { width: number; height: number },
  box: { x: number; y: number; w: number; h: number },
): Promise<Float32Array | null> {
  try {
    const padX = box.w * CROP_PAD;
    const padY = box.h * CROP_PAD;
    const left = Math.max(0, Math.floor((box.x - padX) * full.width));
    const top = Math.max(0, Math.floor((box.y - padY) * full.height));
    const right = Math.min(full.width, Math.ceil((box.x + box.w + padX) * full.width));
    const bottom = Math.min(full.height, Math.ceil((box.y + box.h + padY) * full.height));
    const width = Math.max(1, right - left);
    const height = Math.max(1, bottom - top);
    const { data, info } = await sharp(absPath, SHARP_OPEN)
      .extract({ left, top, width, height })
      .resize(INPUT_SIZE, INPUT_SIZE, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) return null;
    const floats = new Float32Array(info.width * info.height * 3);
    for (let i = 0; i < floats.length; i++) floats[i] = data[i]! / 255;
    return hwcToNchw(floats, INPUT_SIZE);
  } catch {
    return null;
  }
}

export async function openFaceSession(modelsDir: string): Promise<FaceSession | null> {
  const models = resolveEssentialModels(modelsDir);
  if (!modelsPresent(models) || !models.detectorPath || !models.embedderPath) return null;
  try {
    const ort = (await dynamicImport("onnxruntime-node")) as OrtModule;
    const detector = await ort.InferenceSession.create(models.detectorPath);
    const embedder = await ort.InferenceSession.create(models.embedderPath);
    return { ort, detector, embedder, models };
  } catch (e) {
    logOnnxFailureOnce(e);
    return null;
  }
}

async function tryOnnxDetectWithSession(
  fileId: string,
  absPath: string,
  session: FaceSession,
  tier: FaceBox["tier"],
): Promise<FaceBox[] | null> {
  if (!absPath || !fs.existsSync(absPath)) return null;
  const sharp = await loadSharp();
  if (!sharp) return null;

  try {
    const meta = await sharp(absPath, SHARP_OPEN).metadata();
    const fullW = meta.width ?? 0;
    const fullH = meta.height ?? 0;
    if (fullW < 8 || fullH < 8) return null;

    const nchw = await loadDetectorTensor(sharp, absPath);
    if (!nchw) return null;

    const detInput = session.detector.inputNames[0] || "input";
    const detOut = await session.detector.run({
      [detInput]: new session.ort.Tensor("float32", nchw, [1, 3, INPUT_SIZE, INPUT_SIZE]),
    });
    const detName = session.detector.outputNames[0];
    const detTensor = detName ? detOut[detName] : Object.values(detOut)[0];
    if (!detTensor?.data?.length) {
      logLayoutMismatchOnce();
      return null;
    }

    type Candidate = { x: number; y: number; w: number; h: number; score: number };
    const candidates: Candidate[] = [];
    const stride = Math.max(4, Math.floor(detTensor.data.length / 16));
    if (stride < 4 || detTensor.data.length < stride) {
      logLayoutMismatchOnce();
      return null;
    }

    for (let i = 0; i + stride <= detTensor.data.length; i += stride) {
      const score = detTensor.data[i + 4] ?? detTensor.data[i];
      if (score === undefined || Number.isNaN(score) || score < SCORE_GATE) continue;
      const x = Math.min(0.95, Math.max(0, Number(detTensor.data[i] ?? 0)));
      const y = Math.min(0.95, Math.max(0, Number(detTensor.data[i + 1] ?? 0)));
      const w = Math.min(0.9, Math.max(0.05, Number(detTensor.data[i + 2] ?? 0.1)));
      const h = Math.min(0.9, Math.max(0.05, Number(detTensor.data[i + 3] ?? 0.1)));
      candidates.push({ x, y, w, h, score: Number(score) });
    }

    const kept = suppressOverlappingFaceBoxes(candidates, {
      scores: candidates.map((c) => c.score),
      maxFaces: MAX_FACES,
    });

    const boxes: FaceBox[] = [];
    for (const cand of kept) {
      let embedding: Float32Array | undefined;
      try {
        const crop = await cropFaceTensorFromPath(
          sharp,
          absPath,
          { width: fullW, height: fullH },
          cand,
        );
        if (crop) {
          const embInput = session.embedder.inputNames[0] || "input";
          const embOut = await session.embedder.run({
            [embInput]: new session.ort.Tensor("float32", crop, [1, 3, INPUT_SIZE, INPUT_SIZE]),
          });
          const embName = session.embedder.outputNames[0];
          const embTensor = embName ? embOut[embName] : Object.values(embOut)[0];
          if (embTensor?.data?.length) {
            embedding = l2Normalize(embTensor.data.slice());
          }
        }
      } catch {
        embedding = undefined;
      }

      if (!embedding) continue;

      boxes.push({
        id: newId(),
        fileId,
        x: cand.x,
        y: cand.y,
        w: cand.w,
        h: cand.h,
        embedding,
        tier,
        source: "onnx",
      });
    }
    return boxes.length ? boxes : null;
  } catch (e) {
    logOnnxFailureOnce(e);
    return null;
  }
}

export type CloudFaceOpts = {
  provider?: "ollama" | "aws-rekognition" | "azure-face";
  endpoint?: { url: string; apiKey?: string; model?: string };
  aws?: { region: string; accessKeyId: string; secretAccessKey: string };
  azure?: { endpoint: string; key: string };
};

export type DetectFacesOpts = {
  cloud?: CloudFaceOpts;
  /** Reused Enhanced SCRFD session across a batch. */
  enhancedSession?: import("./enhancedFaces.js").EnhancedSession | null;
};

/** Attach Essential embeddings to boxes that already have coordinates (e.g. Ollama cloud). */
export async function embedBoxesWithEssential(
  absPath: string,
  modelsDir: string,
  boxes: FaceBox[],
  session?: FaceSession | null,
): Promise<FaceBox[]> {
  const models = resolveEssentialModels(modelsDir);
  if (!modelsPresent(models) || !boxes.length) return boxes;
  const sharp = await loadSharp();
  if (!sharp) return boxes;
  let sess = session ?? null;
  if (!sess) sess = await openFaceSession(modelsDir);
  if (!sess) return boxes;
  let meta: { width?: number; height?: number };
  try {
    meta = await sharp(absPath, SHARP_OPEN).metadata();
  } catch {
    return boxes;
  }
  const fullW = meta.width ?? 0;
  const fullH = meta.height ?? 0;
  if (fullW < 8 || fullH < 8) return boxes;
  const out: FaceBox[] = [];
  for (const box of boxes) {
    try {
      const crop = await cropFaceTensorFromPath(sharp, absPath, { width: fullW, height: fullH }, box);
      if (!crop) {
        out.push(box);
        continue;
      }
      const embInput = sess.embedder.inputNames[0] || "input";
      const embOut = await sess.embedder.run({
        [embInput]: new sess.ort.Tensor("float32", crop, [1, 3, INPUT_SIZE, INPUT_SIZE]),
      });
      const embName = sess.embedder.outputNames[0];
      const embTensor = embName ? embOut[embName] : Object.values(embOut)[0];
      if (embTensor?.data?.length) {
        out.push({ ...box, embedding: l2Normalize(embTensor.data.slice()), source: "onnx" });
      } else {
        out.push(box);
      }
    } catch {
      out.push(box);
    }
  }
  return out;
}

/**
 * Detect faces for a photo.
 * Essential: BlazeFace + EdgeFace ONNX when weights exist.
 * Enhanced: SCRFD + glintr100 when downloaded.
 * Cloud: local Ollama vision boxes (+ Essential embed when present); AWS/Azure unconfigured → stub.
 */
export async function detectFacesForPhoto(
  fileId: string,
  absPath: string | null,
  modelsDir: string,
  tier: "essential" | "enhanced" | "cloud" = "essential",
  session?: FaceSession | null,
  opts?: DetectFacesOpts | CloudFaceOpts,
): Promise<FaceBox[]> {
  const cloud: CloudFaceOpts | undefined =
    opts && "cloud" in opts ? opts.cloud : (opts as CloudFaceOpts | undefined);
  const enhancedSession =
    opts && "enhancedSession" in opts ? opts.enhancedSession : undefined;

  if (tier === "cloud") {
    const provider = cloud?.provider ?? "ollama";
    let boxes: FaceBox[] = [];
    if (provider === "ollama" && cloud?.endpoint?.url) {
      const { detectFacesWithOllama } = await import("./cloudOllamaFaces.js");
      boxes = await detectFacesWithOllama(fileId, absPath, cloud.endpoint);
    } else if (provider === "aws-rekognition" && cloud?.aws) {
      const { detectAwsFaces } = await import("./cloudAwsFaces.js");
      boxes = await detectAwsFaces(fileId, absPath, cloud.aws);
    } else if (provider === "azure-face" && cloud?.azure) {
      const { detectAzureFaces } = await import("./cloudAzureFaces.js");
      boxes = await detectAzureFaces(fileId, absPath, cloud.azure);
    }

    if (boxes.length) {
      boxes = suppressOverlappingFaceBoxes(boxes, { maxFaces: MAX_FACES });
      if (boxes.length && absPath) {
        return suppressOverlappingFaceBoxes(
          await embedBoxesWithEssential(absPath, modelsDir, boxes, session),
          { maxFaces: MAX_FACES },
        );
      }
      if (boxes.length) return boxes;
    }
    // No cloud provider configured (or all detections failed) → honest stub
    return stubDetectFaces(fileId, "cloud");
  }

  if (tier === "enhanced") {
    if (!modelsPresent(resolveEnhancedModels(modelsDir))) {
      logEnhancedMissingOnce();
    } else {
      const { detectEnhancedFaces } = await import("./enhancedFaces.js");
      const enhanced = await detectEnhancedFaces(fileId, absPath, modelsDir, enhancedSession);
      // null = runtime failure → fall through; [] = no faces (do not invent stubs)
      if (enhanced) {
        return suppressOverlappingFaceBoxes(enhanced, { maxFaces: MAX_FACES });
      }
    }
  }

  const models = resolveEssentialModels(modelsDir);
  if (modelsPresent(models) && absPath) {
    let sess = session ?? null;
    if (!sess) sess = await openFaceSession(modelsDir);
    if (sess) {
      const onnxFaces = await tryOnnxDetectWithSession(fileId, absPath, sess, tier);
      if (onnxFaces) {
        return suppressOverlappingFaceBoxes(onnxFaces, { maxFaces: MAX_FACES });
      }
      // Session open but layout/runtime failed for this file — skip stub when Enhanced was intended
      if (tier === "enhanced" && modelsPresent(resolveEnhancedModels(modelsDir))) return [];
    }
  }

  // Models for the selected tier are present: never invent placeholder boxes.
  if (tier === "enhanced" && modelsPresent(resolveEnhancedModels(modelsDir))) return [];
  if (tier === "essential" && modelsPresent(models)) return [];

  return stubDetectFaces(fileId, tier);
}

const VIDEO_FACE_DEDUP_COSINE = 0.85;

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Merge faces detected across video sample frames: drop near-duplicate embeddings.
 */
export function mergeFacesByEmbedding(
  faces: FaceBox[],
  opts: { cosineThreshold?: number; maxFaces?: number } = {},
): FaceBox[] {
  const threshold = opts.cosineThreshold ?? VIDEO_FACE_DEDUP_COSINE;
  const maxFaces = opts.maxFaces ?? MAX_FACES;
  const kept: FaceBox[] = [];
  for (const face of faces) {
    if (!face.embedding) {
      if (kept.length < maxFaces) kept.push(face);
      continue;
    }
    let duplicate = false;
    for (const existing of kept) {
      if (!existing.embedding) continue;
      if (cosineSimilarity(face.embedding, existing.embedding) >= threshold) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) kept.push(face);
    if (kept.length >= maxFaces) break;
  }
  return kept;
}
