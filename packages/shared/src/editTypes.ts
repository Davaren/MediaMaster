/** Non-destructive layered edit document (spec §9). Version 1 stays compatible. */

export type CropAspect = "free" | "1:1" | "4:3" | "16:9" | "3:2";

export type EditToolId =
  | "move"
  | "rect"
  | "ellipse"
  | "lasso"
  | "wand"
  | "pencil"
  | "brush"
  | "eraser"
  | "bucket"
  | "gradient"
  | "clone"
  | "recolor"
  | "picker"
  | "shape-rect"
  | "shape-ellipse"
  | "shape-line"
  | "shape-freeform"
  | "text"
  | "crop";

export type AdjustmentId =
  | "brightness"
  | "contrast"
  | "hue"
  | "saturation"
  | "levels"
  | "curves"
  | "autoLevel"
  | "bw"
  | "sepia"
  | "invert"
  | "posterize";

export type EffectId =
  | "blurGaussian"
  | "blurBox"
  | "blurMotion"
  | "blurRadial"
  | "blurZoom"
  | "sharpen"
  | "unsharp"
  | "noise"
  | "median"
  | "pixelate"
  | "twist"
  | "bulge"
  | "frosted"
  | "edge"
  | "emboss"
  | "outline"
  | "oil"
  | "glow"
  | "vignette"
  | "redeye"
  | "softPortrait";

export type EditLayer =
  | {
      id: string;
      type: "raster";
      visible: boolean;
      opacity: number;
      blend: "normal" | "multiply" | "screen" | "overlay";
      /** PNG data URL or empty for adjustment-only stacks */
      dataUrl?: string;
    }
  | {
      id: string;
      type: "adjustment";
      visible: boolean;
      opacity: number;
      adjustment: AdjustmentId;
      amount: number;
      params?: Record<string, number>;
    }
  | {
      id: string;
      type: "effect";
      visible: boolean;
      opacity: number;
      effect: EffectId;
      amount: number;
      params?: Record<string, number>;
    }
  | {
      id: string;
      type: "shape";
      visible: boolean;
      opacity: number;
      shape: "rect" | "ellipse" | "line" | "freeform" | "text";
      stroke: string;
      fill: string;
      points: Array<{ x: number; y: number }>;
      text?: string;
    };

export type EditDocument = {
  version: 1 | 2;
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  straightenDeg: number;
  crop: { x: number; y: number; width: number; height: number } | null;
  cropAspect: CropAspect;
  canvasWidth: number | null;
  canvasHeight: number | null;
  resizeWidth: number | null;
  resizeHeight: number | null;
  /** v1 flat adjustments kept for compatibility */
  adjustments: {
    brightness: number;
    contrast: number;
    saturation: number;
    hue: number;
  };
  layers: EditLayer[];
  history: EditDocumentSnapshot[];
  historyIndex: number;
  activeTool: EditToolId;
};

export type EditDocumentSnapshot = Omit<EditDocument, "history" | "historyIndex">;

export function emptyEditDocument(): EditDocument {
  return {
    version: 2,
    rotate: 0,
    flipH: false,
    flipV: false,
    straightenDeg: 0,
    crop: null,
    cropAspect: "free",
    canvasWidth: null,
    canvasHeight: null,
    resizeWidth: null,
    resizeHeight: null,
    adjustments: { brightness: 0, contrast: 0, saturation: 0, hue: 0 },
    layers: [],
    history: [],
    historyIndex: -1,
    activeTool: "move",
  };
}

export function normalizeEditDocument(raw: unknown): EditDocument {
  const base = emptyEditDocument();
  if (!raw || typeof raw !== "object") return base;
  const doc = raw as Partial<EditDocument>;
  return {
    ...base,
    ...doc,
    adjustments: {
      brightness: doc.adjustments?.brightness ?? 0,
      contrast: doc.adjustments?.contrast ?? 0,
      saturation: doc.adjustments?.saturation ?? 0,
      hue: doc.adjustments?.hue ?? 0,
    },
    layers: Array.isArray(doc.layers) ? doc.layers : [],
    history: Array.isArray(doc.history) ? doc.history : [],
    historyIndex: typeof doc.historyIndex === "number" ? doc.historyIndex : -1,
    cropAspect: doc.cropAspect ?? "free",
    version: doc.version === 1 ? 1 : 2,
  };
}

