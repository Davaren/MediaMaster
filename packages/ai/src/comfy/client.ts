import { randomUUID } from "node:crypto";
import {
  isFaceSwapPreset,
  isMinimaxH3Preset,
  presetForGeneration,
  resolveWan22ExpertPair,
  type ComfyWorkflowPresetId,
} from "./presets.js";
import { buildComfyWorkflow, type ComfyWorkflowParams } from "./workflowBuilder.js";

/** Local Wan / heavy graphs often exceed 30m; keep waiting while Comfy still has the prompt. */
export const DEFAULT_IMAGE_GENERATION_TIMEOUT_MS = 600_000;
export const DEFAULT_VIDEO_GENERATION_TIMEOUT_MS = 7_200_000;
export const ABSOLUTE_VIDEO_GENERATION_TIMEOUT_MS = 14_400_000;

export type ComfyUploadImage = {
  bytes: Buffer;
  filename?: string;
};

export type ComfyGenerateRequest = {
  kind: "image" | "video";
  baseUrl: string;
  prompt: string;
  negativePrompt?: string;
  size?: string;
  seed?: number;
  checkpoint?: string;
  referenceCheckpoint?: string;
  clipName?: string;
  vaeName?: string;
  clipVisionName?: string;
  wanHighUnet?: string;
  wanLowUnet?: string;
  workflowPreset?: string;
  customWorkflowPath?: string;
  nodeMapping?: Record<string, string>;
  durationSeconds?: number;
  /** Filename already uploaded to ComfyUI input folder. */
  inputImageFilename?: string;
  /** Raw image bytes to upload before queueing (takes precedence over filename). */
  referenceImageBytes?: Buffer;
  referenceImageName?: string;
  /** Extra full-frame images for Qwen image1–image3 (enhance). */
  editReferenceImages?: ComfyUploadImage[];
  faceSwapTargetBytes?: Buffer;
  faceSwapTargetName?: string;
  faceSwapSourceBytes?: Buffer;
  faceSwapSourceName?: string;
  /** Skip Settings checkpoint overwrite (enhance / face-swap graphs). */
  omitCheckpoint?: boolean;
  timeoutMs?: number;
  /** Soft progress 0–1 while waiting on ComfyUI (not final completion). */
  onProgress?: (progress: number, message: string) => void;
};

export type ComfyGenerateResult = {
  previewUrl?: string;
  message: string;
  promptId?: string;
  filename?: string;
};

type ComfyOutputFile = {
  filename: string;
  subfolder?: string;
  type?: string;
};

type ComfyHistoryEntry = {
  outputs?: Record<
    string,
    {
      images?: ComfyOutputFile[];
      videos?: ComfyOutputFile[];
      gifs?: ComfyOutputFile[];
      animated?: ComfyOutputFile[];
    }
  >;
  status?: { status_str?: string; messages?: unknown[] };
};

function extractComfyHistoryError(entry: ComfyHistoryEntry): string {
  const messages = entry.status?.messages;
  if (!Array.isArray(messages)) return "ComfyUI generation failed";
  for (let i = messages.length - 1; i >= 0; i--) {
    const item = messages[i];
    if (!Array.isArray(item) || item[0] !== "execution_error") continue;
    const payload = item[1] as { exception_message?: unknown; node_type?: unknown } | undefined;
    const raw = typeof payload?.exception_message === "string" ? payload.exception_message.trim() : "";
    const node = typeof payload?.node_type === "string" ? payload.node_type : "";
    if (raw) {
      const friendly = /please login first/i.test(raw)
        ? "ComfyUI API node needs login: sign in via the ComfyUI desktop/web UI, or set a Comfy.org API key under Settings → Video generation."
        : raw;
      return node ? `${friendly} (${node})` : friendly;
    }
  }
  return "ComfyUI generation failed";
}

function parseSize(size?: string): [number, number] {
  if (size && /^\d+x\d+$/.test(size)) {
    const [w, h] = size.split("x").map(Number);
    return [w || 1024, h || 1024];
  }
  return [1024, 1024];
}

function buildViewUrl(baseUrl: string, file: ComfyOutputFile): string {
  const params = new URLSearchParams({
    filename: file.filename,
    subfolder: file.subfolder ?? "",
    type: file.type ?? "output",
  });
  return `${baseUrl}/view?${params.toString()}`;
}

function mimeForFile(filename: string, kind: "image" | "video"): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  return kind === "video" ? "video/mp4" : "image/png";
}

