/**
 * Image / video generation against user-configured local or remote endpoints.
 */

import { runComfyWorkflowGeneration } from "./comfy/index.js";

export type ImageGenConfig = {
  provider: "comfyui" | "openai" | "xai";
  url: string;
  model?: string;
  checkpoint?: string;
  apiKey?: string;
  prompt: string;
  negativePrompt?: string;
  size?: string;
  seed?: number;
  workflowPreset?: string;
  customWorkflowPath?: string;
  nodeMapping?: Record<string, string>;
  clipName?: string;
  vaeName?: string;
  clipVisionName?: string;
  wanHighUnet?: string;
  wanLowUnet?: string;
  durationSeconds?: number;
  inputImageFilename?: string;
  referenceImageBytes?: Buffer;
  referenceImageName?: string;
  editReferenceImages?: Array<{ bytes: Buffer; filename?: string }>;
  faceSwapTargetBytes?: Buffer;
  faceSwapTargetName?: string;
  faceSwapSourceBytes?: Buffer;
  faceSwapSourceName?: string;
  omitCheckpoint?: boolean;
  onProgress?: (progress: number, message: string) => void;
};

export type VideoGenConfig = ImageGenConfig & {
  referenceCheckpoint?: string;
};

export async function generateImage(cfg: ImageGenConfig): Promise<{ previewUrl?: string; message: string }> {
  if (!cfg.url?.trim()) {
    return { message: "Configure an image generation URL in Settings." };
  }
  if (cfg.provider === "comfyui") {
    return runComfyWorkflowGeneration({
      kind: "image",
      baseUrl: cfg.url,
      prompt: cfg.prompt,
      negativePrompt: cfg.negativePrompt,
      size: cfg.size,
      seed: cfg.seed,
      checkpoint: cfg.checkpoint || cfg.model,
      workflowPreset: cfg.workflowPreset || cfg.model,
      customWorkflowPath: cfg.customWorkflowPath,
      nodeMapping: cfg.nodeMapping,
      clipName: cfg.clipName,
      vaeName: cfg.vaeName,
      inputImageFilename: cfg.inputImageFilename,
      referenceImageBytes: cfg.referenceImageBytes,
      referenceImageName: cfg.referenceImageName,
      editReferenceImages: cfg.editReferenceImages,
      faceSwapTargetBytes: cfg.faceSwapTargetBytes,
      faceSwapTargetName: cfg.faceSwapTargetName,
      faceSwapSourceBytes: cfg.faceSwapSourceBytes,
      faceSwapSourceName: cfg.faceSwapSourceName,
      omitCheckpoint: cfg.omitCheckpoint,
      onProgress: cfg.onProgress,
    });
  }
  return generateViaOpenAiImages(cfg);
}

export async function generateVideo(cfg: VideoGenConfig): Promise<{ previewUrl?: string; message: string }> {
  if (!cfg.url?.trim()) {
    return { message: "Configure a video generation URL in Settings." };
  }
  if (cfg.provider === "comfyui") {
    return runComfyWorkflowGeneration({
      kind: "video",
      baseUrl: cfg.url,
      prompt: cfg.prompt,
      negativePrompt: cfg.negativePrompt,
      size: cfg.size || "832x480",
      seed: cfg.seed,
      checkpoint: cfg.checkpoint || cfg.model,
      referenceCheckpoint: cfg.referenceCheckpoint,
      workflowPreset: cfg.workflowPreset || cfg.model || "minimax-h3",
      customWorkflowPath: cfg.customWorkflowPath,
      nodeMapping: cfg.nodeMapping,
      clipName: cfg.clipName,
      vaeName: cfg.vaeName,
      clipVisionName: cfg.clipVisionName,
      wanHighUnet: cfg.wanHighUnet,
      wanLowUnet: cfg.wanLowUnet,
      durationSeconds: cfg.durationSeconds,
      inputImageFilename: cfg.inputImageFilename,
      referenceImageBytes: cfg.referenceImageBytes,
      referenceImageName: cfg.referenceImageName,
      editReferenceImages: cfg.editReferenceImages,
      faceSwapTargetBytes: cfg.faceSwapTargetBytes,
      faceSwapTargetName: cfg.faceSwapTargetName,
      faceSwapSourceBytes: cfg.faceSwapSourceBytes,
      faceSwapSourceName: cfg.faceSwapSourceName,
      omitCheckpoint: cfg.omitCheckpoint,
      onProgress: cfg.onProgress,
    });
  }
  if (cfg.provider === "xai") {
    return generateViaXaiVideo(cfg);
  }
  return {
    message: "video_preset_unavailable: Video generation needs ComfyUI or an xAI endpoint.",
  };
}

async function generateViaOpenAiImages(
  cfg: ImageGenConfig,
): Promise<{ previewUrl?: string; message: string }> {
  const base = cfg.url.replace(/\/$/, "");
  const endpoint = base.endsWith("/images/generations")
    ? base
    : base.endsWith("/v1")
      ? `${base}/images/generations`
      : `${base}/v1/images/generations`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey?.trim()) headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
  const size = cfg.size && /^\d+x\d+$/.test(cfg.size) ? cfg.size : "1024x1024";
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: cfg.model || "dall-e-3",
        prompt: cfg.prompt,
        size,
        n: 1,
        response_format: "b64_json",
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      return { message: `Image API HTTP ${res.status}: ${err.slice(0, 160)}` };
    }
    const data = (await res.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    };
    const first = data.data?.[0];
    if (first?.b64_json) {
      return {
        previewUrl: `data:image/png;base64,${first.b64_json}`,
        message: `Generated with ${cfg.model || "image model"}`,
      };
    }
    if (first?.url) {
      return { previewUrl: first.url, message: `Generated with ${cfg.model || "image model"}` };
    }
    return { message: "Image API returned no image data." };
  } catch (e) {
    return { message: e instanceof Error ? e.message : "Image generation failed" };
  }
}

async function generateViaXaiVideo(
  cfg: VideoGenConfig,
): Promise<{ previewUrl?: string; message: string }> {
  const base = cfg.url.replace(/\/$/, "");
  const endpoint = `${base}/videos/generations`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey?.trim()) headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: cfg.model || "grok-imagine-video",
        prompt: cfg.prompt,
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      return { message: `xAI video HTTP ${res.status}: ${err.slice(0, 160)}` };
    }
    return { message: `Video job accepted (${cfg.model || "xAI"}). Check provider for the finished file.` };
  } catch (e) {
    return { message: e instanceof Error ? e.message : "Video generation failed" };
  }
}
