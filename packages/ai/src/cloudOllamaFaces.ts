/**
 * Cloud face tier via local / remote OpenAI-compatible vision (Ollama).
 * Returns normalized face boxes as JSON; embeddings come from Essential embedder when present.
 */
import fs from "node:fs";
import { newId } from "@mediamaster/shared";
import { chatCompletionsUrl } from "./localLlm.js";
import type { FaceBox } from "./faces.js";
import { suppressOverlappingFaceBoxes } from "./faces.js";
import { imageToJpegDataUri } from "./vision.js";

export type CloudFaceEndpoint = {
  url: string;
  apiKey?: string;
  model?: string;
};

const DEFAULT_MODEL = "qwen3.8:27b";

const PROMPT = [
  "Detect every human face in this photo.",
  "Return ONLY JSON: {\"faces\":[{\"x\":0,\"y\":0,\"w\":0,\"h\":0}]}",
  "Coordinates are normalized 0..1 relative to the full image (x,y = top-left of box).",
  "Include all clearly visible faces. Empty array if none.",
  "Do not invent faces. Do not include captions or markdown.",
].join(" ");

function parseFaceBoxes(text: string, fileId: string): FaceBox[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  let raw = trimmed;
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) raw = fence[1].trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  try {
    const obj = JSON.parse(raw.slice(start, end + 1)) as { faces?: unknown };
    if (!Array.isArray(obj.faces)) return [];
    const out: FaceBox[] = [];
    for (const f of obj.faces) {
      if (!f || typeof f !== "object") continue;
      const row = f as Record<string, unknown>;
      const x = Number(row.x);
      const y = Number(row.y);
      const w = Number(row.w);
      const h = Number(row.h);
      if (![x, y, w, h].every((n) => Number.isFinite(n))) continue;
      out.push({
        id: newId(),
        fileId,
        x: Math.min(0.95, Math.max(0, x)),
        y: Math.min(0.95, Math.max(0, y)),
        w: Math.min(0.9, Math.max(0.04, w)),
        h: Math.min(0.9, Math.max(0.04, h)),
        embedding: undefined,
        tier: "cloud",
        source: "onnx", // will re-embed when Essential weights exist
      });
    }
    return suppressOverlappingFaceBoxes(out, { maxFaces: 8 });
  } catch {
    return [];
  }
}

function assistantText(choice: Record<string, unknown>): string {
  const message = (choice.message ?? {}) as Record<string, unknown>;
  const content = typeof message.content === "string" ? message.content : "";
  if (content.trim()) return content;
  return typeof message.reasoning_content === "string" ? message.reasoning_content : "";
}

export async function detectFacesWithOllama(
  fileId: string,
  absPath: string | null,
  endpoint: CloudFaceEndpoint,
): Promise<FaceBox[]> {
  if (!absPath || !fs.existsSync(absPath) || !endpoint.url?.trim()) return [];
  const dataUri = await imageToJpegDataUri(absPath);
  if (!dataUri) return [];

  const url = chatCompletionsUrl(endpoint.url);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (endpoint.apiKey?.trim()) headers.Authorization = `Bearer ${endpoint.apiKey.trim()}`;

  const body = {
    model: endpoint.model?.trim() || DEFAULT_MODEL,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: PROMPT },
          { type: "image_url", image_url: { url: dataUri } },
        ],
      },
    ],
    temperature: 0.1,
    stream: false,
    think: false,
    reasoning_effort: "none",
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { choices?: Array<Record<string, unknown>> };
    const choice = json.choices?.[0];
    if (!choice) return [];
    return parseFaceBoxes(assistantText(choice), fileId);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export { parseFaceBoxes };
