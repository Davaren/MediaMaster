/**
 * Image / video generation against user-configured local or remote endpoints.
 */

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
};

export type VideoGenConfig = ImageGenConfig & {
  referenceCheckpoint?: string;
};

export async function generateImage(cfg: ImageGenConfig): Promise<{ previewUrl?: string; message: string }> {
  if (!cfg.url?.trim()) {
    return { message: "Configure an image generation URL in Settings." };
  }
  if (cfg.provider === "comfyui") {
    return generateViaComfy(cfg, "image");
  }
  return generateViaOpenAiImages(cfg);
}

export async function generateVideo(cfg: VideoGenConfig): Promise<{ previewUrl?: string; message: string }> {
  if (!cfg.url?.trim()) {
    return { message: "Configure a video generation URL in Settings." };
  }
  if (cfg.provider === "comfyui") {
    return generateViaComfy(cfg, "video");
  }
  if (cfg.provider === "xai") {
    return generateViaXaiVideo(cfg);
  }
  return { message: "Video generation needs ComfyUI or an xAI endpoint." };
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

/**
 * ComfyUI: verify the server, then queue a minimal graph when a checkpoint is set.
 * Without a checkpoint, reports that the endpoint is reachable for the configured model.
 */
async function generateViaComfy(
  cfg: ImageGenConfig,
  kind: "image" | "video",
): Promise<{ previewUrl?: string; message: string }> {
  const base = cfg.url.replace(/\/$/, "");
  try {
    const health = await fetch(`${base}/system_stats`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!health.ok) {
      return { message: `ComfyUI not reachable at ${base} (HTTP ${health.status}).` };
    }
  } catch {
    return { message: `ComfyUI not reachable at ${base}. Start ComfyUI or fix the URL in Settings.` };
  }

  const checkpoint = cfg.checkpoint || cfg.model;
  if (!checkpoint) {
    return {
      message: `ComfyUI is up. Set an ${kind} checkpoint/model in Settings to queue a workflow.`,
    };
  }

  // Minimal SD-style txt2img graph. Custom video graphs need MediaMaster presets later.
  if (kind === "video") {
    return {
      message: `ComfyUI is up (${checkpoint}). Video workflows use MediaMaster presets — image generation can queue a basic graph now.`,
    };
  }

  const seed = cfg.seed ?? Math.floor(Math.random() * 1_000_000_000);
  const [width, height] = parseSize(cfg.size);
  const graph = {
    "3": {
      class_type: "KSampler",
      inputs: {
        seed,
        steps: 20,
        cfg: 7,
        sampler_name: "euler",
        scheduler: "normal",
        denoise: 1,
        model: ["4", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0],
      },
    },
    "4": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: checkpoint },
    },
    "5": {
      class_type: "EmptyLatentImage",
      inputs: { width, height, batch_size: 1 },
    },
    "6": {
      class_type: "CLIPTextEncode",
      inputs: { text: cfg.prompt, clip: ["4", 1] },
    },
    "7": {
      class_type: "CLIPTextEncode",
      inputs: { text: cfg.negativePrompt || "", clip: ["4", 1] },
    },
    "8": {
      class_type: "VAEDecode",
      inputs: { samples: ["3", 0], vae: ["4", 2] },
    },
    "9": {
      class_type: "SaveImage",
      inputs: { filename_prefix: "mediamaster", images: ["8", 0] },
    },
  };

  try {
    const queued = await fetch(`${base}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: graph }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!queued.ok) {
      const err = await queued.text().catch(() => "");
      return {
        message: `ComfyUI rejected the graph (HTTP ${queued.status}). Check checkpoint name "${checkpoint}". ${err.slice(0, 120)}`,
      };
    }
    const body = (await queued.json()) as { prompt_id?: string };
    return {
      message: `Queued on ComfyUI (${checkpoint}${body.prompt_id ? `, id ${body.prompt_id.slice(0, 8)}` : ""}). Open ComfyUI for the preview, then save into the library.`,
    };
  } catch (e) {
    return { message: e instanceof Error ? e.message : "ComfyUI queue failed" };
  }
}

function parseSize(size?: string): [number, number] {
  if (size && /^\d+x\d+$/.test(size)) {
    const [w, h] = size.split("x").map(Number);
    return [w || 1024, h || 1024];
  }
  return [1024, 1024];
}
