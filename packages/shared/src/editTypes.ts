export type EditDocument = {
  version: 1;
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  straightenDeg: number;
  crop: { x: number; y: number; width: number; height: number } | null;
  adjustments: {
    brightness: number;
    contrast: number;
    saturation: number;
  };
};

export function emptyEditDocument(): EditDocument {
  return {
    version: 1,
    rotate: 0,
    flipH: false,
    flipV: false,
    straightenDeg: 0,
    crop: null,
    adjustments: { brightness: 0, contrast: 0, saturation: 0 },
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
    doc.adjustments.saturation !== 0
  );
}

export type ExportMode = "overwrite" | "alongside" | "download";
