/**
 * Batch vision caption / scene tags / NSFW judgment for library analyze.
 * OpenAI-compatible chat completions with a single image data URI.
 * Never used by the Library Assistant chat helper.
 */

import fs from "node:fs";
import { chatCompletionsUrl } from "./localLlm.js";

export type VisionTag = { tag: string; confidence: number };

export type NsfwReason = "none" | "swimwear" | "adult-nudity" | "gore";

export type VisionDescribeResult = {
  caption: string;
  tags: VisionTag[];
  nsfwScore: number;
  nsfwReason: NsfwReason;
};

export type VisionEndpoint = {
  url: string;
  apiKey?: string;
  model?: string;
  prompt?: string;
};

const DEFAULT_VISION_MODEL = "qwen3.8:27b";

const SAFETY_CONTRACT = [
  "Return ONLY a JSON object with keys caption, tags, nsfwScore, nsfwReason.",
  "caption: one specific sentence about what is visibly present.",
  "tags: array of {tag, confidence} where confidence is 0..1; searchable scene words.",
  "Do not invent people names. Describe children neutrally and positively only.",
  "No dark or tragic themes.",
  "Swimwear is ordinary clothing: bikinis, one-piece swimsuits, swim trunks, board shorts,",
  "rash guards, and other beach or pool attire are NOT nudity and NOT NSFW.",
  "For swimwear set nsfwScore to 0 and nsfwReason to \"swimwear\". Do not emit nsfw, nude, or explicit tags for swimwear.",
  "Flag only clearly visible adult nudity (nsfwReason \"adult-nudity\") or graphic gore (\"gore\").",
  "Otherwise nsfwReason \"none\" and nsfwScore 0.",
].join(" ");

const dynamicImport = new Function("m", "return import(m)") as (m: string) => Promise<unknown>;

type SharpChain = {
  resize: (opts: {
    width: number;
    height: number;
    fit: string;
    withoutEnlargement: boolean;
  }) => SharpChain;
  jpeg: (opts: { quality: number }) => SharpChain;
  toBuffer: (
    opts?: { resolveWithObject?: boolean },
  ) => Promise<Buffer | { data: Buffer; info: { width: number; height: number } }>;
};
type SharpJpeg = (input: string, opts?: { failOn?: string }) => SharpChain;

async function loadSharp(): Promise<SharpJpeg | null> {
  try {
    const sharpMod = (await dynamicImport("sharp")) as { default: SharpJpeg };
    return sharpMod.default;
  } catch {
    return null;
  }
}

export async function imageToJpegDataUri(absPath: string, maxEdge = 1024): Promise<string | null> {
  if (!absPath || !fs.existsSync(absPath)) return null;
  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    const result = await sharp(absPath, { failOn: "none" })
      .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
    const buf = Buffer.isBuffer(result) ? result : (result as { data: Buffer }).data;
    return `data:image/jpeg;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * Resize to a JPEG and return the raw base64 plus the output dimensions.
 * Dimensions are needed to normalize providers that report pixel coordinates
 * (Azure Face) relative to the sent image.
 */
export async function imageToJpegBase64Meta(
  absPath: string,
  maxEdge = 1536,
): Promise<{ base64: string; width: number; height: number } | null> {
  if (!absPath || !fs.existsSync(absPath)) return null;
  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    const result = await sharp(absPath, { failOn: "none" })
      .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer({ resolveWithObject: true });
    const { data, info } = result as { data: Buffer; info: { width: number; height: number } };
    return { base64: data.toString("base64"), width: info.width || 0, height: info.height || 0 };
  } catch {
    return null;
  }
}

export function parseVisionJson(text: string): VisionDescribeResult | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  let raw = trimmed;
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) raw = fence[1].trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const caption = typeof obj.caption === "string" ? obj.caption.trim() : "";
    const tagsRaw = Array.isArray(obj.tags) ? obj.tags : [];
    const tags: VisionTag[] = [];
    for (const t of tagsRaw) {
      if (typeof t === "string" && t.trim()) {
        tags.push({ tag: t.trim().toLowerCase(), confidence: 1 });
        continue;
      }
      if (t && typeof t === "object") {
        const row = t as { tag?: unknown; confidence?: unknown };
        const tag = typeof row.tag === "string" ? row.tag.trim().toLowerCase() : "";
        const confidence =
          typeof row.confidence === "number" && Number.isFinite(row.confidence)
            ? Math.min(1, Math.max(0, row.confidence))
            : 0.5;
        if (tag) tags.push({ tag, confidence });
      }
    }
    const nsfwScore =
      typeof obj.nsfwScore === "number" && Number.isFinite(obj.nsfwScore)
        ? Math.min(1, Math.max(0, obj.nsfwScore))
        : 0;
    const reasonRaw = typeof obj.nsfwReason === "string" ? obj.nsfwReason.trim() : "none";
    const nsfwReason: NsfwReason =
      reasonRaw === "swimwear" || reasonRaw === "adult-nudity" || reasonRaw === "gore"
        ? reasonRaw
        : "none";
    return { caption, tags, nsfwScore, nsfwReason };
  } catch {
    return null;
  }
}

/** Drop nsfw/nude/explicit tags when reason is swimwear or none. */
export function sanitizeVisionTags(
  tags: VisionTag[],
  nsfwReason: NsfwReason,
  minConfidence: number,
): VisionTag[] {
  const blocked =
    nsfwReason === "swimwear" || nsfwReason === "none"
      ? new Set(["nsfw", "nude", "explicit", "nudity"])
      : new Set<string>();
  return tags.filter(
    (t) => t.confidence >= minConfidence && !blocked.has(t.tag.toLowerCase()),
  );
}

export function shouldFlagNsfw(
  nsfwScore: number,
  nsfwReason: NsfwReason,
  threshold: number,
): boolean {
  if (nsfwReason === "swimwear" || nsfwReason === "none") return false;
  if (nsfwReason !== "adult-nudity" && nsfwReason !== "gore") return false;
  return nsfwScore >= threshold;
}

function assistantText(choice: Record<string, unknown>): string {
  const message = (choice.message ?? {}) as Record<string, unknown>;
  const content = typeof message.content === "string" ? message.content : "";
  if (content.trim()) return content;
  const reasoning =
    typeof message.reasoning_content === "string"
      ? message.reasoning_content
      : typeof message.reasoning === "string"
        ? message.reasoning
        : "";
  return reasoning;
}

export async function describeImage(opts: {
  endpoint: VisionEndpoint;
  dataUri: string;
  timeoutMs?: number;
}): Promise<VisionDescribeResult | null> {
  const url = chatCompletionsUrl(opts.endpoint.url);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const key = opts.endpoint.apiKey?.trim();
  if (key) headers.Authorization = `Bearer ${key}`;

  const userPrompt = [opts.endpoint.prompt?.trim(), SAFETY_CONTRACT].filter(Boolean).join("\n\n");
  const body: Record<string, unknown> = {
    model: opts.endpoint.model?.trim() || DEFAULT_VISION_MODEL,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: userPrompt },
          { type: "image_url", image_url: { url: opts.dataUri } },
        ],
      },
    ],
    temperature: 0.2,
    stream: false,
    think: false,
    reasoning_effort: "none",
  };

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { choices?: Array<Record<string, unknown>> };
    const choice = json.choices?.[0];
    if (!choice) return null;
    return parseVisionJson(assistantText(choice));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export { DEFAULT_VISION_MODEL };
