/** Bundled ComfyUI workflow preset ids (imported from MediaManager graphs). */
export type ComfyWorkflowPresetId =
  | "flux-txt2img"
  | "qwen-rapid-aio"
  | "sdxl-img2img"
  | "wan-video"
  | "minimax-h3"
  | "face-swap-image"
  | "face-swap-video";

export const COMFY_WORKFLOW_PRESETS: Array<{
  id: ComfyWorkflowPresetId;
  label: string;
  modality: "image" | "video";
}> = [
  { id: "qwen-rapid-aio", label: "Qwen (text or image edit)", modality: "image" },
  { id: "flux-txt2img", label: "Flux (text or image-to-image)", modality: "image" },
  { id: "sdxl-img2img", label: "SDXL (text or image-to-image)", modality: "image" },
  { id: "minimax-h3", label: "MiniMax H3 (local text or image-to-video)", modality: "video" },
  { id: "wan-video", label: "Wan video (local text or image-to-video)", modality: "video" },
];

/** Presets used by enhance / swap jobs (not listed in the Generate workflow dropdown). */
export const COMFY_INTERNAL_PRESETS: Array<{
  id: ComfyWorkflowPresetId;
  label: string;
  modality: "image" | "video";
}> = [
  { id: "face-swap-image", label: "Face swap (image)", modality: "image" },
  { id: "face-swap-video", label: "Face swap (video)", modality: "video" },
];
