import {
  DEFAULT_ASSISTANT_CAPABILITIES,
  formatAssistantContext,
  newId,
  type AssistantCapabilities,
  type AssistantChatContext,
  type AssistantChatResponse,
  type TaskProgress,
} from "@mediamaster/shared";
import { routeAssistant } from "./assistantIntent.js";
import {
  buildAssistantTools,
  fallbackSelectedMediaGeneration,
  isAssistantJobTool,
  isAssistantLookupTool,
  isUncertainOrRejectingAssistantReply,
  mapAssistantToolCall,
} from "./assistantTools.js";
import { isEnhancedReady } from "./auraFaceDownload.js";
import { isEssentialReady } from "./essentialModelDownload.js";
import type { EnhancedSession } from "./enhancedFaces.js";
import { completeChat, type ChatMessage } from "./localLlm.js";
import { decodeDataUrl } from "./comfy/client.js";
import { isNsfwModelPresent } from "./nsfwModelDownload.js";
import { generateImage, generateVideo } from "./providers.js";

export type AiEventListener = (event: {
  type: "task.progress" | "task.finished";
  task: TaskProgress & { previewUrl?: string };
}) => void;

type Job = {
  task: TaskProgress & { previewUrl?: string };
  cancel: boolean;
  timer?: NodeJS.Timeout;
  payload?: Record<string, unknown>;
};

const LIKENESS = {
  strict: { cluster: 0.62, match: 0.55, margin: 0.18 },
  balanced: { cluster: 0.55, match: 0.48, margin: 0.12 },
  lenient: { cluster: 0.48, match: 0.38, margin: 0.06 },
} as const;

export type AnalyzeOptions = {
  profileId: string;
  catalogId?: string;
  fileIds?: string[];
  steps?: { faces?: boolean; embeddings?: boolean; tags?: boolean; captions?: boolean };
  nsfw?: boolean;
  nsfwThreshold?: number;
  force?: boolean;
  faceTier?: "essential" | "enhanced" | "cloud";
  cloudFaceProvider?: "ollama" | "aws-rekognition" | "azure-face";
  cloudFaceEndpoint?: { url: string; apiKey?: string; model?: string };
  cloudFaceAws?: { region: string; accessKeyId: string; secretAccessKey: string };
  cloudFaceAzure?: { endpoint: string; key: string };
  videoFaceMode?: "off" | "poster" | "multi-sample";
  /** openai | ollama | none — none skips vision even if a URL is present */
  captionProvider?: "openai" | "ollama" | "none";
  captionEndpoint?: { url: string; apiKey?: string; model?: string; prompt?: string };
  minSceneTagConfidence?: number;
  likenessPreset?: keyof typeof LIKENESS | "custom";
  autoAssignFaces?: boolean;
  autoAssignPreview?: boolean;
  skipCluster?: boolean;
};

export type GenerateOptions = {
  profileId: string;
  mode: "image" | "video";
  prompt: string;
  negativePrompt?: string;
  size?: string;
  seed?: number;
  referenceIds?: string[];
  provider?: "comfyui" | "openai" | "xai";
  endpoint?: string;
  model?: string;
  checkpoint?: string;
  referenceCheckpoint?: string;
  apiKey?: string;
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
  /** data: URL or raw base64 of a reference / last-generated image */
  referenceImageDataUrl?: string;
  referenceImageBase64?: string;
  referenceImageName?: string;
  useLastGenerated?: boolean;
  action?: "enhance" | "swap";
  /** Base64 images for Qwen slots (primary + up to 2 sources). */
  editReferenceImagesBase64?: Array<string | undefined>;
  faceSwapTargetBase64?: string;
  faceSwapTargetName?: string;
  faceSwapSourceBase64?: string;
  faceSwapSourceName?: string;
  omitCheckpoint?: boolean;
};

const FINISHED_JOB_TTL_MS = 120_000;

export class AiQueue {
  private jobs = new Map<string, Job>();
  private pendingConfirms = new Map<string, { label: string; action: string }>();
  private finishedTimers = new Map<string, NodeJS.Timeout>();
  onEvent: AiEventListener = () => undefined;

  /** Emit finished and keep the task listable briefly so clients can poll the final state. */
  private finishJob(id: string, task: TaskProgress & { previewUrl?: string }): void {
    const j = this.jobs.get(id);
    if (j) j.task = task;
    this.emit("task.finished", task);
    const prev = this.finishedTimers.get(id);
    if (prev) clearTimeout(prev);
    this.finishedTimers.set(
      id,
      setTimeout(() => {
        this.finishedTimers.delete(id);
        this.jobs.delete(id);
      }, FINISHED_JOB_TTL_MS),
    );
  }

  likenessPresets() {
    return LIKENESS;
  }

  startFixture(profileId: string, durationMs = 30_000): TaskProgress {
    return this.runTimed(profileId, "fixture_analyze", "analyzing", durationMs, [
      "loading models",
      "faces",
      "tags",
      "captions",
      "done",
    ]);
  }

  startAnalyze(opts: AnalyzeOptions): TaskProgress {
    const steps = opts.steps ?? { faces: true, embeddings: true, tags: true, captions: false };
    const id = newId();
    const task: TaskProgress = {
      id,
      profileId: opts.profileId,
      track: "ai",
      type: "analyze",
      state: "running",
      phase: "loading models",
      progress: 0.02,
      message: "loading models",
      cancelable: true,
    };
    const job: Job = {
      task,
      cancel: false,
      payload: { ...opts, steps } as unknown as Record<string, unknown>,
    };
    this.jobs.set(id, job);
    this.emit("task.progress", task);
    void this.runAnalyzeJob(id, { ...opts, steps }).catch((e) => {
      const j = this.jobs.get(id);
      if (!j) return;
      j.task = {
        ...j.task,
        state: "error",
        phase: "error",
        progress: 1,
        message: e instanceof Error ? e.message : "Analysis failed",
      };
      this.emit("task.finished", j.task);
      this.jobs.delete(id);
    });
    return task;
  }

  private catalogueBase(): { url: string; token: string } | null {
    const catalogueUrl = process.env.MEDIAMASTER_CATALOGUE_URL;
    if (!catalogueUrl) return null;
    return {
      url: catalogueUrl.replace(/\/$/, ""),
      token: process.env.MEDIAMASTER_INTERNAL_TOKEN || "",
    };
  }