export function editHasChanges(doc: EditDocument): boolean {
  const e = emptyEditDocument();
  return (
    doc.rotate !== e.rotate ||
    doc.flipH !== e.flipH ||
    doc.flipV !== e.flipV ||
    doc.straightenDeg !== e.straightenDeg ||
    !!doc.crop ||
    doc.adjustments.brightness !== 0 ||
    doc.adjustments.contrast !== 0 ||
    doc.adjustments.saturation !== 0 ||
    doc.adjustments.hue !== 0 ||
    doc.layers.length > 0 ||
    doc.resizeWidth != null ||
    doc.resizeHeight != null ||
    doc.canvasWidth != null ||
    doc.canvasHeight != null
  );
}

export function pushEditHistory(doc: EditDocument): EditDocument {
  const { history: _h, historyIndex: _i, ...snap } = doc;
  const truncated = doc.history.slice(0, doc.historyIndex + 1);
  truncated.push(structuredClone(snap));
  if (truncated.length > 50) truncated.shift();
  return { ...doc, history: truncated, historyIndex: truncated.length - 1 };
}

export function undoEdit(doc: EditDocument): EditDocument {
  if (doc.historyIndex <= 0) return doc;
  const idx = doc.historyIndex - 1;
  const snap = doc.history[idx];
  if (!snap) return doc;
  return { ...normalizeEditDocument(snap), history: doc.history, historyIndex: idx };
}

export function redoEdit(doc: EditDocument): EditDocument {
  if (doc.historyIndex >= doc.history.length - 1) return doc;
  const idx = doc.historyIndex + 1;
  const snap = doc.history[idx];
  if (!snap) return doc;
  return { ...normalizeEditDocument(snap), history: doc.history, historyIndex: idx };
}

export type ExportMode = "overwrite" | "alongside" | "download";

/** Mobile companion editor surface (spec §9 / §20). */
export const MOBILE_EDITOR_TOOLS: EditToolId[] = ["crop", "move"];
export const MOBILE_ADJUSTMENTS: AdjustmentId[] = ["brightness", "contrast", "saturation"];

export const SELECTION_TOOLS: EditToolId[] = ["move", "rect", "ellipse", "lasso", "wand", "picker"];
export const PAINT_TOOLS: EditToolId[] = ["pencil", "brush", "eraser", "bucket", "gradient", "clone", "recolor"];
export const SHAPE_TOOLS: EditToolId[] = [
  "shape-rect",
  "shape-ellipse",
  "shape-line",
  "shape-freeform",
  "text",
];
export const CROP_ASPECTS: CropAspect[] = ["free", "1:1", "4:3", "16:9", "3:2"];

export const ALL_ADJUSTMENTS: AdjustmentId[] = [
  "brightness",
  "contrast",
  "hue",
  "saturation",
  "levels",
  "curves",
  "autoLevel",
  "bw",
  "sepia",
  "invert",
  "posterize",
];

export const ALL_EFFECTS: EffectId[] = [
  "blurGaussian",
  "blurBox",
  "blurMotion",
  "blurRadial",
  "blurZoom",
  "sharpen",
  "unsharp",
  "noise",
  "median",
  "pixelate",
  "twist",
  "bulge",
  "frosted",
  "edge",
  "emboss",
  "outline",
  "oil",
  "glow",
  "vignette",
  "redeye",
  "softPortrait",
];

export function cropAspectRatio(aspect: CropAspect): number | null {
  switch (aspect) {
    case "1:1":
      return 1;
    case "4:3":
      return 4 / 3;
    case "16:9":
      return 16 / 9;
    case "3:2":
      return 3 / 2;
    default:
      return null;
  }
}
