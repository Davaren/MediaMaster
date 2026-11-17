/**
 * Essential face weights — BlazeFace detector + EdgeFace-XXS embedder (Apache-2.0 / BSD).
 * Written as blazeface.onnx and face-embed-essential.onnx under models/.
 */
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

const HF_BASE = "https://huggingface.co/yakhyo/uniface-weights/resolve/main";

export type EssentialModelSpec = {
  filename: string;
  hfName: string;
  expectedBytes: number;
};

/** Detector + embedder saved under the Essential filenames faces.ts already expects. */
export const ESSENTIAL_MODELS: EssentialModelSpec[] = [
  { filename: "blazeface.onnx", hfName: "blazeface.onnx", expectedBytes: 470_549 },
  {
    filename: "face-embed-essential.onnx",
    hfName: "edgeface_xxs.onnx",
    expectedBytes: 5_133_128,
  },
];

export type DownloadProgressCallback = (label: string, done: number, total: number) => void;

export function essentialModelPath(modelsDir: string, filename: string): string {
  fs.mkdirSync(modelsDir, { recursive: true });
  return path.join(modelsDir, filename);
}

export function isEssentialModelPresent(modelsDir: string, spec: EssentialModelSpec): boolean {
  const filePath = essentialModelPath(modelsDir, spec.filename);
  if (!fs.existsSync(filePath)) return false;
  return fs.statSync(filePath).size === spec.expectedBytes;
}

export function isEssentialReady(modelsDir: string): boolean {
  return ESSENTIAL_MODELS.every((m) => isEssentialModelPresent(modelsDir, m));
}

export async function downloadEssentialModels(
  modelsDir: string,
  onProgress?: DownloadProgressCallback,
): Promise<void> {
  fs.mkdirSync(modelsDir, { recursive: true });
  const missing = ESSENTIAL_MODELS.filter((m) => !isEssentialModelPresent(modelsDir, m));
  if (missing.length === 0) return;

  let doneBytes = 0;
  const totalBytes = missing.reduce((s, m) => s + m.expectedBytes, 0) || 1;

  for (const spec of missing) {
    const dest = essentialModelPath(modelsDir, spec.filename);
    const tmp = `${dest}.part`;
    const url = `${HF_BASE}/${spec.hfName}`;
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
      onProgress?.(`Downloading ${spec.filename}`, doneBytes + fileBytes, totalBytes);
    }

    fs.writeFileSync(tmp, Buffer.concat(chunks));
    if (fileBytes !== spec.expectedBytes) {
      fs.unlinkSync(tmp);
      throw new Error(
        `Download size mismatch for ${spec.filename}: expected ${spec.expectedBytes}, got ${fileBytes}`,
      );
    }
    fs.renameSync(tmp, dest);
    doneBytes += fileBytes;
  }

  onProgress?.("Essential models ready", totalBytes, totalBytes);
}
