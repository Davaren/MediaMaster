import type { AssistantImageFrame } from "./imageFrames";
import { isImagePreviewUrl } from "./imageFrames";

export type { AssistantImageFrame };
export { isImagePreviewUrl };

export type ResolveGenerationReferenceOpts = {
  focusedFrame: AssistantImageFrame | null;
  useSelected?: boolean;
  useLastGenerated?: boolean;
};

export type ResolveGenerationReferenceResult = {
  referenceImageDataUrl?: string;
  referenceIds?: string[];
  error?: string;
};

/** Pick Comfy/reference inputs from the focused filmstrip frame. */
export function resolveGenerationReference(
  opts: ResolveGenerationReferenceOpts,
): ResolveGenerationReferenceResult {
  const needsReference = Boolean(opts.useSelected || opts.useLastGenerated);
  if (!needsReference) return {};

  const frame = opts.focusedFrame;
  if (!frame) {
    if (opts.useLastGenerated) {
      return { error: "Generate an image first, then ask to animate it." };
    }
    return { error: "Select or generate an image first, then ask again." };
  }

  if (frame.kind === "generated") {
    const url = frame.url.trim();
    if (!url) {
      return { error: "Select or generate an image first, then ask again." };
    }
    return { referenceImageDataUrl: url };
  }

  return { referenceIds: [frame.mediaId] };
}
