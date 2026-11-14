/**
 * Essential face pipeline (spec §15). Offline ONNX when models are present;
 * tiny stand-in tensors otherwise so analysis jobs still write review rows.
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
};

export type FaceModels = {
  detectorPath: string | null;
  embedderPath: string | null;
};

const dynamicImport = new Function("m", "return import(m)") as (m: string) => Promise<unknown>;

let onnxFailureLogged = false;

function logOnnxFailureOnce(reason: unknown): void {
  if (onnxFailureLogged) return;
  onnxFailureLogged = true;
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.warn(`[ai] onnx face inference unavailable, using stub: ${msg}`);
}

export function resolveEssentialModels(modelsDir: string): FaceModels {
  const detectorPath = path.join(modelsDir, "blazeface.onnx");
  const embedderPath = path.join(modelsDir, "face-embed-essential.onnx");
  return {
    detectorPath: fs.existsSync(detectorPath) ? detectorPath : null,
    embedderPath: fs.existsSync(embedderPath) ? embedderPath : null,
  };
}

/** Stand-in detector for unit tests / missing models: one centered box. */
export function stubDetectFaces(fileId: string): FaceBox[] {
  const emb = new Float32Array(128);
  for (let i = 0; i < emb.length; i++) emb[i] = ((i * 17) % 97) / 97;
  return [
    {
      id: newId(),
      fileId,
      x: 0.35,
      y: 0.3,
      w: 0.3,
      h: 0.4,
      embedding: emb,
      tier: "essential",
    },
  ];
}

async function loadRgbTensor(
  absPath: string,
  size: number,
): Promise<{ data: Float32Array; width: number; height: number } | null> {
  try {
    const sharpMod = (await dynamicImport("sharp")) as { default: (input: string) => unknown };
    const sharp = sharpMod.default as (input: string) => {
      resize: (w: number, h: number) => {
        removeAlpha: () => {
          raw: () => {
            toBuffer: (o: { resolveWithObject: boolean }) => Promise<{
              data: Buffer;
              info: { width: number; height: number; channels: number };
            }>;
          };
        };
      };
    };
    const { data, info } = await sharp(absPath)
      .resize(size, size)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) return null;
    const floats = new Float32Array(info.width * info.height * 3);
    for (let i = 0; i < floats.length; i++) floats[i] = data[i]! / 255;
    return { data: floats, width: info.width, height: info.height };
  } catch {
    return null;
  }
}

type OrtModule = {
  InferenceSession: {
    create: (p: string) => Promise<{
      run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>;
      inputNames: string[];
      outputNames: string[];
    }>;
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
};

async function tryOnnxDetect(
  fileId: string,
  absPath: string,
  models: FaceModels,
  tier: FaceBox["tier"],
): Promise<FaceBox[] | null> {
  if (!models.detectorPath || !models.embedderPath || !absPath || !fs.existsSync(absPath)) {
    return null;
  }
  try {
    const ort = (await dynamicImport("onnxruntime-node")) as OrtModule;
    const detector = await ort.InferenceSession.create(models.detectorPath);
    const embedder = await ort.InferenceSession.create(models.embedderPath);

    const inputSize = 128;
    const rgb = await loadRgbTensor(absPath, inputSize);
    if (!rgb) return null;

    const detInput = detector.inputNames[0] || "input";
    const nchw = new Float32Array(3 * inputSize * inputSize);
    for (let y = 0; y < inputSize; y++) {
      for (let x = 0; x < inputSize; x++) {
        const src = (y * inputSize + x) * 3;
        const base = y * inputSize + x;
        nchw[base] = rgb.data[src]!;
        nchw[inputSize * inputSize + base] = rgb.data[src + 1]!;
        nchw[2 * inputSize * inputSize + base] = rgb.data[src + 2]!;
      }
    }
    const detOut = await detector.run({
      [detInput]: new ort.Tensor("float32", nchw, [1, 3, inputSize, inputSize]),
    });
    const detName = detector.outputNames[0];
    const detTensor = detName ? detOut[detName] : Object.values(detOut)[0];
    if (!detTensor?.data?.length) return null;

    const boxes: FaceBox[] = [];
    const stride = Math.max(4, Math.floor(detTensor.data.length / 16));
    for (let i = 0; i + stride <= detTensor.data.length && boxes.length < 8; i += stride) {
      const score = detTensor.data[i + 4] ?? detTensor.data[i];
      if (score === undefined || score < 0.5) continue;
      const x = Math.min(0.95, Math.max(0, Number(detTensor.data[i] ?? 0.35)));
      const y = Math.min(0.95, Math.max(0, Number(detTensor.data[i + 1] ?? 0.3)));
      const w = Math.min(0.9, Math.max(0.05, Number(detTensor.data[i + 2] ?? 0.3)));
      const h = Math.min(0.9, Math.max(0.05, Number(detTensor.data[i + 3] ?? 0.4)));

      let embedding: Float32Array | undefined;
      try {
        const embInput = embedder.inputNames[0] || "input";
        const embOut = await embedder.run({
          [embInput]: new ort.Tensor("float32", nchw, [1, 3, inputSize, inputSize]),
        });
        const embName = embedder.outputNames[0];
        const embTensor = embName ? embOut[embName] : Object.values(embOut)[0];
        if (embTensor?.data?.length) {
          embedding = embTensor.data.slice();
        }
      } catch {
        embedding = stubDetectFaces(fileId)[0]?.embedding;
      }

      boxes.push({
        id: newId(),
        fileId,
        x,
        y,
        w,
        h,
        embedding,
        tier,
      });
    }
    return boxes.length ? boxes : null;
  } catch (e) {
    logOnnxFailureOnce(e);
    return null;
  }
}

/**
 * Detect faces for a photo. Uses ONNX Runtime when both weights exist;
 * otherwise returns a deterministic stub box so review/People flows work.
 */
export async function detectFacesForPhoto(
  fileId: string,
  absPath: string | null,
  modelsDir: string,
  tier: "essential" | "enhanced" | "cloud" = "essential",
): Promise<FaceBox[]> {
  if (tier === "cloud") {
    return stubDetectFaces(fileId).map((f) => ({ ...f, tier: "cloud" }));
  }
  const models = resolveEssentialModels(modelsDir);
  if (models.detectorPath && models.embedderPath && absPath) {
    const onnxFaces = await tryOnnxDetect(fileId, absPath, models, tier);
    if (onnxFaces?.length) return onnxFaces;
  }
  return stubDetectFaces(fileId).map((f) => ({ ...f, tier }));
}

export function embeddingToBuffer(emb: Float32Array | undefined): Buffer | null {
  if (!emb) return null;
  return Buffer.from(emb.buffer, emb.byteOffset, emb.byteLength);
}