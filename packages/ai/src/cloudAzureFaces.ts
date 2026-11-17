/**
 * Cloud face tier via Azure Face (Face API /detect).
 * Standard header-based auth (Ocp-Apim-Subscription-Key) with raw fetch.
 * faceRectangle is in pixels relative to the sent image, so we normalize by the
 * output dimensions returned from imageToJpegBase64Meta. Returns FaceBox[] with
 * source "onnx" and no embedding; faces.ts re-embeds via Essential when present.
 */
import { newId } from "@mediamaster/shared";
import type { FaceBox } from "./faces.js";
import { imageToJpegBase64Meta } from "./vision.js";

export interface AzureFaceCredentials {
  endpoint: string; // e.g. https://<resource>.cognitiveservices.azure.com
  key: string;
}

const MAX_PARSE = 16;

export async function detectAzureFaces(
  fileId: string,
  absPath: string | null,
  creds: AzureFaceCredentials,
): Promise<FaceBox[]> {
  const endpoint = (creds.endpoint || "").trim().replace(/\/+$/, "");
  const key = (creds.key || "").trim();
  if (!absPath || !endpoint || !key) return [];

  const image = await imageToJpegBase64Meta(absPath, 1536);
  if (!image || !image.width || !image.height) return [];

  const url = `${endpoint}/face/v1.0/detect?faceDetectionType=gender,age&includeFaceId=false`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Ocp-Apim-Subscription-Key": key,
      },
      body: Buffer.from(image.base64, "base64"),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    return [];
  }
  if (!res.ok) return [];

  const json: unknown = await res.json().catch(() => ({}));
  const faces = (json as { faces?: unknown })?.faces;
  if (!Array.isArray(faces)) return [];

  const out: FaceBox[] = [];
  for (const f of faces as Array<Record<string, unknown>>) {
    const rect = (f?.faceRectangle ?? {}) as Record<string, unknown>;
    const left = Number(rect.left);
    const top = Number(rect.top);
    const width = Number(rect.width);
    const height = Number(rect.height);
    if (![left, top, width, height].every((n) => Number.isFinite(n))) continue;
    if (width <= 0 || height <= 0) continue;
    out.push({
      id: newId(),
      fileId,
      x: Math.min(1, Math.max(0, left / image.width)),
      y: Math.min(1, Math.max(0, top / image.height)),
      w: Math.min(1, Math.max(0, width / image.width)),
      h: Math.min(1, Math.max(0, height / image.height)),
      embedding: undefined,
      tier: "cloud",
      source: "onnx", // re-embedded by faces.ts when Essential weights exist
    });
    if (out.length >= MAX_PARSE) break;
  }
  return out;
}