/**
 * Offline NSFW classifier using the user-downloaded Vit ONNX model
 * (AdamCodd/vit-base-nsfw-detector). Returns null when the model or runtime
 * is missing — never invents a score.
 */
import fs from "node:fs";
import {
  isNsfwModelPresent,
  nsfwModelFilePath,
} from "./nsfwModelDownload.js";

/** AdamCodd/vit-base-nsfw-detector expects 384² with mean/std 0.5 (not ImageNet 224). */
const DEFAULT_INPUT_SIZE = 384;
const DEFAULT_MEAN = [0.5, 0.5, 0.5] as const;
const DEFAULT_STD = [0.5, 0.5, 0.5] as const;

const dynamicImport = new Function("m", "return import(m)") as (m: string) => Promise<unknown>;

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

type SharpLike = (input: string | Buffer, opts?: { failOn?: string }) => {
  resize: (w: number, h: number, o?: { fit?: string }) => SharpChain;
  removeAlpha: () => SharpChain;
  raw: () => SharpChain;
  toBuffer: (o: { resolveWithObject: boolean }) => Promise<{
    data: Buffer;
    info: { width: number; height: number; channels: number };
  }>;
};

type SharpChain = {
  resize: (w: number, h: number, o?: { fit?: string }) => SharpChain;
  removeAlpha: () => SharpChain;
  raw: () => SharpChain;
  toBuffer: (o: { resolveWithObject: boolean }) => Promise<{
    data: Buffer;
    info: { width: number; height: number; channels: number };
  }>;
};

type NsfwPreprocess = {
  inputSize: number;
  mean: readonly [number, number, number];
  std: readonly [number, number, number];
};

type NsfwSession = {
  ort: OrtModule;
  session: OrtSession;
  nsfwIndex: number;
  preprocess: NsfwPreprocess;
};

let cached: NsfwSession | null = null;
let loadFailed = false;
let failureLogged = false;

function logOnce(reason: unknown): void {
  if (failureLogged) return;
  failureLogged = true;
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.warn(`[ai] NSFW ONNX unavailable: ${msg}`);
}

function resolveId2Label(modelsDir: string): Record<string, string> {
  const configPath = nsfwModelFilePath(modelsDir, "config.json");
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
      id2label?: Record<string, string>;
    };
    return raw.id2label ?? { "0": "normal", "1": "nsfw" };
  } catch {
    return { "0": "normal", "1": "nsfw" };
  }
}

function resolvePreprocess(modelsDir: string): NsfwPreprocess {
  const configPath = nsfwModelFilePath(modelsDir, "preprocessor_config.json");
  const modelConfigPath = nsfwModelFilePath(modelsDir, "config.json");
  let inputSize = DEFAULT_INPUT_SIZE;
  let mean: readonly [number, number, number] = DEFAULT_MEAN;
  let std: readonly [number, number, number] = DEFAULT_STD;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
      image_mean?: number[];
      image_std?: number[];
      size?: { height?: number; width?: number };
    };
    const h = Number(raw.size?.height);
    const w = Number(raw.size?.width);
    if (Number.isFinite(h) && h > 0) inputSize = h;
    else if (Number.isFinite(w) && w > 0) inputSize = w;
    if (Array.isArray(raw.image_mean) && raw.image_mean.length >= 3) {
      mean = [Number(raw.image_mean[0]), Number(raw.image_mean[1]), Number(raw.image_mean[2])];
    }
    if (Array.isArray(raw.image_std) && raw.image_std.length >= 3) {
      std = [Number(raw.image_std[0]), Number(raw.image_std[1]), Number(raw.image_std[2])];
    }
  } catch {
    /* use defaults */
  }
  try {
    const cfg = JSON.parse(fs.readFileSync(modelConfigPath, "utf8")) as { image_size?: number };
    const sz = Number(cfg.image_size);
    if (Number.isFinite(sz) && sz > 0) inputSize = sz;
  } catch {
    /* keep preprocessor size / default */
  }
  return { inputSize, mean, std };
}

