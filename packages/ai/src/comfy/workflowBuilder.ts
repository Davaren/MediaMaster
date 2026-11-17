import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mergeNodeMapping } from "./nodeMapping.js";
import {
  type ComfyRuntimePresetId,
  type ComfyWorkflowPresetId,
  isFaceSwapPreset,
  isMinimaxH3Preset,
  minimaxH3Variant,
  wanVideoVariant,
} from "./presets.js";

export type WorkflowGraph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

export type ComfyWorkflowParams = {
  prompt: string;
  negativePrompt: string;
  seed: number;
  width: number;
  height: number;
  checkpoint?: string;
  referenceCheckpoint?: string;
  clipName?: string;
  vaeName?: string;
  clipVisionName?: string;
  wanHighUnet?: string;
  wanLowUnet?: string;
  inputImage?: string;
  /** Up to 3 Qwen edit images (primary + optional sources). */
  editInputImages?: (string | undefined)[];
  /** ReActor face-swap target still (image preset). */
  faceSwapTarget?: string;
  /** ReActor face-swap source face crop. */
  faceSwapSource?: string;
  /** ReActor face-swap target video filename (video preset). */
  faceSwapVideo?: string;
  durationSeconds?: number;
  denoise?: number;
};

const WORKFLOW_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "workflows");

const WORKFLOW_FILES: Record<ComfyRuntimePresetId, string> = {
  "flux-txt2img": "flux-txt2img.json",
  "qwen-rapid-aio": "qwen-rapid-aio.json",
  "sdxl-img2img": "sdxl-img2img.json",
  "wan-video": "wan-video-t2v.json",
  "wan-video-t2v": "wan-video-t2v.json",
  "wan-video-i2v": "wan-video-i2v.json",
  "wan-video-22-t2v": "wan-video-22-t2v.json",
  "wan-video-22-i2v": "wan-video-22-i2v.json",
  "minimax-h3": "minimax-h3-t2v.json",
  "minimax-h3-t2v": "minimax-h3-t2v.json",
  "minimax-h3-i2v": "minimax-h3-i2v.json",
  "face-swap-image": "face-swap-image.json",
  "face-swap-video": "face-swap-video.json",
};

const WAN_VIDEO_FPS = 16;
const DEFAULT_VIDEO_DURATION_SEC = 5;
function clampVideoDurationSec(value?: number): number {
  if (!Number.isFinite(value)) return DEFAULT_VIDEO_DURATION_SEC;
  return Math.min(15, Math.max(1, Math.round(value!)));
}

const MINIMAX_FPS = 24;

/** Frame count at 24 fps, snapped to the MiniMax H3 17k+5 grid (matches Comfy template math). */
export function minimaxLengthFromDurationSec(durationSec?: number): number {
  const seconds = Number.isFinite(durationSec)
    ? Math.min(15, Math.max(1, Math.round(durationSec!)))
    : DEFAULT_VIDEO_DURATION_SEC;
  const n = Math.max(5, Math.round(seconds * MINIMAX_FPS));
  return n + ((5 - (n % 17)) % 17);
}

/** Remap arbitrary sizes onto the trained MiniMax canvas (short edge 768, multiples of 32). */
export function minimaxCanvasFromSize(width: number, height: number): { width: number; height: number } {
  const w = Math.max(1, width || 1344);
  const h = Math.max(1, height || 768);
  if (w >= h) return { width: 1344, height: 768 };
  return { width: 768, height: 1344 };
}

function wanLengthFromDurationSec(durationSec: number, fps = WAN_VIDEO_FPS): number {
  const raw = Math.max(1, Math.round(clampVideoDurationSec(durationSec) * fps));
  const rem = (raw - 1) % 4;
  if (rem === 0) return raw;
  return raw + (4 - rem);
}

function loadBundledWorkflow(preset: ComfyRuntimePresetId): WorkflowGraph {
  const file = path.join(WORKFLOW_DIR, WORKFLOW_FILES[preset]);
  return JSON.parse(fs.readFileSync(file, "utf8")) as WorkflowGraph;
}

function isApiFormatGraph(raw: unknown): raw is WorkflowGraph {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const values = Object.values(raw as Record<string, unknown>);
  if (!values.length) return false;
  return values.every(
    (n) =>
      n &&
      typeof n === "object" &&
      typeof (n as { class_type?: unknown }).class_type === "string" &&
      (n as { inputs?: unknown }).inputs &&
      typeof (n as { inputs: unknown }).inputs === "object",
  );
}

