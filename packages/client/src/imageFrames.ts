export type AssistantImageFrame =
  | { id: string; kind: "library"; mediaId: string }
  | { id: string; kind: "generated"; url: string };

export type ImageFramesState = {
  frames: AssistantImageFrame[];
  focusedFrameId: string | null;
};

export function libraryFrameId(mediaId: string): string {
  return `library:${mediaId}`;
}

let generatedSeq = 0;

export function nextGeneratedFrameId(): string {
  generatedSeq += 1;
  return `generated:${generatedSeq}`;
}

export function focusedImageFrame(state: ImageFramesState): AssistantImageFrame | null {
  if (!state.focusedFrameId) return null;
  return state.frames.find((frame) => frame.id === state.focusedFrameId) ?? null;
}

/** Keep library thumbs in sync with Browse; preserve generated thumbs and focus rules. */
export function reconcileImageFrames(
  current: ImageFramesState,
  selectedIds: string[],
): ImageFramesState {
  const generated = current.frames.filter((frame): frame is Extract<AssistantImageFrame, { kind: "generated" }> => {
    return frame.kind === "generated";
  });
  const library: AssistantImageFrame[] = selectedIds.map((mediaId) => ({
    id: libraryFrameId(mediaId),
    kind: "library",
    mediaId,
  }));
  const frames = [...library, ...generated];
  const wasEmpty = current.frames.length === 0;

  const focusedStillExists =
    Boolean(current.focusedFrameId) && frames.some((frame) => frame.id === current.focusedFrameId);

  if (focusedStillExists) {
    return { frames, focusedFrameId: current.focusedFrameId };
  }

  if (wasEmpty && library.length) {
    return { frames, focusedFrameId: library[library.length - 1]!.id };
  }

  if (library.length) {
    return { frames, focusedFrameId: library[library.length - 1]!.id };
  }
  if (generated.length) {
    return { frames, focusedFrameId: generated[generated.length - 1]!.id };
  }
  return { frames, focusedFrameId: null };
}

export function isImagePreviewUrl(url: string): boolean {
  const lower = url.toLowerCase();
  if (lower.startsWith("data:video")) return false;
  if (lower.includes("video/")) return false;
  return true;
}

/** Append a finished image preview and make it the prompt target. Dedupes by URL. */
export function appendGeneratedFrame(current: ImageFramesState, url: string): ImageFramesState {
  const trimmed = url.trim();
  if (!trimmed || !isImagePreviewUrl(trimmed)) return current;
  const existing = current.frames.find(
    (frame) => frame.kind === "generated" && frame.url === trimmed,
  );
  if (existing) {
    return { frames: current.frames, focusedFrameId: existing.id };
  }
  const id = nextGeneratedFrameId();
  return {
    frames: [...current.frames, { id, kind: "generated", url: trimmed }],
    focusedFrameId: id,
  };
}

export function focusImageFrameInState(
  current: ImageFramesState,
  frameId: string,
): ImageFramesState {
  if (!current.frames.some((frame) => frame.id === frameId)) return current;
  return { ...current, focusedFrameId: frameId };
}

/** Drop one filmstrip frame. Library removals rebuild from remaining selection; generated are dropped in place. */
export function removeImageFrameFromState(
  current: ImageFramesState,
  frameId: string,
): ImageFramesState {
  const frame = current.frames.find((entry) => entry.id === frameId);
  if (!frame) return current;
  if (frame.kind === "library") {
    const nextIds = current.frames
      .filter(
        (entry): entry is Extract<AssistantImageFrame, { kind: "library" }> =>
          entry.kind === "library" && entry.mediaId !== frame.mediaId,
      )
      .map((entry) => entry.mediaId);
    return reconcileImageFrames(current, nextIds);
  }
  const frames = current.frames.filter((entry) => entry.id !== frameId);
  const focusedStillExists =
    Boolean(current.focusedFrameId) && frames.some((entry) => entry.id === current.focusedFrameId);
  if (focusedStillExists) {
    return { frames, focusedFrameId: current.focusedFrameId };
  }
  if (frames.length) {
    return { frames, focusedFrameId: frames[frames.length - 1]!.id };
  }
  return { frames, focusedFrameId: null };
}

export function libraryMediaIds(state: ImageFramesState): string[] {
  return state.frames
    .filter((frame): frame is Extract<AssistantImageFrame, { kind: "library" }> => frame.kind === "library")
    .map((frame) => frame.mediaId);
}