function pickOutputFile(entry: ComfyHistoryEntry, kind: "image" | "video"): ComfyOutputFile | null {
  const outputs = entry.outputs ?? {};
  for (const nodeOutput of Object.values(outputs)) {
    if (kind === "video") {
      const videos = nodeOutput.videos ?? nodeOutput.gifs;
      if (videos?.[0]) return videos[0];
      if (nodeOutput.animated?.[0]) return nodeOutput.animated[0];
    }
    if (nodeOutput.images?.[0]) {
      const file = nodeOutput.images[0];
      if (kind === "video" && !file.filename.match(/\.(mp4|webm|gif|mkv|mov)$/i)) continue;
      if (kind === "image" && file.filename.match(/\.(mp4|webm|mkv|mov)$/i)) continue;
      return file;
    }
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

type ComfyQueueState = {
  queue_running?: Array<[number, string, ...unknown[]]>;
  queue_pending?: Array<[number, string, ...unknown[]]>;
};

/** True when ComfyUI still has this prompt queued or executing. */
export async function isComfyPromptActive(baseUrl: string, promptId: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/queue`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return false;
    const data = (await res.json()) as ComfyQueueState;
    const match = (rows: Array<[number, string, ...unknown[]]> | undefined) =>
      Array.isArray(rows) && rows.some((row) => Array.isArray(row) && row[1] === promptId);
    return match(data.queue_running) || match(data.queue_pending);
  } catch {
    // Unreachable queue endpoint is not proof the job died — Comfy is often busy mid-render.
    return true;
  }
}

async function pollHistory(
  baseUrl: string,
  promptId: string,
  kind: "image" | "video",
  timeoutMs: number,
  onProgress?: (progress: number, message: string) => void,
  /** Hard stop; defaults to timeoutMs. Video defaults may pass a higher cap so local jobs can finish. */
  absoluteTimeoutMs = timeoutMs,
): Promise<{ viewUrl: string; filename: string; mimeType: string }> {
  const started = Date.now();
  const absoluteCap = Math.max(timeoutMs, absoluteTimeoutMs);
  let deadline = started + timeoutMs;
  const pollRequestMs = kind === "video" ? 60_000 : 20_000;
  let lastProgressAt = 0;

  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/history/${promptId}`, {
        signal: AbortSignal.timeout(pollRequestMs),
      });
      if (res.ok) {
        const data = (await res.json()) as Record<string, ComfyHistoryEntry>;
        const entry = data[promptId];
        if (entry) {
          const file = pickOutputFile(entry, kind);
          if (file) {
            return {
              viewUrl: buildViewUrl(baseUrl, file),
              filename: file.filename,
              mimeType: mimeForFile(file.filename, kind),
            };
          }
          if (entry.status?.status_str === "error") {
            // Real Comfy failure — escape the transient-fetch catch below.
            throw Object.assign(new Error(extractComfyHistoryError(entry)), {
              name: "ComfyHistoryError",
            });
          }
        }
      }
    } catch (e) {
      // Transient: ComfyUI often stops answering HTTP promptly while GPU-bound.
      // Do not treat a single poll failure as generation failure while the job may still run.
      if (e instanceof Error && e.name === "ComfyHistoryError") throw e;
    }

    const elapsedMs = Date.now() - started;
    if (onProgress && elapsedMs - lastProgressAt >= 5_000) {
      lastProgressAt = elapsedMs;
      const elapsedMin = Math.max(1, Math.round(elapsedMs / 60_000));
      const soft = Math.min(0.92, 0.08 + elapsedMs / Math.max(timeoutMs, 1));
      onProgress(
        soft,
        `Waiting on ComfyUI (${elapsedMin}m elapsed). Local video can take a long time…`,
      );
    }

    if (Date.now() + 2_000 >= deadline) {
      const stillActive = await isComfyPromptActive(baseUrl, promptId);
      if (stillActive && deadline < started + absoluteCap) {
        deadline = Math.min(started + absoluteCap, Date.now() + Math.min(timeoutMs, 1_800_000));
        onProgress?.(
          Math.min(0.95, 0.1 + (Date.now() - started) / Math.max(absoluteCap, 1)),
          "ComfyUI is still running this job — continuing to wait…",
        );
      } else if (!stillActive) {
        break;
      }
    }

    await sleep(2_000);
  }

  const waitedSec = Math.round((Date.now() - started) / 1000);
  const stillActive = await isComfyPromptActive(baseUrl, promptId);
  if (stillActive) {
    throw new Error(
      `ComfyUI generation still running after ${waitedSec}s (wait limit reached). Check ComfyUI; the job was not cancelled.`,
    );
  }
  throw new Error(`ComfyUI generation timed out after ${waitedSec}s`);
}