function loadJsonWorkflow(filePath: string): WorkflowGraph {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Custom Comfy workflow not found: ${resolved}`);
  }
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8")) as unknown;
  if (!isApiFormatGraph(raw)) {
    throw new Error(
      `Custom workflow must be ComfyUI API-format JSON (node id → { class_type, inputs }). Got UI export for ${resolved}`,
    );
  }
  return structuredClone(raw);
}

function isWan22(preset: string): boolean {
  return preset === "wan-video-22-i2v" || preset === "wan-video-22-t2v";
}

function isWan(preset: string): boolean {
  return (
    preset === "wan-video" ||
    preset === "wan-video-t2v" ||
    preset === "wan-video-i2v" ||
    isWan22(preset)
  );
}

function setNodeInput(graph: WorkflowGraph, nodeId: string | undefined, key: string, value: unknown): void {
  if (!nodeId || !graph[nodeId]) return;
  graph[nodeId].inputs[key] = value;
}

function clearNodeInput(graph: WorkflowGraph, nodeId: string | undefined, key: string): void {
  if (!nodeId || !graph[nodeId]) return;
  delete graph[nodeId].inputs[key];
}

function removeNode(graph: WorkflowGraph, nodeId: string | undefined): void {
  if (!nodeId) return;
  delete graph[nodeId];
}

function promptInputKey(classType: string | undefined): "text" | "prompt" {
  return classType === "TextEncodeQwenImageEditPlus" ? "prompt" : "text";
}

function setPromptText(graph: WorkflowGraph, nodeId: string | undefined, value: string): void {
  if (!nodeId || !graph[nodeId]) return;
  setNodeInput(graph, nodeId, promptInputKey(graph[nodeId].class_type), value);
}

function effectivePreset(presetId: ComfyWorkflowPresetId, params: ComfyWorkflowParams): ComfyRuntimePresetId {
  if (presetId === "wan-video") {
    return wanVideoVariant(Boolean(params.inputImage), Boolean(params.wanHighUnet && params.wanLowUnet));
  }
  if (presetId === "minimax-h3") {
    return minimaxH3Variant(Boolean(params.inputImage));
  }
  return presetId;
}

function applyVaeEncodeReference(graph: WorkflowGraph, map: Record<string, string>, inputImage?: string): void {
  const { loadImage, vaeEncode, latent, sampler } = map;
  if (!sampler || !graph[sampler] || !vaeEncode || !graph[vaeEncode]) return;
  if (inputImage && loadImage && graph[loadImage]) {
    setNodeInput(graph, loadImage, "image", inputImage);
    setNodeInput(graph, sampler, "latent_image", [vaeEncode, 0]);
    removeNode(graph, latent);
    return;
  }
  removeNode(graph, loadImage);
  removeNode(graph, vaeEncode);
  if (latent && graph[latent]) setNodeInput(graph, sampler, "latent_image", [latent, 0]);
}

const EDIT_LOAD_KEYS = ["editLoadImage1", "editLoadImage2", "editLoadImage3"] as const;
const EDIT_PROMPT_KEYS = ["image1", "image2", "image3"] as const;

function qwenEditImages(params: ComfyWorkflowParams): (string | undefined)[] {
  if (params.editInputImages?.some(Boolean)) {
    return [0, 1, 2].map((i) => params.editInputImages?.[i]);
  }
  return [params.inputImage, undefined, undefined];
}

function wireQwenEditImages(
  graph: WorkflowGraph,
  map: Record<string, string>,
  editImages?: (string | undefined)[],
): void {
  const promptNodes = [map.prompt, map.negative].filter(Boolean);
  for (let i = 0; i < 3; i++) {
    const loadId = map[EDIT_LOAD_KEYS[i]] ?? (i === 0 ? map.loadImage : undefined);
    const imageKey = i === 0 ? map.promptImage ?? EDIT_PROMPT_KEYS[i] : EDIT_PROMPT_KEYS[i];
    const filename = editImages?.[i];
    if (filename && loadId && graph[loadId]) {
      setNodeInput(graph, loadId, "image", filename);
      for (const promptId of promptNodes) {
        setNodeInput(graph, promptId, imageKey, [loadId, 0]);
      }
    } else if (loadId) {
      removeNode(graph, loadId);
      for (const promptId of promptNodes) {
        clearNodeInput(graph, promptId, imageKey);
      }
    }
  }
}

function applyQwenReference(graph: WorkflowGraph, map: Record<string, string>, params: ComfyWorkflowParams): void {
  wireQwenEditImages(graph, map, qwenEditImages(params));
}

function applyFaceSwap(graph: WorkflowGraph, map: Record<string, string>, params: ComfyWorkflowParams, preset: string): void {
  if (preset === "face-swap-video") {
    if (params.faceSwapVideo && map.loadVideo && graph[map.loadVideo]) {
      setNodeInput(graph, map.loadVideo, "video", params.faceSwapVideo);
    }
    if (params.faceSwapSource && map.faceLoadImage && graph[map.faceLoadImage]) {
      setNodeInput(graph, map.faceLoadImage, "image", params.faceSwapSource);
    }
    if (map.reactor && graph[map.reactor] && map.loadVideo) {
      setNodeInput(graph, map.reactor, "input_image", [map.loadVideo, 0]);
      setNodeInput(graph, map.reactor, "source_image", [map.faceLoadImage!, 0]);
    }
    if (map.videoCombine && graph[map.videoCombine]) {
      if (map.videoInfo && graph[map.videoInfo]) {
        setNodeInput(graph, map.videoCombine, "frame_rate", [map.videoInfo, 0]);
      }
      if (map.loadVideo) {
        setNodeInput(graph, map.videoCombine, "audio", [map.loadVideo, 2]);
      }
      setNodeInput(graph, map.videoCombine, "images", [map.reactor!, 0]);
      setNodeInput(graph, map.videoCombine, "pingpong", false);
      setNodeInput(graph, map.videoCombine, "save_output", true);
    }
    return;
  }
  if (params.faceSwapTarget && map.loadImage && graph[map.loadImage]) {
    setNodeInput(graph, map.loadImage, "image", params.faceSwapTarget);
  }
  if (params.faceSwapSource && map.faceLoadImage && graph[map.faceLoadImage]) {
    setNodeInput(graph, map.faceLoadImage, "image", params.faceSwapSource);
  }
  if (map.reactor && graph[map.reactor]) {
    setNodeInput(graph, map.reactor, "input_image", [map.loadImage!, 0]);
    setNodeInput(graph, map.reactor, "source_image", [map.faceLoadImage!, 0]);
  }
}

function applyWanI2vReference(graph: WorkflowGraph, map: Record<string, string>, inputImage?: string): void {
  const loadImageId = map.loadImage;
  if (!loadImageId || !graph[loadImageId]) return;
  if (inputImage) {
    setNodeInput(graph, loadImageId, "image", inputImage);
    if (map.wanImageToVideo && map.wanStartImage) {
      setNodeInput(graph, map.wanImageToVideo, map.wanStartImage, [loadImageId, 0]);
    }
    if (map.clipVisionEncode) {
      setNodeInput(graph, map.clipVisionEncode, "image", [loadImageId, 0]);
    }
    return;
  }
  removeNode(graph, loadImageId);
  if (map.clipVisionEncode) removeNode(graph, map.clipVisionEncode);
  if (map.clipVision) removeNode(graph, map.clipVision);
  if (map.wanImageToVideo && map.wanStartImage) {
    clearNodeInput(graph, map.wanImageToVideo, map.wanStartImage);
  }
}

function stripExtraRefNodes(graph: WorkflowGraph, map: Record<string, string>, preset: string): void {
  if (isWan(preset) || isFaceSwapPreset(preset) || preset === "qwen-rapid-aio") return;
  for (const key of [
    "editLoadImage2",
    "editLoadImage3",
    "ipLoadImage1",
    "ipLoadImage2",
    "ipLoadImage3",
    "ipLoadImage4",
    "clipVision",
    "ipAdapterLoader",
    "ipAdapterApply1",
    "ipAdapterApply2",
    "ipAdapterApply3",
    "ipAdapterApply4",
  ]) {
    removeNode(graph, map[key]);
  }
}

function applyMinimaxH3(
  graph: WorkflowGraph,
  map: Record<string, string>,
  params: ComfyWorkflowParams,
  preset: string,
): void {
  const genId = map.generate || map.prompt;
  const canvas = minimaxCanvasFromSize(params.width, params.height);
  const length = minimaxLengthFromDurationSec(params.durationSeconds);
  setNodeInput(graph, genId, "prompt", params.prompt);
  setNodeInput(graph, genId, "width", canvas.width);
  setNodeInput(graph, genId, "height", canvas.height);
  setNodeInput(graph, genId, "length", length);
  if (map.noise && graph[map.noise]) {
    setNodeInput(graph, map.noise, "noise_seed", params.seed);
  }
  // Keep bundled MiniMax Comfy-Org filenames unless Settings explicitly names a MiniMax asset.
  // Wan video checkpoint/CLIP/VAE fields must not overwrite these loaders.
  if (
    params.checkpoint &&
    /minimax/i.test(params.checkpoint) &&
    map.unet &&
    graph[map.unet]?.class_type === "UNETLoader"
  ) {
    setNodeInput(graph, map.unet, "unet_name", params.checkpoint);
  }
  if (
    params.clipName &&
    /minimax/i.test(params.clipName) &&
    map.clip &&
    graph[map.clip]?.class_type === "CLIPLoader"
  ) {
    setNodeInput(graph, map.clip, "clip_name", params.clipName);
  }
  if (
    params.vaeName &&
    /minimax/i.test(params.vaeName) &&
    map.vae &&
    graph[map.vae]?.class_type === "VAELoader"
  ) {
    setNodeInput(graph, map.vae, "vae_name", params.vaeName);
  }
  if (preset === "minimax-h3-i2v") {
    const loadImageId = map.loadImage;
    if (params.inputImage && loadImageId && graph[loadImageId]) {
      setNodeInput(graph, loadImageId, "image", params.inputImage);
      setNodeInput(graph, genId, "first_frame", [loadImageId, 0]);
    }
  }
}

function applyReference(
  graph: WorkflowGraph,
  map: Record<string, string>,
  params: ComfyWorkflowParams,
  preset: string,
): void {
  if (isFaceSwapPreset(preset)) {
    applyFaceSwap(graph, map, params, preset);
    return;
  }
  if (isMinimaxH3Preset(preset)) return;
  if (preset === "wan-video-i2v" || preset === "wan-video-22-i2v") {
    applyWanI2vReference(graph, map, params.inputImage);
    return;
  }
  if (map.vaeEncode && graph[map.vaeEncode]) {
    applyVaeEncodeReference(graph, map, params.inputImage);
    return;
  }
  const promptClass = map.prompt ? graph[map.prompt]?.class_type : undefined;
  if (promptClass === "TextEncodeQwenImageEditPlus" || preset === "qwen-rapid-aio") {
    // Custom graphs mapped onto the qwen preset may use CLIPTextEncode — only
    // wire multi-image slots when the encode node actually accepts image1–3.
    if (promptClass === "TextEncodeQwenImageEditPlus") {
      applyQwenReference(graph, map, params);
      return;
    }
    if (params.inputImage && map.loadImage && graph[map.loadImage]) {
      setNodeInput(graph, map.loadImage, "image", params.inputImage);
    }
  }
}

function applyWanModels(graph: WorkflowGraph, map: Record<string, string>, params: ComfyWorkflowParams): void {
  if (params.wanHighUnet && map.unetHigh && graph[map.unetHigh]?.class_type === "UNETLoader") {
    setNodeInput(graph, map.unetHigh, "unet_name", params.wanHighUnet);
  }
  if (params.wanLowUnet && map.unetLow && graph[map.unetLow]?.class_type === "UNETLoader") {
    setNodeInput(graph, map.unetLow, "unet_name", params.wanLowUnet);
  }
  const unetName =
    params.inputImage && params.referenceCheckpoint
      ? params.referenceCheckpoint
      : params.checkpoint;
  if (unetName && map.unet && graph[map.unet]?.class_type === "UNETLoader") {
    setNodeInput(graph, map.unet, "unet_name", unetName);
  }
  if (params.clipName && map.clip && graph[map.clip]?.class_type === "CLIPLoader") {
    setNodeInput(graph, map.clip, "clip_name", params.clipName);
  }
  if (params.vaeName && map.vae && graph[map.vae]?.class_type === "VAELoader") {
    setNodeInput(graph, map.vae, "vae_name", params.vaeName);
  }
  if (params.clipVisionName && map.clipVision && graph[map.clipVision]?.class_type === "CLIPVisionLoader") {
    setNodeInput(graph, map.clipVision, "clip_name", params.clipVisionName);
  }
}

function applyCheckpoints(
  graph: WorkflowGraph,
  map: Record<string, string>,
  params: ComfyWorkflowParams,
  preset: string,
): void {
  if (isWan(preset)) {
    applyWanModels(graph, map, params);
    if (isWan22(preset)) {
      // Quality path: feed experts straight into sampling; drop LoRA nodes if present.
      if (map.modelSamplingHigh && map.unetHigh && graph[map.modelSamplingHigh]) {
        setNodeInput(graph, map.modelSamplingHigh, "model", [map.unetHigh, 0]);
      }
      if (map.modelSamplingLow && map.unetLow && graph[map.modelSamplingLow]) {
        setNodeInput(graph, map.modelSamplingLow, "model", [map.unetLow, 0]);
      }
      removeNode(graph, map.loraHigh);
      removeNode(graph, map.loraLow);
      for (const key of ["samplerHigh", "samplerLow"] as const) {
        const nodeId = map[key];
        if (!nodeId || graph[nodeId]?.class_type !== "KSamplerAdvanced") continue;
        setNodeInput(graph, nodeId, "noise_seed", params.seed);
        setNodeInput(graph, nodeId, "steps", 20);
        setNodeInput(graph, nodeId, "cfg", 3.5);
        setNodeInput(graph, nodeId, "sampler_name", "euler");
        setNodeInput(graph, nodeId, "scheduler", "simple");
      }
    }
    return;
  }
  if (params.checkpoint) {
    if (map.checkpoint && graph[map.checkpoint]?.class_type === "CheckpointLoaderSimple") {
      setNodeInput(graph, map.checkpoint, "ckpt_name", params.checkpoint);
    }
    if (map.unet && graph[map.unet]?.class_type === "UNETLoader") {
      setNodeInput(graph, map.unet, "unet_name", params.checkpoint);
    }
  }
}

function applyVideoDuration(graph: WorkflowGraph, map: Record<string, string>, params: ComfyWorkflowParams): void {
  const durationSec = clampVideoDurationSec(params.durationSeconds);
  const length = wanLengthFromDurationSec(durationSec);
  for (const nodeId of [map.latent, map.wanImageToVideo].filter(Boolean)) {
    const node = nodeId ? graph[nodeId] : undefined;
    if (!node) continue;
    if (
      node.class_type === "EmptyHunyuanLatentVideo" ||
      node.class_type === "WanImageToVideo" ||
      node.class_type === "EmptyLatentImage" ||
      node.class_type === "EmptySD3LatentImage"
    ) {
      setNodeInput(graph, nodeId, "length", length);
    }
  }
  if (map.wanImageToVideo && graph[map.wanImageToVideo]) {
    setNodeInput(graph, map.wanImageToVideo, "width", params.width);
    setNodeInput(graph, map.wanImageToVideo, "height", params.height);
  }
  for (const node of Object.values(graph)) {
    if (node.class_type === "VHS_VideoCombine") {
      node.inputs.frame_rate = WAN_VIDEO_FPS;
      if (node.inputs.pingpong === undefined) node.inputs.pingpong = false;
      if (node.inputs.save_output === undefined) node.inputs.save_output = true;
    }
    if (node.class_type === "CreateVideo") node.inputs.fps = WAN_VIDEO_FPS;
  }
}

export function buildComfyWorkflow(
  presetId: ComfyWorkflowPresetId,
  params: ComfyWorkflowParams,
  options?: {
    customWorkflowPath?: string;
    nodeMapping?: Record<string, string>;
  },
): WorkflowGraph {
  const preset = effectivePreset(presetId, params);
  const graph = options?.customWorkflowPath
    ? loadJsonWorkflow(options.customWorkflowPath)
    : loadBundledWorkflow(preset);
  const map = mergeNodeMapping(preset, options?.nodeMapping);

  if (isFaceSwapPreset(preset)) {
    applyFaceSwap(graph, map, params, preset);
    return graph;
  }

  if (isMinimaxH3Preset(preset)) {
    applyMinimaxH3(graph, map, params, preset);
    return graph;
  }

  setPromptText(graph, map.prompt, params.prompt);
  if (!(isWan22(preset) && !params.negativePrompt.trim())) {
    setPromptText(graph, map.negative, params.negativePrompt);
  }

  if (map.sampler && graph[map.sampler]?.class_type === "KSampler") {
    setNodeInput(graph, map.sampler, "seed", params.seed);
    if (params.denoise != null) setNodeInput(graph, map.sampler, "denoise", params.denoise);
  }

  if (map.latent) {
    const latentNode = graph[map.latent];
    if (
      latentNode?.class_type === "EmptyLatentImage" ||
      latentNode?.class_type === "EmptySD3LatentImage" ||
      latentNode?.class_type === "EmptyHunyuanLatentVideo" ||
      latentNode?.class_type === "WanImageToVideo"
    ) {
      setNodeInput(graph, map.latent, "width", params.width);
      setNodeInput(graph, map.latent, "height", params.height);
    }
  }

  applyCheckpoints(graph, map, params, preset);
  stripExtraRefNodes(graph, map, preset);
  applyReference(graph, map, params, preset);
  if (isWan(preset)) applyVideoDuration(graph, map, params);

  return graph;
}

export { buildEnhancePrompt } from "@mediamaster/shared";
