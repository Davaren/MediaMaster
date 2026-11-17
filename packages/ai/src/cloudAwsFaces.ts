/**
 * Cloud face tier via AWS Rekognition (DetectFaces).
 * Uses raw fetch + a manual Signature Version 4 implementation (no AWS SDK).
 * Returns normalized (0..1) face boxes as FaceBox[] with source "onnx" and no
 * embedding; the caller (faces.ts) re-embeds via Essential when weights exist.
 */
import { createHash, createHmac } from "node:crypto";
import { newId } from "@mediamaster/shared";
import type { FaceBox } from "./faces.js";
import { imageToJpegBase64Meta } from "./vision.js";

export interface AwsFaceCredentials {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const TARGET = "Rekognition_20161286.DetectFaces";
const MAX_PARSE = 16;

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}
function hmac(key: Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/**
 * Build the AWS4-HMAC-SHA256 Authorization header for a Rekognition call.
 * Rekognition is a JSON-1.1 (query-protocol) service: POST /, target + content-type
 * headers, signed host/date/target headers, and the payload hash in the canonical request.
 */
function sign(
  region: string,
  accessKeyId: string,
  secretAccessKey: string,
  payload: string,
): { host: string; amzDate: string; authorization: string } {
  const host = `rekognition.${region}.amazonaws.com`;
  const service = "rekognition";
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(payload);

  const headerRows: Array<[string, string]> = [
    ["content-type", "application/x-amz-json-1.1"],
    ["host", host],
    ["x-amz-date", amzDate],
    ["x-amz-target", TARGET],
  ].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const canonicalHeaders = headerRows.map(([k, v]) => `${k}:${v.trim()}\n`).join("");
  const signedHeaders = headerRows.map(([k]) => k).join(";");
  const canonicalRequest = [
    "POST",
    "/",
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");

  const kDate = hmac(secretAccessKey, `AWS4${date}`);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return { host, amzDate, authorization };
}

export async function detectAwsFaces(
  fileId: string,
  absPath: string | null,
  creds: AwsFaceCredentials,
): Promise<FaceBox[]> {
  const region = (creds.region || "us-east-1").trim() || "us-east-1";
  const accessKeyId = (creds.accessKeyId || "").trim();
  const secretAccessKey = (creds.secretAccessKey || "").trim();
  if (!absPath || !accessKeyId || !secretAccessKey) return [];

  const image = await imageToJpegBase64Meta(absPath, 1536);
  if (!image) return [];

  const payload = JSON.stringify({
    Image: { Bytes: image.base64 },
    AttributeList: ["EYE_OPEN", "EMOTIONS", "GENDER", "AGE_RANGE"],
  });
  const signed = sign(region, accessKeyId, secretAccessKey, payload);
  const url = `https://${signed.host}/`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Date": signed.amzDate,
        "X-Amz-Target": TARGET,
        Authorization: signed.authorization,
      },
      body: payload,
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    return [];
  }
  if (!res.ok) return [];

  const data: unknown = await res.json().catch(() => ({}));
  const faceDetails = (data as { FaceDetails?: unknown })?.FaceDetails;
  if (!Array.isArray(faceDetails)) return [];

  const out: FaceBox[] = [];
  for (const fd of faceDetails as Array<Record<string, unknown>>) {
    const bb = (fd?.BoundingBox ?? {}) as Record<string, unknown>;
    const x = Number(bb.Left);
    const y = Number(bb.Top);
    const w = Number(bb.Width);
    const h = Number(bb.Height);
    if (![x, y, w, h].every((n) => Number.isFinite(n)) || w <= 0 || h <= 0) continue;
    out.push({
      id: newId(),
      fileId,
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
      w: Math.min(1, Math.max(0, w)),
      h: Math.min(1, Math.max(0, h)),
      embedding: undefined,
      tier: "cloud",
      source: "onnx", // re-embedded by faces.ts when Essential weights exist
    });
    if (out.length >= MAX_PARSE) break;
  }
  return out;
}