async function fetchPreviewDataUrl(
  viewUrl: string,
  mimeType: string,
  kind: "image" | "video",
): Promise<string> {
  const res = await fetch(viewUrl, {
    signal: AbortSignal.timeout(kind === "video" ? 300_000 : 60_000),
  });
  if (!res.ok) throw new Error(`Failed to download ComfyUI output (HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  return `data:${mimeType};base64,${buf.toString("base64")}`;
}

export async function uploadImageToComfy(
  baseUrl: string,
  bytes: Buffer,
  filename = `mm-ref-${Date.now()}.png`,
): Promise<string> {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(bytes)]), filename);
  form.append("overwrite", "true");
  const res = await fetch(`${baseUrl}/upload/image`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`ComfyUI upload failed (HTTP ${res.status}): ${err.slice(0, 120)}`);
  }
  const data = (await res.json()) as { name?: string };
  return data.name || filename;
}

export function decodeDataUrl(dataUrl: string): { bytes: Buffer; mime: string } | null {
  const m = /^data:([^;]+);base64,(.+)$/s.exec(dataUrl.trim());
  if (!m) return null;
  return { mime: m[1], bytes: Buffer.from(m[2], "base64") };
}

export async function runComfyWorkflowGeneration(
  req: ComfyGenerateRequest,
): Promise<ComfyGenerateResult> {
  const baseUrl = req.baseUrl.replace(/\/$/, "");
  try {
    const health = await fetch(`${baseUrl}/system_stats`, { signal: AbortSignal.timeout(5_000) });
    if (!health.ok) {
      return { message: `ComfyUI not reachable at ${baseUrl} (HTTP ${health.status}).` };
    }
  } catch {
    return { message: `ComfyUI not reachable at ${baseUrl}. Start ComfyUI or fix the URL in Settings.` };
  }

  const presetId =
    req.workflowPreset === "face-swap-image" || req.workflowPreset === "face-swap-video"
      ? req.workflowPreset
      : presetForGeneration(req.kind, req.workflowPreset);
  const usingDefaultTimeout = req.timeoutMs == null;
  const isVideoJob = req.kind === "video" || presetId === "face-swap-video";
  const timeoutMs =
    req.timeoutMs ??
    (isVideoJob ? DEFAULT_VIDEO_GENERATION_TIMEOUT_MS : DEFAULT_IMAGE_GENERATION_TIMEOUT_MS);
  const absoluteTimeoutMs =
    usingDefaultTimeout && isVideoJob ? ABSOLUTE_VIDEO_GENERATION_TIMEOUT_MS : timeoutMs;
  req.onProgress?.(0.06, `Queued ${presetId} on ComfyUI…`);
  let inputImageFilename = req.inputImageFilename;
  if (req.referenceImageBytes?.length) {
    try {
      inputImageFilename = await uploadImageToComfy(
        baseUrl,
        req.referenceImageBytes,
        req.referenceImageName || `mm-ref-${Date.now()}.png`,
      );
    } catch (e) {
      return { message: e instanceof Error ? e.message : "Failed to upload reference image to ComfyUI" };
    }
  }

  const editInputImages: (string | undefined)[] = [];
  if (req.editReferenceImages?.length) {
    try {
      for (let i = 0; i < Math.min(3, req.editReferenceImages.length); i++) {
        const img = req.editReferenceImages[i];
        if (!img?.bytes?.length) {
          editInputImages[i] = undefined;
          continue;
        }
        editInputImages[i] = await uploadImageToComfy(
          baseUrl,
          img.bytes,
          img.filename || `mm-edit-${i + 1}-${Date.now()}.jpg`,
        );
      }
    } catch (e) {
      return { message: e instanceof Error ? e.message : "Failed to upload edit reference images" };
    }
  } else if (inputImageFilename) {
    editInputImages[0] = inputImageFilename;
  }

  let faceSwapTarget: string | undefined;
  let faceSwapSource: string | undefined;
  let faceSwapVideo: string | undefined;
  if (isFaceSwapPreset(presetId)) {
    try {
      if (req.faceSwapTargetBytes?.length) {
        const name =
          req.faceSwapTargetName ||
          (presetId === "face-swap-video"
            ? `mm-swap-target-${Date.now()}.mp4`
            : `mm-swap-target-${Date.now()}.png`);
        const uploaded = await uploadImageToComfy(baseUrl, req.faceSwapTargetBytes, name);
        if (presetId === "face-swap-video") faceSwapVideo = uploaded;
        else faceSwapTarget = uploaded;
      }
      if (req.faceSwapSourceBytes?.length) {
        faceSwapSource = await uploadImageToComfy(
          baseUrl,
          req.faceSwapSourceBytes,
          req.faceSwapSourceName || `mm-swap-face-${Date.now()}.jpg`,
        );
      }
    } catch (e) {
      return { message: e instanceof Error ? e.message : "Failed to upload face-swap images" };
    }
    if (
      (presetId === "face-swap-image" && !faceSwapTarget) ||
      (presetId === "face-swap-video" && !faceSwapVideo)
    ) {
      return { message: "Face swap needs a target image or video." };
    }
    if (!faceSwapSource) return { message: "Face swap needs a face reference image." };
  }

  const minimax = isMinimaxH3Preset(presetId);
  const faceSwap = isFaceSwapPreset(presetId);
  const wan22 =
    minimax || faceSwap
      ? undefined
      : req.wanHighUnet && req.wanLowUnet
        ? { high: req.wanHighUnet, low: req.wanLowUnet }
        : resolveWan22ExpertPair(req.checkpoint, req.referenceCheckpoint);

  const [width, height] = parseSize(req.size);
  const seed = req.seed ?? Math.floor(Math.random() * 1_000_000_000);
  const skipCheckpoint = Boolean(req.omitCheckpoint) || faceSwap;
  const params: ComfyWorkflowParams = {
    prompt: req.prompt,
    negativePrompt: req.negativePrompt || "",
    seed,
    width,
    height,
    // MiniMax graphs ship fixed Comfy-Org filenames; ignore Wan Settings checkpoints.
    checkpoint: minimax || skipCheckpoint ? undefined : wan22?.high || req.checkpoint,
    referenceCheckpoint: minimax || wan22 || skipCheckpoint ? undefined : req.referenceCheckpoint,
    clipName: minimax || skipCheckpoint ? undefined : req.clipName,
    vaeName: minimax || skipCheckpoint ? undefined : req.vaeName,
    clipVisionName: minimax || skipCheckpoint ? undefined : req.clipVisionName,
    wanHighUnet: wan22?.high,
    wanLowUnet: wan22?.low,
    inputImage: inputImageFilename || editInputImages[0],
    editInputImages: editInputImages.some(Boolean) ? editInputImages : undefined,
    faceSwapTarget,
    faceSwapSource,
    faceSwapVideo,
    durationSeconds: req.durationSeconds,
    denoise: inputImageFilename || editInputImages[0]
      ? req.kind === "video"
        ? 1
        : presetId === "qwen-rapid-aio"
          ? undefined
          : 0.65
      : undefined,
  };

  // Local Wan needs checkpoints; MiniMax H3 uses its own bundled UNET/CLIP/VAE filenames.
  if (
    req.kind === "video" &&
    !isMinimaxH3Preset(presetId) &&
    !isFaceSwapPreset(presetId) &&
    !params.checkpoint &&
    !(params.wanHighUnet && params.wanLowUnet)
  ) {
    return {
      message: `ComfyUI is up. Set a Wan UNET checkpoint (and CLIP/VAE) in Settings to run ${presetId}.`,
    };
  }

  let graph;
  try {
    graph = buildComfyWorkflow(presetId as ComfyWorkflowPresetId, params, {
      customWorkflowPath: req.customWorkflowPath?.trim() || undefined,
      nodeMapping: req.nodeMapping,
    });
  } catch (e) {
    return { message: e instanceof Error ? e.message : "Failed to build Comfy workflow" };
  }

  const clientId = randomUUID();
  let promptId: string;
  try {
    const queued = await fetch(`${baseUrl}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: graph, client_id: clientId }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!queued.ok) {
      const err = await queued.text().catch(() => "");
      return {
        message: `ComfyUI rejected ${presetId} (HTTP ${queued.status}). Check models. ${err.slice(0, 160)}`,
      };
    }
    const body = (await queued.json()) as {
      prompt_id?: string;
      error?: unknown;
      node_errors?: Record<string, unknown> | null;
    };
    const nodeErrors =
      body.node_errors && typeof body.node_errors === "object"
        ? Object.keys(body.node_errors)
        : [];
    if (body.error || nodeErrors.length) {
      return {
        message: `ComfyUI graph error for ${presetId}: ${JSON.stringify({
          error: body.error,
          node_errors: body.node_errors,
        }).slice(0, 220)}`,
      };
    }
    if (!body.prompt_id) return { message: "ComfyUI did not return a prompt_id" };
    promptId = body.prompt_id;
  } catch (e) {
    return { message: e instanceof Error ? e.message : "ComfyUI queue failed" };
  }

  req.onProgress?.(0.1, `ComfyUI accepted ${presetId}; waiting for output…`);
  try {
    const out = await pollHistory(
      baseUrl,
      promptId,
      req.kind,
      timeoutMs,
      req.onProgress,
      absoluteTimeoutMs,
    );
    req.onProgress?.(0.96, "Downloading ComfyUI output…");
    const previewUrl = await fetchPreviewDataUrl(out.viewUrl, out.mimeType, req.kind);
    return {
      previewUrl,
      promptId,
      filename: out.filename,
      message: `Generated with ${presetId} (${out.filename})`,
    };
  } catch (e) {
    return {
      promptId,
      message: e instanceof Error ? e.message : "ComfyUI generation failed",
    };
  }
}
