import {
  COMFY_WORKFLOW_PRESETS,
  type ComfyWorkflowPresetId,
} from "@mediamaster/shared";

export type { ComfyWorkflowPresetId };
export { COMFY_WORKFLOW_PRESETS };

export type WanVideoVariant =
  | "wan-video-t2v"
  | "wan-video-i2v"
  | "wan-video-22-t2v"
  | "wan-video-22-i2v";

export type MinimaxH3Variant = "minimax-h3-t2v" | "minimax-h3-i2v";

export type ComfyRuntimePresetId =
  | ComfyWorkflowPresetId
  | WanVideoVariant
  | MinimaxH3Variant;

export function isFaceSwapPreset(preset: string): boolean {
  return preset === "face-swap-image" || preset === "face-swap-video";
}

const PRESET_ALIASES: Record<string, ComfyWorkflowPresetId> = {
  "qwen-txt2img": "qwen-rapid-aio",
  "qwen-img2img": "qwen-rapid-aio",
  "wan-t2v": "wan-video",
  "wan-i2v": "wan-video",
  "minimax": "minimax-h3",
  "minimax-hailuo-03": "minimax-h3",
  "hailuo-03": "minimax-h3",
};

export function resolveComfyPresetId(configured?: string): ComfyWorkflowPresetId | undefined {
  if (!configured?.trim()) return undefined;
  const id = configured.trim();
  if (COMFY_WORKFLOW_PRESETS.some((p) => p.id === id)) return id as ComfyWorkflowPresetId;
  return PRESET_ALIASES[id];
}

export function presetForGeneration(
  kind: "image" | "video",
  configuredPreset?: string,
): ComfyWorkflowPresetId {
  const resolved = resolveComfyPresetId(configuredPreset);
  if (resolved) {
    const meta = COMFY_WORKFLOW_PRESETS.find((p) => p.id === resolved);
    if (meta && meta.modality !== kind) {
      return kind === "video" ? "minimax-h3" : "qwen-rapid-aio";
    }
    return resolved;
  }
  return kind === "video" ? "minimax-h3" : "qwen-rapid-aio";
}

export function wanVideoVariant(hasReference: boolean, wan22: boolean): WanVideoVariant {
  if (wan22) return hasReference ? "wan-video-22-i2v" : "wan-video-22-t2v";
  return hasReference ? "wan-video-i2v" : "wan-video-t2v";
}

export function minimaxH3Variant(hasReference: boolean): MinimaxH3Variant {
  return hasReference ? "minimax-h3-i2v" : "minimax-h3-t2v";
}

/** Detect Wan 2.2 dual-expert filenames from Settings checkpoint fields. */
export function resolveWan22ExpertPair(
  checkpoint?: string,
  referenceCheckpoint?: string,
): { high: string; low: string } | undefined {
  const a = checkpoint?.trim();
  const b = referenceCheckpoint?.trim();
  if (!a || !b) return undefined;
  const isWan22 = (n: string) => /wan\s*2\.?2|wan22/i.test(n);
  const isHigh = (n: string) => isWan22(n) && /high/i.test(n);
  const isLow = (n: string) => isWan22(n) && /low/i.test(n);
  if (isHigh(a) && isLow(b)) return { high: a, low: b };
  if (isHigh(b) && isLow(a)) return { high: b, low: a };
  return undefined;
}

export function isMinimaxH3Preset(preset: string): boolean {
  return preset === "minimax-h3" || preset === "minimax-h3-t2v" || preset === "minimax-h3-i2v";
}
