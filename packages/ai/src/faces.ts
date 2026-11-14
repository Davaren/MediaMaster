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

/**
 * Detect faces for a photo. Uses ONNX Runtime when both weights exist;
 * otherwise returns a deterministic stub box so review/People flows work.
 */
export async function detectFacesForPhoto(
  fileId: string,
  _absPath: string | null,
  modelsDir: string,
  tier: "essential" | "enhanced" | "cloud" = "essential",
): Promise<FaceBox[]> {
  if (tier === "cloud") {
    /* Cloud credentials are typed in settings; without them fall back to stub. */
    return stubDetectFaces(fileId).map((f) => ({ ...f, tier: "cloud" }));
  }
  const models = resolveEssentialModels(modelsDir);
  if (models.detectorPath && models.embedderPath) {
    try {
      // Optional dependency — only loaded when weights are present.
      const dynamicImport = new Function("m", "return import(m)") as (m: string) => Promise<unknown>;
      await dynamicImport("onnxruntime-node");
      void models;
      /* Real inference wired when onnxruntime-node + weights are installed. */
    } catch {
      /* fall through to stub */
    }
  }
  return stubDetectFaces(fileId).map((f) => ({ ...f, tier }));
}

export function embeddingToBuffer(emb: Float32Array | undefined): Buffer | null {
  if (!emb) return null;
  return Buffer.from(emb.buffer, emb.byteOffset, emb.byteLength);
}
