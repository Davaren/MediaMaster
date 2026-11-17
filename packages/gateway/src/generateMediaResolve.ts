import { buildEnhancePrompt, enhanceOutputSize } from "@mediamaster/shared";
import type { WorkerClient } from "./workers.js";

export type EnhanceSourceInput = {
  fileId?: string;
  instruction?: string;
  faceId?: string;
};

async function loadOriginalBase64(
  workers: WorkerClient,
  profileId: string,
  catalogIds: string[],
  fileId: string,
): Promise<{ base64: string; width?: number; height?: number; kind?: string; name?: string } | null> {
  for (const catalogId of catalogIds) {
    const detail = await workers.catalogue(
      `/items/${fileId}/detail?catalogId=${encodeURIComponent(catalogId)}&profileId=${encodeURIComponent(profileId)}&restriction=allow_nsfw`,
    );
    let width: number | undefined;
    let height: number | undefined;
    let kind: string | undefined;
    let name: string | undefined;
    if (detail.ok) {
      const json = (await detail.json()) as {
        width?: number | null;
        height?: number | null;
        kind?: string;
        name?: string;
      };
      width = json.width ?? undefined;
      height = json.height ?? undefined;
      kind = json.kind;
      name = json.name;
    } else {
      await detail.body?.cancel().catch(() => undefined);
    }
    const upstream = await workers.catalogue(
      `/media/${fileId}?catalogId=${encodeURIComponent(catalogId)}&variant=original&profileId=${encodeURIComponent(profileId)}`,
    );
    if (upstream.status === 404) {
      await upstream.body?.cancel().catch(() => undefined);
      continue;
    }
    if (!upstream.ok) continue;
    const buf = Buffer.from(await upstream.arrayBuffer());
    return { base64: buf.toString("base64"), width, height, kind, name };
  }
  return null;
}

async function loadFaceCropBase64(
  workers: WorkerClient,
  profileId: string,
  faceId: string,
): Promise<string | null> {
  const upstream = await workers.catalogue(
    `/faces/${faceId}/crop?profileId=${encodeURIComponent(profileId)}`,
  );
  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => undefined);
    return null;
  }
  const buf = Buffer.from(await upstream.arrayBuffer());
  return buf.toString("base64");
}

export async function resolveEnhanceOrSwapPayload(opts: {
  workers: WorkerClient;
  profileId: string;
  catalogIds: string[];
  action: "enhance" | "swap";
  primaryFileId?: string;
  sources?: EnhanceSourceInput[];
  faceFileId?: string;
  faceId?: string;
  prompt?: string;
  mode?: "image" | "video";
}): Promise<
  | {
      ok: true;
      mode: "image" | "video";
      prompt: string;
      size?: string;
      workflowPreset: string;
      omitCheckpoint: true;
      customWorkflowPath?: undefined;
      editReferenceImagesBase64?: Array<string | undefined>;
      faceSwapTargetBase64?: string;
      faceSwapTargetName?: string;
      faceSwapSourceBase64?: string;
      faceSwapSourceName?: string;
    }
  | { ok: false; message: string }
> {
  const primaryId = opts.primaryFileId?.trim();
  if (!primaryId) return { ok: false, message: "A primary photo or video is required." };

  if (opts.action === "enhance") {
    const primary = await loadOriginalBase64(opts.workers, opts.profileId, opts.catalogIds, primaryId);
    if (!primary) return { ok: false, message: "Could not load the primary photo." };
    const sources = (opts.sources || [])
      .filter((s) => s.fileId?.trim() && s.instruction?.trim())
      .slice(0, 2);
    const editSlots: Array<string | undefined> = [primary.base64];
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i]!;
      const loaded = await loadOriginalBase64(
        opts.workers,
        opts.profileId,
        opts.catalogIds,
        src.fileId!.trim(),
      );
      if (!loaded) return { ok: false, message: `Could not load source photo ${i + 1}.` };
      editSlots.push(loaded.base64);
    }
    return {
      ok: true,
      mode: "image",
      prompt: buildEnhancePrompt(opts.prompt, sources),
      size: enhanceOutputSize(primary.width, primary.height),
      workflowPreset: "qwen-rapid-aio",
      omitCheckpoint: true,
      customWorkflowPath: undefined,
      editReferenceImagesBase64: editSlots,
    };
  }

  const faceFileId = opts.faceFileId?.trim();
  if (!faceFileId) return { ok: false, message: "A face reference photo is required for swap." };

  const target = await loadOriginalBase64(opts.workers, opts.profileId, opts.catalogIds, primaryId);
  if (!target) return { ok: false, message: "Could not load the swap target." };

  let faceBase64: string | null = null;
  if (opts.faceId?.trim()) {
    faceBase64 = await loadFaceCropBase64(opts.workers, opts.profileId, opts.faceId.trim());
  }
  if (!faceBase64) {
    const facePhoto = await loadOriginalBase64(opts.workers, opts.profileId, opts.catalogIds, faceFileId);
    if (!facePhoto) return { ok: false, message: "Could not load the face reference photo." };
    faceBase64 = facePhoto.base64;
  }

  const isVideo = target.kind === "video" || opts.mode === "video";
  const ext = isVideo
    ? target.name?.match(/\.(mp4|mov|webm|mkv)$/i)?.[0] || ".mp4"
    : ".png";
  return {
    ok: true,
    mode: isVideo ? "video" : "image",
    prompt: opts.prompt?.trim() || "Face swap",
    size: isVideo ? undefined : enhanceOutputSize(target.width, target.height),
    workflowPreset: isVideo ? "face-swap-video" : "face-swap-image",
    omitCheckpoint: true,
    customWorkflowPath: undefined,
    faceSwapTargetBase64: target.base64,
    faceSwapTargetName: `mm-swap-target-${Date.now()}${ext}`,
    faceSwapSourceBase64: faceBase64,
    faceSwapSourceName: `mm-swap-face-${Date.now()}.jpg`,
  };
}