  private async resolveAnalyzeMedia(
    catalogId: string,
    fileIds: string[],
  ): Promise<
    Record<string, { path: string | null; kind: string; duration: number | null }>
  > {
    const { extensionOf, kindFromExtension } = await import("@mediamaster/shared");
    const inferKind = (
      p: string | null,
      kind?: string,
      name?: string | null,
    ): string => {
      if (kind === "video" || kind === "photo" || kind === "audio") return kind;
      for (const candidate of [p, name]) {
        if (!candidate) continue;
        const inferred = kindFromExtension(extensionOf(candidate));
        if (inferred) return inferred;
      }
      return kind ?? "photo";
    };
    const cat = this.catalogueBase();
    if (!cat) return {};
    try {
      const r = await fetch(`${cat.url}/files/resolve-paths`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-internal-token": cat.token,
        },
        body: JSON.stringify({ catalogId, fileIds }),
      });
      if (!r.ok) return {};
      const body = (await r.json()) as {
        paths?: Record<string, string | null>;
        media?: Record<
          string,
          {
            path: string | null;
            kind: string;
            duration: number | null;
            name?: string | null;
          }
        >;
      };
      const out: Record<
        string,
        { path: string | null; kind: string; duration: number | null }
      > = {};
      if (body.media) {
        for (const [id, m] of Object.entries(body.media)) {
          out[id] = {
            path: m.path,
            kind: inferKind(m.path, m.kind, m.name),
            duration: m.duration ?? null,
          };
        }
        return out;
      }
      for (const [id, p] of Object.entries(body.paths ?? {})) {
        out[id] = { path: p, kind: inferKind(p), duration: null };
      }
      return out;
    } catch {
      return {};
    }
  }

  private async listPhotosForScan(
    catalogId: string,
    force: boolean,
    includeVideos = false,
  ): Promise<string[]> {
    const cat = this.catalogueBase();
    if (!cat) return [];
    try {
      const r = await fetch(`${cat.url}/files/list-photos`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-internal-token": cat.token,
        },
        body: JSON.stringify({ catalogId, force, includeVideos }),
      });
      if (!r.ok) return [];
      const body = (await r.json()) as { fileIds?: string[] };
      return body.fileIds ?? [];
    } catch {
      return [];
    }
  }

  private async callCluster(
    profileId: string,
    opts: {
      catalogId?: string;
      preset?: keyof typeof LIKENESS | "custom";
      previewOnly?: boolean;
      autoAssign?: boolean;
    },
  ): Promise<{
    suggested?: number;
    created?: number;
    uncertain?: number;
    assigned?: number;
    wouldAssign?: number;
    wouldCreate?: number;
  } | null> {
    const cat = this.catalogueBase();
    if (!cat) return null;
    const preset = opts.preset === "custom" || !opts.preset ? "balanced" : opts.preset;
    try {
      const r = await fetch(`${cat.url}/faces/cluster`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-internal-token": cat.token,
        },
        body: JSON.stringify({
          profileId,
          catalogId: opts.catalogId,
          preset,
          thresholds: LIKENESS[preset],
          previewOnly: !!opts.previewOnly,
          autoAssign: !!opts.autoAssign,
        }),
      });
      if (!r.ok) return null;
      const body = (await r.json()) as { result?: Record<string, number> };
      return body.result ?? null;
    } catch {
      return null;
    }
  }

  private async callAnalysisIngest(
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    const cat = this.catalogueBase();
    if (!cat) return false;
    try {
      const r = await fetch(`${cat.url}/analysis/ingest`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-internal-token": cat.token,
        },
        body: JSON.stringify(payload),
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  private async runNsfwOnnxPass(
    taskId: string,
    opts: AnalyzeOptions,
    fileIds: string[],
    modelsDir: string,
    update: (partial: Partial<TaskProgress>) => boolean,
    imagePathsByFile: Map<string, string[]>,
  ): Promise<{ scored: number; flagged: number; skipped?: string; failed: number }> {
    if (opts.nsfw === false) return { scored: 0, flagged: 0, failed: 0 };
    const { isNsfwModelPresent } = await import("./nsfwModelDownload.js");
    if (!isNsfwModelPresent(modelsDir)) {
      return { scored: 0, flagged: 0, skipped: "no_nsfw_model", failed: 0 };
    }
    const { scoreNsfwImage } = await import("./nsfw.js");
    const threshold = opts.nsfwThreshold ?? 0.7;
    let scored = 0;
    let flagged = 0;
    let failed = 0;
    for (let i = 0; i < fileIds.length; i++) {
      const j = this.jobs.get(taskId);
      if (!j || j.cancel) break;
      const fileId = fileIds[i]!;
      update({
        phase: "nsfw",
        progress: 0.5 + 0.05 * (i / Math.max(1, fileIds.length)),
        message: `NSFW ${i + 1}/${fileIds.length}`,
      });
      const paths = imagePathsByFile.get(fileId) ?? [];
      if (!paths.length) {
        failed += 1;
        continue;
      }
      let best: number | null = null;
      for (const abs of paths) {
        let score: number | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          score = await scoreNsfwImage(abs, modelsDir);
          if (score !== null) break;
        }
        if (score === null) continue;
        if (best === null || score > best) best = score;
      }
      if (best === null) {
        failed += 1;
        continue;
      }
      const flag = best >= threshold;
      const ok = await this.callAnalysisIngest({
        catalogId: opts.catalogId,
        profileId: opts.profileId,
        force: !!opts.force,
        fileId,
        nsfwScore: best,
        nsfwFlagged: flag,
        clearAutoNsfw: !flag || undefined,
        nsfwThreshold: threshold,
        nsfwMethod: "onnx",
      });
      if (!ok) {
        failed += 1;
        continue;
      }
      scored += 1;
      if (flag) flagged += 1;
    }
    return { scored, flagged, failed };
  }

  private async runVisionPass(
    taskId: string,
    opts: AnalyzeOptions,
    fileIds: string[],
    update: (partial: Partial<TaskProgress>) => boolean,
    optsExtra: { skipNsfwIngest?: boolean } = {},
    visionPathByFile: Map<string, string | null> = new Map(),
  ): Promise<{ captions: number; tags: number; skipped?: string; failed: number }> {
    const wantTags = !!opts.steps?.tags;
    const wantCaptions = !!opts.steps?.captions;
    const nsfwEnabled = opts.nsfw !== false && !optsExtra.skipNsfwIngest;
    if (!wantTags && !wantCaptions && !nsfwEnabled) {
      return { captions: 0, tags: 0, failed: 0 };
    }
    if (opts.captionProvider === "none") {
      return { captions: 0, tags: 0, skipped: "no_caption_provider", failed: 0 };
    }
    const endpoint = opts.captionEndpoint;
    if (!endpoint?.url?.trim()) {
      return { captions: 0, tags: 0, skipped: "no_caption_provider", failed: 0 };
    }
    const {
      describeImage,
      imageToJpegDataUri,
      sanitizeVisionTags,
      shouldFlagNsfw,
    } = await import("./vision.js");
    const minConf = opts.minSceneTagConfidence ?? 0.25;
    const threshold = opts.nsfwThreshold ?? 0.7;
    let captions = 0;
    let tags = 0;
    let failed = 0;

    for (let i = 0; i < fileIds.length; i++) {
      const j = this.jobs.get(taskId);
      if (!j || j.cancel) break;
      const fileId = fileIds[i]!;
      const phase = wantCaptions ? "captions" : "tags";
      update({
        phase,
        progress: 0.55 + 0.35 * (i / Math.max(1, fileIds.length)),
        message: `Vision ${i + 1}/${fileIds.length}`,
      });
      const abs = visionPathByFile.get(fileId) ?? null;
      if (!abs) {
        failed += 1;
        continue;
      }
      let result = null as Awaited<ReturnType<typeof describeImage>>;
      for (let attempt = 0; attempt < 2; attempt++) {
        const dataUri = await imageToJpegDataUri(abs);
        if (!dataUri) break;
        result = await describeImage({ endpoint, dataUri });
        if (result) break;
      }
      if (!result) {
        failed += 1;
        continue;
      }
      const cleanTags = sanitizeVisionTags(result.tags, result.nsfwReason, minConf);
      const flag =
        nsfwEnabled && shouldFlagNsfw(result.nsfwScore, result.nsfwReason, threshold);
      const clearAuto =
        nsfwEnabled &&
        !flag &&
        (result.nsfwReason === "swimwear" ||
          result.nsfwReason === "none" ||
          result.nsfwScore < threshold);
      const ok = await this.callAnalysisIngest({
        catalogId: opts.catalogId,
        profileId: opts.profileId,
        force: !!opts.force,
        writeCaption: wantCaptions,
        writeTags: wantTags,
        fileId,
        caption: wantCaptions ? result.caption : undefined,
        tags: wantTags
          ? cleanTags.map((t) => ({ tag: t.tag, confidence: t.confidence }))
          : undefined,
        nsfwScore: nsfwEnabled ? result.nsfwScore : undefined,
        nsfwReason: nsfwEnabled ? result.nsfwReason : undefined,
        nsfwFlagged: nsfwEnabled ? flag : undefined,
        clearAutoNsfw: clearAuto || undefined,
        nsfwThreshold: threshold,
      });
      if (!ok) {
        failed += 1;
        continue;
      }
      if (wantCaptions && result.caption) captions += 1;
      if (wantTags) tags += cleanTags.length;
    }
    return { captions, tags, failed };
  }

  private async runAnalyzeJob(taskId: string, opts: AnalyzeOptions): Promise<void> {
    const steps = opts.steps ?? { faces: true, embeddings: true, tags: true, captions: false };
    const doFaces = steps.faces !== false;
    const doVision = !!(steps.tags || steps.captions);
    const doNsfwOnnx = opts.nsfw !== false;
    const hasCaptionEndpoint =
      opts.captionProvider !== "none" && !!opts.captionEndpoint?.url?.trim();
    const {
      detectFacesForPhoto,
      embeddingToBase64,
      openFaceSession,
      resolveEssentialModels,
    } = await import("./faces.js");
    const modelsDir =
      process.env.MEDIAMASTER_MODELS_DIR ||
      `${process.env.LOCALAPPDATA || process.env.HOME || ""}/MediaMaster/models`;
    const cat = this.catalogueBase();
    const update = (partial: Partial<TaskProgress>) => {
      const j = this.jobs.get(taskId);
      if (!j || j.cancel) return false;
      j.task = { ...j.task, ...partial };
      this.emit("task.progress", j.task);
      return true;
    };

    if (!opts.catalogId || !cat) {
      const finished: TaskProgress = {
        id: taskId,
        profileId: opts.profileId,
        track: "ai",
        type: "analyze",
        state: "done",
        phase: "done",
        progress: 1,
        message: "No catalog mounted for analysis",
        cancelable: false,
      };
      const j = this.jobs.get(taskId);
      if (j) j.task = finished;
      this.emit("task.finished", finished);
      this.jobs.delete(taskId);
      return;
    }

    const videoFaceMode = opts.videoFaceMode ?? "poster";
    const includeVideos = videoFaceMode !== "off";
    let fileIds = opts.fileIds?.length
      ? opts.fileIds
      : await this.listPhotosForScan(opts.catalogId, !!opts.force, includeVideos);
    if (!fileIds.length && opts.fileIds?.length) fileIds = opts.fileIds;

    const { extractVideoAnalyzeFrames } = await import("./videoFrames.js");

    const detectPathsByFile = new Map<string, string[]>();
    const visionPathByFile = new Map<string, string | null>();
    const frameCleanups: Array<() => void> = [];
    const mediaMeta = await this.resolveAnalyzeMedia(opts.catalogId, fileIds);
    if (!includeVideos) {
      fileIds = fileIds.filter((id) => mediaMeta[id]?.kind !== "video");
    }
    for (const fileId of fileIds) {
      const meta = mediaMeta[fileId];
      if (!meta?.path) {
        detectPathsByFile.set(fileId, []);
        visionPathByFile.set(fileId, null);
        continue;
      }
      if (meta.kind === "video") {
        const frames = await extractVideoAnalyzeFrames(
          meta.path,
          videoFaceMode,
          meta.duration,
        );
        frameCleanups.push(frames.cleanup);
        if (!frames.jpegPaths.length) {
          console.warn(
            `[ai] video frame extract failed for ${fileId} mode=${videoFaceMode} path=${meta.path}`,
          );
        }
        detectPathsByFile.set(fileId, frames.jpegPaths);
        visionPathByFile.set(fileId, frames.visionJpegPath);
      } else {
        detectPathsByFile.set(fileId, [meta.path]);
        visionPathByFile.set(fileId, meta.path);
      }
    }
    const cleanupFrames = () => {
      for (const c of frameCleanups) {
        try {
          c();
        } catch {
          /* ignore */
        }
      }
      frameCleanups.length = 0;
    };

    let ingested = 0;
    let onnxFaces = 0;
    let stubFaces = 0;
    let hasModels = false;
    let session = null as Awaited<ReturnType<typeof openFaceSession>>;
    let enhancedSession: EnhancedSession | null = null;

    try {
    if (doFaces) {
      const tier = opts.faceTier ?? "essential";
      const {
        resolveEnhancedModels,
        modelsPresent: modelsPresentFn,
        mergeFacesByEmbedding,
      } = await import("./faces.js");
      const essentialModels = resolveEssentialModels(modelsDir);
      const enhancedModels = resolveEnhancedModels(modelsDir);
      const cloudOpts =
        tier === "cloud"
          ? {
              provider: opts.cloudFaceProvider ?? "ollama",
              endpoint: opts.cloudFaceEndpoint,
              aws: opts.cloudFaceAws,
              azure: opts.cloudFaceAzure,
            }
          : undefined;
      if (tier === "cloud") {
        if (cloudOpts?.provider === "aws-rekognition") {
          hasModels = !!(
            cloudOpts.aws?.region &&
            cloudOpts.aws?.accessKeyId &&
            cloudOpts.aws?.secretAccessKey
          );
        } else if (cloudOpts?.provider === "azure-face") {
          hasModels = !!(cloudOpts.azure?.endpoint && cloudOpts.azure?.key);
        } else {
          hasModels = !!cloudOpts?.endpoint?.url;
        }
      } else if (tier === "enhanced") {
        hasModels = modelsPresentFn(enhancedModels);
        if (hasModels) {
          const { openEnhancedSession } = await import("./enhancedFaces.js");
          enhancedSession = await openEnhancedSession(modelsDir);
          hasModels = !!enhancedSession;
        }
        // Essential session optional — used only if Enhanced falls back
        session = modelsPresentFn(essentialModels) ? await openFaceSession(modelsDir) : null;
      } else {
        hasModels = modelsPresentFn(essentialModels);
        session = hasModels ? await openFaceSession(modelsDir) : null;
        hasModels = !!(hasModels && session);
      }

      if (tier === "cloud" && !hasModels) {
        update({
          phase: "faces",
          progress: 0.1,
          message: "cloud face provider unconfigured — writing placeholder faces",
        });
      } else if (!hasModels) {
        update({
          phase: "faces",
          progress: 0.1,
          message: "models_missing — writing placeholder faces",
        });
      } else {
        update({
          phase: "faces",
          progress: 0.08,
          message:
            tier === "enhanced"
              ? "Scanning media with Enhanced face models"
              : "Scanning media for faces",
        });
      }

      const batchSize = 20;
      for (let i = 0; i < fileIds.length; i += batchSize) {
        const j = this.jobs.get(taskId);
        if (!j || j.cancel) {
          if (j) {
            j.task = { ...j.task, state: "cancelled", phase: "cancelled", message: "Cancelled" };
            this.emit("task.finished", j.task);
            this.jobs.delete(taskId);
          }
          cleanupFrames();
          return;
        }
        const batch = fileIds.slice(i, i + batchSize);
        const faces = [];
        for (const fileId of batch) {
          const samplePaths = detectPathsByFile.get(fileId) ?? [];
          if (!samplePaths.length) continue;
          const collected = [];
          for (const samplePath of samplePaths) {
            const detected = await detectFacesForPhoto(
              fileId,
              samplePath,
              modelsDir,
              tier,
              session,
              { cloud: cloudOpts, enhancedSession },
            );
            collected.push(...detected);
          }
          const merged =
            samplePaths.length > 1 ? mergeFacesByEmbedding(collected) : collected;
          for (const f of merged) {
            if (f.source === "onnx") onnxFaces += 1;
            else stubFaces += 1;
            faces.push(f);
          }
        }
        if (faces.length) {
          await fetch(`${cat.url}/faces/ingest`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-internal-token": cat.token,
            },
            body: JSON.stringify({
              catalogId: opts.catalogId,
              profileId: opts.profileId,
              force: !!opts.force,
              faces: faces.map((f) => ({
                id: f.id,
                fileId: f.fileId,
                x: f.x,
                y: f.y,
                w: f.w,
                h: f.h,
                tier: f.tier,
                source: f.source,
                embeddingBase64: embeddingToBase64(f.embedding),
              })),
            }),
          }).catch(() => undefined);
          ingested += faces.length;
        }
        const progress = 0.1 + 0.4 * Math.min(1, (i + batch.length) / Math.max(1, fileIds.length));
        update({
          phase: "faces",
          progress,
          message: `Faces ${Math.min(i + batch.length, fileIds.length)}/${fileIds.length}`,
        });
      }
    }

    let visionMsg = "";
    let nsfwMsg = "";
    const visionIds =
      doVision || doNsfwOnnx
        ? fileIds.length > 0
          ? fileIds
          : await this.listPhotosForScan(opts.catalogId, true, includeVideos)
        : [];
    let onnxNsfwReady = false;
    if (doNsfwOnnx) {
      const nsfw = await this.runNsfwOnnxPass(
        taskId,
        opts,
        visionIds,
        modelsDir,
        update,
        detectPathsByFile,
      );
      if (nsfw.skipped) nsfwMsg = ` · nsfw: ${nsfw.skipped}`;
      else {
        onnxNsfwReady = nsfw.scored > 0;
        nsfwMsg = ` · nsfwOnnx=${nsfw.scored} flagged=${nsfw.flagged}${
          nsfw.failed ? ` nsfwFailed=${nsfw.failed}` : ""
        }`;
      }
    }
    if (doVision) {
      const vision = await this.runVisionPass(
        taskId,
        opts,
        visionIds,
        update,
        {
          // Prefer dedicated ONNX scores when the pass already wrote flags.
          skipNsfwIngest: onnxNsfwReady,
        },
        visionPathByFile,
      );
      if (vision.skipped) visionMsg = ` · skipped: ${vision.skipped}`;
      else
        visionMsg = ` · captions=${vision.captions} tags=${vision.tags}${
          vision.failed ? ` visionFailed=${vision.failed}` : ""
        }`;
    } else if (doNsfwOnnx && !onnxNsfwReady && hasCaptionEndpoint) {
      // NSFW-only vision fallback when tags/captions steps are off.
      const vision = await this.runVisionPass(
        taskId,
        opts,
        visionIds,
        update,
        {
          skipNsfwIngest: false,
        },
        visionPathByFile,
      );
      if (vision.skipped) nsfwMsg = `${nsfwMsg} · nsfwVision: ${vision.skipped}`;
      else if (vision.failed)
        nsfwMsg = `${nsfwMsg} · nsfwVisionFailed=${vision.failed}`;
      else nsfwMsg = `${nsfwMsg} · nsfwVision=ok`;
    } else if (doNsfwOnnx && !onnxNsfwReady && !hasCaptionEndpoint) {
      if (!nsfwMsg) nsfwMsg = " · nsfw: no_classifier";
    }

    let clusterMsg = "";
    const targetedFiles = !!opts.fileIds?.length;
    const skipCluster = !!opts.skipCluster || targetedFiles;
    if (doFaces && !skipCluster && onnxFaces > 0) {
      update({ phase: "clustering", progress: 0.92, message: "Clustering faces" });
      const result = await this.callCluster(opts.profileId, {
        catalogId: opts.catalogId,
        preset: opts.likenessPreset ?? "balanced",
        previewOnly: !!opts.autoAssignPreview,
        autoAssign: !!opts.autoAssignFaces && !opts.autoAssignPreview,
      });
      if (result) {
        clusterMsg = opts.autoAssignPreview
          ? ` · preview wouldAssign=${result.wouldAssign ?? 0} wouldCreate=${result.wouldCreate ?? 0}`
          : ` · suggested=${result.suggested ?? 0} created=${result.created ?? 0}`;
      }
    } else if (doFaces && targetedFiles) {
      clusterMsg = " · clustering skipped (selected files — use Cluster faces when ready)";
    } else if (doFaces && !hasModels) {
      clusterMsg = " · models_missing (clustering skipped)";
    } else if (doFaces && onnxFaces === 0) {
      clusterMsg = " · no onnx embeddings (clustering skipped)";
    }

    const cancelled = this.jobs.get(taskId)?.cancel;
    if (cancelled) {
      const j = this.jobs.get(taskId);
      if (j) {
        j.task = { ...j.task, state: "cancelled", phase: "cancelled", message: "Cancelled" };
        this.emit("task.finished", j.task);
        this.jobs.delete(taskId);
      }
      return;
    }

    const facePart = doFaces
      ? `faces=${ingested} (${onnxFaces} onnx, ${stubFaces} stub)`
      : "faces=skipped";
    const finished: TaskProgress = {
      id: taskId,
      profileId: opts.profileId,
      track: "ai",
      type: "analyze",
      state: "done",
      phase: "done",
      progress: 1,
      message: `Analyze done: ${facePart}${visionMsg}${nsfwMsg}${clusterMsg}`,
      cancelable: false,
    };
    const j = this.jobs.get(taskId);
    if (j) {
      j.task = finished;
      this.emit("task.finished", finished);
      this.jobs.delete(taskId);
    }
    } finally {
      cleanupFrames();
    }
  }

  modelsDir(): string {
    return (
      process.env.MEDIAMASTER_MODELS_DIR ||
      `${process.env.LOCALAPPDATA || process.env.HOME || ""}/MediaMaster/models`
    );
  }

  modelInstallStatus(): {
    essentialReady: boolean;
    enhancedReady: boolean;
    nsfwModelReady: boolean;
  } {
    const dir = this.modelsDir();
    return {
      essentialReady: isEssentialReady(dir),
      enhancedReady: isEnhancedReady(dir),
      nsfwModelReady: isNsfwModelPresent(dir),
    };
  }

  startDownloadEssential(profileId: string): TaskProgress {
    const id = newId();
    const task: TaskProgress = {
      id,
      profileId,
      track: "ai",
      type: "download_essential",
      state: "running",
      phase: "downloading",
      progress: 0.05,
      message: "Downloading Essential models…",
      cancelable: true,
    };
    const job: Job = { task, cancel: false };
    this.jobs.set(id, job);
    this.emit("task.progress", task);
    void (async () => {
      const { downloadEssentialModels } = await import("./essentialModelDownload.js");
      try {
        await downloadEssentialModels(this.modelsDir(), (label, done, total) => {
          const j = this.jobs.get(id);
          if (!j || j.cancel) return;
          j.task = {
            ...j.task,
            phase: "downloading",
            progress: Math.min(0.99, done / Math.max(1, total)),
            message: label,
          };
          this.emit("task.progress", j.task);
        });
        const j = this.jobs.get(id);
        if (!j || j.cancel) {
          if (j) {
            j.task = { ...j.task, state: "cancelled", phase: "cancelled", message: "Cancelled" };
            this.emit("task.finished", j.task);
            this.jobs.delete(id);
          }
          return;
        }
        j.task = {
          ...j.task,
          state: "done",
          phase: "done",
          progress: 1,
          message: "Essential models ready",
          cancelable: false,
        };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
      } catch (e) {
        const j = this.jobs.get(id);
        if (!j) return;
        j.task = {
          ...j.task,
          state: "error",
          phase: "error",
          progress: 1,
          message: e instanceof Error ? e.message : "Download failed",
        };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
      }
    })();
    return task;
  }

  startDownloadEnhanced(profileId: string): TaskProgress {
    const id = newId();
    const task: TaskProgress = {
      id,
      profileId,
      track: "ai",
      type: "download_enhanced",
      state: "running",
      phase: "downloading",
      progress: 0.05,
      message: "Downloading Enhanced models…",
      cancelable: true,
    };
    const job: Job = { task, cancel: false };
    this.jobs.set(id, job);
    this.emit("task.progress", task);
    void (async () => {
      const { downloadAuraFaceModels } = await import("./auraFaceDownload.js");
      try {
        await downloadAuraFaceModels(this.modelsDir(), (label, done, total) => {
          const j = this.jobs.get(id);
          if (!j || j.cancel) return;
          j.task = {
            ...j.task,
            phase: "downloading",
            progress: Math.min(0.99, done / Math.max(1, total)),
            message: label,
          };
          this.emit("task.progress", j.task);
        });
        const j = this.jobs.get(id);
        if (!j || j.cancel) {
          if (j) {
            j.task = { ...j.task, state: "cancelled", phase: "cancelled", message: "Cancelled" };
            this.emit("task.finished", j.task);
            this.jobs.delete(id);
          }
          return;
        }
        j.task = {
          ...j.task,
          state: "done",
          phase: "done",
          progress: 1,
          message: "Enhanced models ready",
          cancelable: false,
        };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
      } catch (e) {
        const j = this.jobs.get(id);
        if (!j) return;
        j.task = {
          ...j.task,
          state: "error",
          phase: "error",
          progress: 1,
          message: e instanceof Error ? e.message : "Download failed",
        };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
      }
    })();
    return task;
  }

  startDownloadNsfw(profileId: string): TaskProgress {
    const id = newId();
    const task: TaskProgress = {
      id,
      profileId,
      track: "ai",
      type: "download_nsfw",
      state: "running",
      phase: "downloading",
      progress: 0.05,
      message: "Downloading NSFW model…",
      cancelable: true,
    };
    const job: Job = { task, cancel: false };
    this.jobs.set(id, job);
    this.emit("task.progress", task);
    void (async () => {
      const { downloadNsfwModels } = await import("./nsfwModelDownload.js");
      try {
        await downloadNsfwModels(this.modelsDir(), (label, done, total) => {
          const j = this.jobs.get(id);
          if (!j || j.cancel) return;
          j.task = {
            ...j.task,
            phase: "downloading",
            progress: Math.min(0.99, done / Math.max(1, total)),
            message: label,
          };
          this.emit("task.progress", j.task);
        });
        const j = this.jobs.get(id);
        if (!j || j.cancel) {
          if (j) {
            j.task = { ...j.task, state: "cancelled", phase: "cancelled", message: "Cancelled" };
            this.emit("task.finished", j.task);
            this.jobs.delete(id);
          }
          return;
        }
        j.task = {
          ...j.task,
          state: "done",
          phase: "done",
          progress: 1,
          message: "NSFW model ready",
          cancelable: false,
        };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
      } catch (e) {
        const j = this.jobs.get(id);
        if (!j) return;
        j.task = {
          ...j.task,
          state: "error",
          phase: "error",
          progress: 1,
          message: e instanceof Error ? e.message : "Download failed",
        };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
      }
    })();
    return task;
  }

  startReembed(profileId: string): TaskProgress {
    return this.runTimed(profileId, "reembed", "embeddings", 5_000, ["embeddings", "done"]);
  }

  startCluster(
    profileId: string,
    preset: keyof typeof LIKENESS | "custom" = "balanced",
    opts: { catalogId?: string; autoAssign?: boolean } = {},
  ): TaskProgress {
    const id = newId();
    const task: TaskProgress = {
      id,
      profileId,
      track: "ai",
      type: "cluster",
      state: "running",
      phase: "clustering",
      progress: 0.1,
      message: "clustering",
      cancelable: true,
    };
    const job: Job = { task, cancel: false, payload: { preset, ...opts } };
    this.jobs.set(id, job);
    this.emit("task.progress", task);
    void (async () => {
      const result = await this.callCluster(profileId, {
        catalogId: opts.catalogId,
        preset,
        autoAssign: !!opts.autoAssign,
      });
      const j = this.jobs.get(id);
      if (!j) return;
      if (j.cancel) {
        j.task = { ...j.task, state: "cancelled", phase: "cancelled", message: "Cancelled" };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
        return;
      }
      j.task = {
        ...j.task,
        state: "done",
        phase: "done",
        progress: 1,
        message: result
          ? `Clustered: suggested=${result.suggested ?? 0} created=${result.created ?? 0} uncertain=${result.uncertain ?? 0}`
          : "Clustering finished (no catalogue result)",
      };
      this.emit("task.finished", j.task);
      this.jobs.delete(id);
    })().catch((e) => {
      const j = this.jobs.get(id);
      if (!j) return;
      j.task = {
        ...j.task,
        state: "error",
        phase: "error",
        progress: 1,
        message: e instanceof Error ? e.message : "Cluster failed",
      };
      this.emit("task.finished", j.task);
      this.jobs.delete(id);
    });
    return task;
  }

  startAutoAssign(
    profileId: string,
    previewOnly = false,
    opts: { catalogId?: string; likenessPreset?: keyof typeof LIKENESS | "custom" } = {},
  ): TaskProgress {
    const id = newId();
    const task: TaskProgress = {
      id,
      profileId,
      track: "ai",
      type: "auto_assign",
      state: "running",
      phase: previewOnly ? "preview" : "assigning",
      progress: 0.1,
      message: previewOnly ? "preview" : "assigning",
      cancelable: true,
    };
    this.jobs.set(id, { task, cancel: false, payload: { previewOnly, ...opts } });
    this.emit("task.progress", task);
    void (async () => {
      const result = await this.callCluster(profileId, {
        catalogId: opts.catalogId,
        preset: opts.likenessPreset ?? "balanced",
        previewOnly,
        autoAssign: !previewOnly,
      });
      const j = this.jobs.get(id);
      if (!j) return;
      j.task = {
        ...j.task,
        state: "done",
        phase: "done",
        progress: 1,
        message: previewOnly
          ? `Preview: wouldAssign=${result?.wouldAssign ?? 0} wouldCreate=${result?.wouldCreate ?? 0} uncertain=${result?.uncertain ?? 0}`
          : `Auto-assign: assigned=${result?.assigned ?? 0}`,
      };
      this.emit("task.finished", j.task);
      this.jobs.delete(id);
    })().catch((e) => {
      const j = this.jobs.get(id);
      if (!j) return;
      j.task = {
        ...j.task,
        state: "error",
        phase: "error",
        progress: 1,
        message: e instanceof Error ? e.message : "Auto-assign failed",
      };
      this.emit("task.finished", j.task);
      this.jobs.delete(id);
    });
    return task;
  }

  startGenerate(opts: GenerateOptions): TaskProgress {
    const id = newId();
    const task: TaskProgress & { previewUrl?: string } = {
      id,
      profileId: opts.profileId,
      track: "ai",
      type: opts.mode === "video" ? "generate_video" : "generate_image",
      state: "running",
      phase: "generating",
      progress: 0.05,
      message: opts.endpoint
        ? `Generating via ${opts.provider || "provider"} (${opts.model || opts.checkpoint || "default"})…`
        : "No generation endpoint configured — set one in Settings → Models",
      cancelable: true,
    };
    const job: Job = { task, cancel: false, payload: opts as unknown as Record<string, unknown> };
    this.jobs.set(id, job);
    this.emit("task.progress", task);

    void (async () => {
      const provider = opts.provider || "comfyui";
      let referenceImageBytes: Buffer | undefined;
      let referenceImageName = opts.referenceImageName;
      if (opts.referenceImageDataUrl?.startsWith("data:")) {
        const decoded = decodeDataUrl(opts.referenceImageDataUrl);
        if (decoded) {
          referenceImageBytes = decoded.bytes;
          if (!referenceImageName) {
            const ext = decoded.mime.includes("jpeg") || decoded.mime.includes("jpg") ? "jpg" : "png";
            referenceImageName = `mm-ref-${Date.now()}.${ext}`;
          }
        }
      } else if (opts.referenceImageBase64?.trim()) {
        referenceImageBytes = Buffer.from(opts.referenceImageBase64.trim(), "base64");
        if (!referenceImageName) referenceImageName = `mm-ref-${Date.now()}.png`;
      }
      const editReferenceImages: Array<{ bytes: Buffer; filename?: string }> = [];
      for (let i = 0; i < (opts.editReferenceImagesBase64?.length ?? 0); i++) {
        const b64 = opts.editReferenceImagesBase64?.[i];
        if (!b64?.trim()) continue;
        editReferenceImages.push({
          bytes: Buffer.from(b64.trim(), "base64"),
          filename: `mm-edit-${i + 1}-${Date.now()}.jpg`,
        });
      }
      const faceSwapTargetBytes = opts.faceSwapTargetBase64?.trim()
        ? Buffer.from(opts.faceSwapTargetBase64.trim(), "base64")
        : undefined;
      const faceSwapSourceBytes = opts.faceSwapSourceBase64?.trim()
        ? Buffer.from(opts.faceSwapSourceBase64.trim(), "base64")
        : undefined;
      const cfg = {
        provider,
        url: opts.endpoint || "",
        model: opts.model,
        checkpoint: opts.checkpoint,
        referenceCheckpoint: opts.referenceCheckpoint,
        apiKey: opts.apiKey,
        prompt: opts.prompt,
        negativePrompt: opts.negativePrompt,
        size: opts.size,
        seed: opts.seed,
        workflowPreset: opts.workflowPreset || opts.model,
        customWorkflowPath: opts.customWorkflowPath,
        nodeMapping: opts.nodeMapping,
        clipName: opts.clipName,
        vaeName: opts.vaeName,
        clipVisionName: opts.clipVisionName,
        wanHighUnet: opts.wanHighUnet,
        wanLowUnet: opts.wanLowUnet,
        durationSeconds: opts.durationSeconds,
        inputImageFilename: opts.inputImageFilename,
        referenceImageBytes,
        referenceImageName,
        editReferenceImages,
        faceSwapTargetBytes,
        faceSwapTargetName: opts.faceSwapTargetName,
        faceSwapSourceBytes,
        faceSwapSourceName: opts.faceSwapSourceName,
        omitCheckpoint: opts.omitCheckpoint,
        onProgress: (progress: number, message: string) => {
          const running = this.jobs.get(id);
          if (!running || running.cancel) return;
          running.task = {
            ...running.task,
            state: "running",
            phase: "generating",
            progress: Math.min(0.95, Math.max(running.task.progress ?? 0.05, progress)),
            message,
          };
          this.emit("task.progress", running.task);
        },
      };
      const result =
        opts.mode === "video" || opts.workflowPreset === "face-swap-video"
          ? await generateVideo(cfg)
          : await generateImage(cfg);
      const j = this.jobs.get(id);
      if (!j || j.cancel) {
        if (j) {
          this.finishJob(id, {
            ...j.task,
            state: "cancelled",
            phase: "cancelled",
            message: "Cancelled",
          });
        }
        return;
      }
      const failed = !result.previewUrl;
      this.finishJob(id, {
        ...j.task,
        state: failed ? "error" : "done",
        phase: failed ? "error" : "done",
        progress: 1,
        previewUrl: result.previewUrl,
        message: result.message,
      });
    })().catch((e) => {
      const j = this.jobs.get(id);
      if (!j) return;
      this.finishJob(id, {
        ...j.task,
        state: "error",
        phase: "error",
        progress: 1,
        message: e instanceof Error ? e.message : "Generation failed",
      });
    });

    return task;
  }

  async assistantChat(
    profileId: string,
    message: string,
    opts: {
      capabilities?: AssistantCapabilities;
      chatEndpoint?: { url?: string; model?: string; apiKey?: string; systemPrompt?: string };
      selectedIds?: string[];
      context?: AssistantChatContext;
      catalogIds?: string[];
      restriction?: string;
    } = {},
  ): Promise<AssistantChatResponse> {
    const caps = opts.capabilities ?? DEFAULT_ASSISTANT_CAPABILITIES;
    const context = opts.context;
    const selectedIds =
      opts.selectedIds?.length
        ? opts.selectedIds
        : context?.selectedMedia?.map((m) => m.id).filter(Boolean);
    const people = await this.loadSearchPeople(profileId);
    const turn = routeAssistant(message, caps, {
      selectedIds,
      selectedMedia: context?.selectedMedia,
      locationId: context?.locationId,
      hasImageTarget: context?.hasImageTarget,
      people,
    });
    if (turn.confirmAction) {
      this.pendingConfirms.set(turn.confirmAction.id, {
        label: turn.confirmAction.label,
        action: turn.confirmAction.action,
      });
    }
    // Only the open-ended placeholder is sent to the LLM; deterministic replies stay as-is.
    if (turn.tool === "chat" && caps.chat && !turn.unavailable && turn.reply === "Thinking…") {
      const url = opts.chatEndpoint?.url?.trim() || caps.chatUrl.trim();
      if (url) {
        const ambient = formatAssistantContext(context);
        const tools = buildAssistantTools(caps);
        const mapOpts = {
          capabilities: caps,
          selectedIds,
          selectedMedia: context?.selectedMedia,
          locationId: context?.locationId,
          hasImageTarget: context?.hasImageTarget,
          focusedMediaId: context?.focusedMediaId,
        };
        const messages: ChatMessage[] = [{ role: "user", content: message }];
        let lastResult: Awaited<ReturnType<typeof completeChat>> = null;
        for (let step = 0; step < 4; step++) {
          const result = await completeChat({
            url,
            model: opts.chatEndpoint?.model || caps.chatModel,
            apiKey: opts.chatEndpoint?.apiKey,
            systemPrompt: opts.chatEndpoint?.systemPrompt,
            userMessage: message,
            messages,
            contextBlock: ambient || undefined,
            timeoutMs: 180_000,
            tools,
          });
          lastResult = result;
          if (!result) break;
          const toolCall = result.toolCalls?.[0];
          if (!toolCall) {
            if (result.text?.trim()) {
              const reply = result.text.trim();
              const fallback = this.selectedEditFallback(message, caps, selectedIds, context, reply);
              if (fallback) return fallback;
              return { ...turn, reply };
            }
            break;
          }
          if (isAssistantJobTool(toolCall.name) || !isAssistantLookupTool(toolCall.name)) {
            const mapped = mapAssistantToolCall(toolCall, mapOpts);
            if (mapped.confirmAction) {
              this.pendingConfirms.set(mapped.confirmAction.id, {
                label: mapped.confirmAction.label,
                action: mapped.confirmAction.action,
              });
            }
            return mapped;
          }
          const mappedLookup = mapAssistantToolCall(toolCall, mapOpts);
          const toolPayload = await this.executeAssistantLookupTool(
            mappedLookup,
            profileId,
            selectedIds,
            context,
            opts.catalogIds,
            opts.restriction,
          );
          const raw = result.rawToolCalls?.[0];
          messages.push({
            role: "assistant",
            content: "",
            tool_calls: raw
              ? [raw]
              : [
                  {
                    id: `call_${step}`,
                    type: "function",
                    function: {
                      name: toolCall.name,
                      arguments: JSON.stringify(toolCall.arguments ?? {}),
                    },
                  },
                ],
          });
          messages.push({
            role: "tool",
            tool_call_id: raw?.id || `call_${step}`,
            content: toolPayload,
          });
        }
        if (!lastResult) {
          const unreachable =
            "I couldn't reach the configured chat model. Check that Ollama (or your OpenAI-compatible endpoint) is running, and that the model name in Settings matches a local model.";
          const fallback = this.selectedEditFallback(message, caps, selectedIds, context, unreachable);
          if (fallback) return fallback;
          return { ...turn, reply: unreachable };
        }
        const emptyReply = "I didn't get a usable reply from the chat model. Try again.";
        const fallback = this.selectedEditFallback(message, caps, selectedIds, context, emptyReply);
        if (fallback) return fallback;
        return { ...turn, reply: emptyReply };
      }
    }

    if (turn.tool === "chat" && !turn.unavailable) {
      const fallback = this.selectedEditFallback(message, caps, selectedIds, context, turn.reply);
      if (fallback) return fallback;
    }
    return turn;
  }

  private selectedEditFallback(
    message: string,
    caps: AssistantCapabilities,
    selectedIds: string[] | undefined,
    context: AssistantChatContext | undefined,
    reply: string,
  ): AssistantChatResponse | null {
    const hasImageTarget = Boolean(context?.hasImageTarget) || Boolean(selectedIds?.length);
    if (!hasImageTarget) return null;
    if (!isUncertainOrRejectingAssistantReply(reply)) return null;
    return fallbackSelectedMediaGeneration(message, {
      capabilities: caps,
      selectedIds,
      selectedMedia: context?.selectedMedia,
      hasImageTarget,
    });
  }

  /** Run a lookup tool and return a JSON string the model can read on the next turn. */
  private async executeAssistantLookupTool(
    mapped: AssistantChatResponse,
    profileId: string,
    selectedIds: string[] | undefined,
    context: AssistantChatContext | undefined,
    catalogIds?: string[],
    restriction?: string,
  ): Promise<string> {
    const cat = this.catalogueBase();
    if (mapped.tool === "listLibrary" && mapped.listKind === "people" && cat) {
      try {
        const r = await fetch(`${cat.url}/people`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-internal-token": cat.token,
          },
          body: JSON.stringify({ profileId, action: "list" }),
        });
        if (r.ok) {
          const body = (await r.json()) as {
            people?: Array<{ id: string; name: string; photoCount?: number }>;
          };
          const people = (body.people || []).slice(0, 24).map((p) => ({
            id: p.id,
            name: p.name,
            photoCount: p.photoCount,
          }));
          return JSON.stringify({ people });
        }
      } catch {
        /* fall through */
      }
    }
    if (mapped.tool === "listLibrary" && mapped.listKind === "locations") {
      const libs = context?.libraries?.slice(0, 24) || [];
      return JSON.stringify({
        locations: libs.map((l) => ({ id: l.id, label: l.label, kind: l.kind, fileCount: l.fileCount })),
      });
    }
    if (mapped.tool === "describeMedia") {
      const selected = context?.selectedMedia?.slice(0, 8) ||
        (selectedIds || []).slice(0, 8).map((id) => ({ id, name: id, kind: "photo" }));
      return JSON.stringify({ selected });
    }
    if (mapped.tool === "queryLibrary" && mapped.filter && cat && catalogIds?.length) {
      try {
        const r = await fetch(`${cat.url}/query`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-internal-token": cat.token,
          },
          body: JSON.stringify({
            catalogIds,
            profileId,
            filter: { ...mapped.filter, limit: 8 },
            restriction: restriction || "block_nsfw",
          }),
        });
        if (r.ok) {
          const body = (await r.json()) as {
            total?: number;
            items?: Array<{ id: string; name: string; kind?: string }>;
          };
          const items = (body.items || []).slice(0, 8).map((item) => ({
            id: item.id,
            name: item.name,
            kind: item.kind || "photo",
          }));
          return JSON.stringify({ total: body.total ?? items.length, items });
        }
      } catch {
        /* fall through */
      }
    }
    return JSON.stringify({
      note: mapped.reply || "No results",
      filter: mapped.filter,
      selectedIds: selectedIds?.slice(0, 8),
    });
  }

  confirmAction(id: string): { ok: boolean; label?: string; action?: string } {
    const pending = this.pendingConfirms.get(id);
    if (!pending) return { ok: false };
    this.pendingConfirms.delete(id);
    return { ok: true, label: pending.label, action: pending.action };
  }

  cancel(taskId: string): boolean {
    const j = this.jobs.get(taskId);
    if (!j) return false;
    j.cancel = true;
    return true;
  }

  list(): Array<TaskProgress & { previewUrl?: string }> {
    return [...this.jobs.values()].map((j) => j.task);
  }

  shutdown(): void {
    for (const j of this.jobs.values()) {
      if (j.timer) clearTimeout(j.timer);
    }
    for (const t of this.finishedTimers.values()) clearTimeout(t);
    this.finishedTimers.clear();
    this.jobs.clear();
  }

  private runTimed(
    profileId: string,
    type: string,
    phase: string,
    durationMs: number,
    phases: string[],
    payload?: Record<string, unknown>,
  ): TaskProgress {
    const id = newId();
    const task: TaskProgress = {
      id,
      profileId,
      track: "ai",
      type,
      state: "running",
      phase,
      progress: 0,
      message: phases[0] || type,
      cancelable: true,
    };
    const job: Job = { task, cancel: false, payload };
    this.jobs.set(id, job);
    this.emit("task.progress", task);
    const started = Date.now();
    const tick = () => {
      const j = this.jobs.get(id);
      if (!j) return;
      if (j.cancel) {
        j.task = { ...j.task, state: "cancelled", phase: "cancelled", message: "Cancelled" };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
        return;
      }
      const elapsed = Date.now() - started;
      const progress = Math.min(0.99, elapsed / durationMs);
      const phaseIdx = Math.min(phases.length - 1, Math.floor(progress * phases.length));
      j.task = {
        ...j.task,
        progress,
        phase: phases[phaseIdx],
        message: phases[phaseIdx],
      };
      this.emit("task.progress", j.task);
      if (elapsed >= durationMs) {
        j.task = {
          ...j.task,
          state: "done",
          phase: "done",
          progress: 1,
          message:
            payload?.modelsRequired
              ? "Analysis finished (download Essential models in Settings for on-device faces)"
              : "Done",
        };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
        return;
      }
      j.timer = setTimeout(tick, 250);
    };
    job.timer = setTimeout(tick, 250);
    return task;
  }

  private async loadSearchPeople(
    profileId: string,
  ): Promise<Array<{ id: string; name: string; photoCount?: number }>> {
    const cat = this.catalogueBase();
    if (!cat) return [];
    try {
      const r = await fetch(`${cat.url}/people`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-internal-token": cat.token,
        },
        body: JSON.stringify({ profileId, action: "list" }),
      });
      if (!r.ok) return [];
      const body = (await r.json()) as {
        people?: Array<{ id: string; name: string; photoCount?: number }>;
      };
      return (body.people ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        photoCount: p.photoCount ?? 0,
      }));
    } catch {
      return [];
    }
  }

  private emit(type: "task.progress" | "task.finished", task: TaskProgress & { previewUrl?: string }): void {
    this.onEvent({ type, task });
  }
}
