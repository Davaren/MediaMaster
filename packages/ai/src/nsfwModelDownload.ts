/**
 * NSFW fallback classifier — same HF source as MediaManager.
 * Vision captioning is preferred; this file is the offline fallback.
 */
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

const HF_BASE = "https://huggingface.co/AdamCodd/vit-base-nsfw-detector/resolve/main";
export const NSFW_MODEL_ID = "AdamCodd/vit-base-nsfw-detector";

export type NsfwModelFileSpec = {
  relativePath: string;
  hfPath?: string;
  minBytes?: number;
};

export const NSFW_MODEL_FILES: NsfwModelFileSpec[] = [
  { relativePath: "config.json" },
  { relativePath: "preprocessor_config.json" },
  { relativePath: "onnx/model.onnx", hfPath: "onnx/model_quantized.onnx", minBytes: 80_000_000 },
];

export type DownloadProgressCallback = (label: string, done: number, total: number) => void;

function nsfwModelRepoDir(modelsDir: string): string {
  const [org, name] = NSFW_MODEL_ID.split("/");
  return path.join(modelsDir, "nsfw", org!, name!);
}

export function nsfwModelFilePath(modelsDir: string, relativePath: string): string {
  return path.join(nsfwModelRepoDir(modelsDir), relativePath);
}

export function isNsfwModelFilePresent(modelsDir: string, spec: NsfwModelFileSpec): boolean {
  const filePath = nsfwModelFilePath(modelsDir, spec.relativePath);
  if (!fs.existsSync(filePath)) return false;
  if (spec.minBytes === undefined) return true;
  return fs.statSync(filePath).size >= spec.minBytes;
}

export function isNsfwModelPresent(modelsDir: string): boolean {
  return NSFW_MODEL_FILES.every((spec) => isNsfwModelFilePresent(modelsDir, spec));
}

export async function downloadNsfwModels(
  modelsDir: string,
  onProgress?: DownloadProgressCallback,
): Promise<void> {
  fs.mkdirSync(nsfwModelRepoDir(modelsDir), { recursive: true });
  const missing = NSFW_MODEL_FILES.filter((spec) => !isNsfwModelFilePresent(modelsDir, spec));
  if (missing.length === 0) return;

  let doneBytes = 0;
  const totalBytes = missing.length * 10_000_000 || 1;

  for (const spec of missing) {
    const dest = nsfwModelFilePath(modelsDir, spec.relativePath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.part`;
    const url = `${HF_BASE}/${spec.hfPath ?? spec.relativePath}`;
    onProgress?.(`Downloading ${spec.relativePath}`, doneBytes, totalBytes);

    const response = await fetch(url);
    if (!response.ok || !response.body) {
      throw new Error(`Failed to download ${spec.relativePath}: HTTP ${response.status}`);
    }

    const nodeStream = Readable.fromWeb(response.body as import("stream/web").ReadableStream);
    const chunks: Buffer[] = [];
    let fileBytes = 0;
    for await (const chunk of nodeStream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      fileBytes += buf.length;
      onProgress?.(`Downloading ${spec.relativePath}`, doneBytes + fileBytes, totalBytes);
    }

    fs.writeFileSync(tmp, Buffer.concat(chunks));
    if (spec.minBytes !== undefined && fileBytes < spec.minBytes) {
      fs.unlinkSync(tmp);
      throw new Error(
        `Download size too small for ${spec.relativePath}: expected at least ${spec.minBytes}, got ${fileBytes}`,
      );
    }
    fs.renameSync(tmp, dest);
    doneBytes += fileBytes;
  }

  onProgress?.("NSFW model ready", totalBytes, totalBytes);
}
