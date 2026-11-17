/**
 * Enhanced face weights (AuraFace) — same sources and size checks as MediaManager.
 * Written under models/auraface/. Do not invent boxes when missing.
 */
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

const HF_BASE = "https://huggingface.co/fal/AuraFace-v1/resolve/main";

export type AuraFaceModelSpec = {
  filename: string;
  expectedBytes: number;
};

export const AURAFACE_MODELS: AuraFaceModelSpec[] = [
  { filename: "scrfd_10g_bnkps.onnx", expectedBytes: 16_923_827 },
  { filename: "glintr100.onnx", expectedBytes: 260_694_151 },
  { filename: "LICENSE.md", expectedBytes: 0 },
];

export type DownloadProgressCallback = (label: string, done: number, total: number) => void;

export function auraFaceModelsDir(modelsDir: string): string {
  const dir = path.join(modelsDir, "auraface");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function auraFaceModelPath(modelsDir: string, filename: string): string {
  return path.join(auraFaceModelsDir(modelsDir), filename);
}

export function isAuraFaceModelPresent(modelsDir: string, spec: AuraFaceModelSpec): boolean {
  const filePath = auraFaceModelPath(modelsDir, spec.filename);
  if (!fs.existsSync(filePath)) return false;
  if (spec.expectedBytes === 0) return true;
  return fs.statSync(filePath).size === spec.expectedBytes;
}

export function isEnhancedReady(modelsDir: string): boolean {
  return AURAFACE_MODELS.filter((m) => m.expectedBytes > 0).every((m) =>
    isAuraFaceModelPresent(modelsDir, m),
  );
}

export async function downloadAuraFaceModels(
  modelsDir: string,
  onProgress?: DownloadProgressCallback,
): Promise<void> {
  const required = AURAFACE_MODELS.filter((m) => m.expectedBytes > 0);
  const missing = required.filter((m) => !isAuraFaceModelPresent(modelsDir, m));
  const alsoLicense = !fs.existsSync(auraFaceModelPath(modelsDir, "LICENSE.md"));
  if (missing.length === 0 && !alsoLicense) return;

  const toFetch = [...missing];
  if (alsoLicense) toFetch.push({ filename: "LICENSE.md", expectedBytes: 0 });

  let doneBytes = 0;
  const totalBytes = missing.reduce((s, m) => s + m.expectedBytes, 0) || 1;

  for (const spec of toFetch) {
    const dest = auraFaceModelPath(modelsDir, spec.filename);
    const tmp = `${dest}.part`;
    const url = `${HF_BASE}/${spec.filename}`;
    onProgress?.(`Downloading ${spec.filename}`, doneBytes, totalBytes);

    const response = await fetch(url);
    if (!response.ok || !response.body) {
      throw new Error(`Failed to download ${spec.filename}: HTTP ${response.status}`);
    }

    const nodeStream = Readable.fromWeb(response.body as import("stream/web").ReadableStream);
    const chunks: Buffer[] = [];
    let fileBytes = 0;
    for await (const chunk of nodeStream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      fileBytes += buf.length;
      if (spec.expectedBytes > 0) {
        onProgress?.(`Downloading ${spec.filename}`, doneBytes + fileBytes, totalBytes);
      }
    }

    fs.writeFileSync(tmp, Buffer.concat(chunks));
    if (spec.expectedBytes > 0 && fileBytes !== spec.expectedBytes) {
      fs.unlinkSync(tmp);
      throw new Error(
        `Download size mismatch for ${spec.filename}: expected ${spec.expectedBytes}, got ${fileBytes}`,
      );
    }
    fs.renameSync(tmp, dest);
    doneBytes += fileBytes;
  }

  onProgress?.("Face models ready", totalBytes, totalBytes);
}