function nsfwClassIndex(id2label: Record<string, string>): number {
  for (const [k, v] of Object.entries(id2label)) {
    if (String(v).toLowerCase().includes("nsfw")) {
      const n = Number(k);
      if (Number.isFinite(n)) return n;
    }
  }
  return 1;
}

function hwcToNchwNormalized(
  rgb: Uint8Array,
  size: number,
  mean: readonly [number, number, number],
  std: readonly [number, number, number],
): Float32Array {
  const nchw = new Float32Array(3 * size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 3;
      const base = y * size + x;
      nchw[base] = (rgb[src]! / 255 - mean[0]) / std[0];
      nchw[size * size + base] = (rgb[src + 1]! / 255 - mean[1]) / std[1];
      nchw[2 * size * size + base] = (rgb[src + 2]! / 255 - mean[2]) / std[2];
    }
  }
  return nchw;
}

function softmax(logits: Float32Array): Float32Array {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) max = Math.max(max, logits[i]!);
  const exps = new Float32Array(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const v = Math.exp(logits[i]! - max);
    exps[i] = v;
    sum += v;
  }
  if (sum <= 0) return exps;
  for (let i = 0; i < exps.length; i++) exps[i] = exps[i]! / sum;
  return exps;
}

async function loadSharp(): Promise<SharpLike | null> {
  try {
    const sharpMod = (await dynamicImport("sharp")) as { default: SharpLike };
    return sharpMod.default;
  } catch {
    return null;
  }
}

export async function openNsfwSession(modelsDir: string): Promise<NsfwSession | null> {
  if (cached) return cached;
  if (loadFailed) return null;
  if (!isNsfwModelPresent(modelsDir)) return null;
  const modelPath = nsfwModelFilePath(modelsDir, "onnx/model.onnx");
  try {
    const ort = (await dynamicImport("onnxruntime-node")) as OrtModule;
    const session = await ort.InferenceSession.create(modelPath);
    const nsfwIndex = nsfwClassIndex(resolveId2Label(modelsDir));
    const preprocess = resolvePreprocess(modelsDir);
    cached = { ort, session, nsfwIndex, preprocess };
    return cached;
  } catch (e) {
    loadFailed = true;
    logOnce(e);
    return null;
  }
}

/** Reset cached session (tests). */
export function resetNsfwSessionForTests(): void {
  cached = null;
  loadFailed = false;
  failureLogged = false;
}

/**
 * Score one image. Returns 0–1 NSFW probability, or null when the model/runtime
 * is unavailable or the file cannot be decoded.
 */
export async function scoreNsfwImage(
  absPath: string,
  modelsDir: string,
): Promise<number | null> {
  if (!absPath || !fs.existsSync(absPath)) return null;
  const sess = await openNsfwSession(modelsDir);
  if (!sess) return null;
  const sharp = await loadSharp();
  if (!sharp) {
    logOnce(new Error("sharp unavailable"));
    return null;
  }
  const { inputSize, mean, std } = sess.preprocess;
  try {
    const { data, info } = await sharp(absPath, { failOn: "none" })
      .resize(inputSize, inputSize, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3 || info.width !== inputSize || info.height !== inputSize) return null;
    const nchw = hwcToNchwNormalized(data, inputSize, mean, std);
    const inputName = sess.session.inputNames[0] ?? "pixel_values";
    const tensor = new sess.ort.Tensor("float32", nchw, [1, 3, inputSize, inputSize]);
    const out = await sess.session.run({ [inputName]: tensor });
    const firstKey = sess.session.outputNames[0] ?? Object.keys(out)[0];
    if (!firstKey) return null;
    const logits = out[firstKey]!.data;
    const probs = softmax(logits);
    const idx = Math.min(Math.max(0, sess.nsfwIndex), probs.length - 1);
    const score = probs[idx] ?? 0;
    return Math.min(1, Math.max(0, score));
  } catch (e) {
    logOnce(e);
    return null;
  }
}

/** Pure helper for tests — pick nsfw class index from id2label. */
export function pickNsfwIndex(id2label: Record<string, string>): number {
  return nsfwClassIndex(id2label);
}

/** Softmax exported for unit tests. */
export function softmaxForTests(logits: Float32Array): Float32Array {
  return softmax(logits);
}
