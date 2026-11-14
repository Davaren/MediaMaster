import {
  DEFAULT_ASSISTANT_CAPABILITIES,
  newId,
  type AssistantCapabilities,
  type AssistantChatResponse,
  type TaskProgress,
} from "@mediamaster/shared";
import { routeAssistant } from "./assistantIntent.js";
import { completeChat } from "./localLlm.js";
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

export type AnalyzeOptions = {
  profileId: string;
  catalogId?: string;
  fileIds?: string[];
  steps?: { faces?: boolean; embeddings?: boolean; tags?: boolean; captions?: boolean };
  nsfw?: boolean;
  nsfwThreshold?: number;
  force?: boolean;
  faceTier?: "essential" | "enhanced" | "cloud";
  videoFaceMode?: "off" | "poster" | "multi-sample";
  captionEndpoint?: { url: string; apiKey?: string; model?: string };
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
};

const LIKENESS = {
  strict: { cluster: 0.62, match: 0.55, margin: 0.18 },
  balanced: { cluster: 0.55, match: 0.48, margin: 0.12 },
  lenient: { cluster: 0.48, match: 0.38, margin: 0.06 },
} as const;

export class AiQueue {
  private jobs = new Map<string, Job>();
  private pendingConfirms = new Map<string, { label: string; action: string }>();
  onEvent: AiEventListener = () => undefined;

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
    const phases = ["loading models"];
    if (steps.faces) phases.push("faces");
    if (steps.embeddings) phases.push("embeddings");
    if (steps.tags || opts.nsfw !== false) phases.push("tags");
    if (steps.captions) phases.push("captions");
    phases.push("photo done", "done");
    const task = this.runTimed(opts.profileId, "analyze", "loading models", 8_000, phases, {
      ...opts,
      nsfwThreshold: opts.nsfwThreshold ?? 0.7,
      modelsRequired: opts.faceTier !== "cloud",
    });
    if (steps.faces) {
      void this.runFacePass(opts).catch(() => undefined);
    }
    return task;
  }

  private async resolveOriginalPath(catalogId: string, fileId: string): Promise<string | null> {
    const catalogueUrl = process.env.MEDIAMASTER_CATALOGUE_URL;
    const token = process.env.MEDIAMASTER_INTERNAL_TOKEN || "";
    if (!catalogueUrl) return null;
    try {
      const r = await fetch(`${catalogueUrl.replace(/\/$/, "")}/files/resolve-paths`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-internal-token": token,
        },
        body: JSON.stringify({ catalogId, fileIds: [fileId] }),
      });
      if (!r.ok) return null;
      const body = (await r.json()) as { paths?: Record<string, string | null> };
      const resolved = body.paths?.[fileId];
      return typeof resolved === "string" && resolved.length ? resolved : null;
    } catch {
      return null;
    }
  }

  private async runFacePass(opts: AnalyzeOptions): Promise<void> {
    const { detectFacesForPhoto } = await import("./faces.js");
    const modelsDir =
      process.env.MEDIAMASTER_MODELS_DIR ||
      `${process.env.LOCALAPPDATA || ""}/MediaMaster/models`;
    const catalogueUrl = process.env.MEDIAMASTER_CATALOGUE_URL;
    const token = process.env.MEDIAMASTER_INTERNAL_TOKEN || "";
    const fileIds = opts.fileIds?.length ? opts.fileIds : ["_batch_placeholder"];
    const faces = [];
    for (const fileId of fileIds.slice(0, 40)) {
      if (fileId === "_batch_placeholder") continue;
      const absPath = opts.catalogId ? await this.resolveOriginalPath(opts.catalogId, fileId) : null;
      const detected = await detectFacesForPhoto(
        fileId,
        absPath,
        modelsDir,
        opts.faceTier ?? "essential",
      );
      faces.push(...detected);
    }
    if (!faces.length || !catalogueUrl || !opts.catalogId) return;
    await fetch(`${catalogueUrl.replace(/\/$/, "")}/faces/ingest`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-internal-token": token,
      },
      body: JSON.stringify({
        catalogId: opts.catalogId,
        profileId: opts.profileId,
        faces: faces.map((f) => ({
          id: f.id,
          fileId: f.fileId,
          x: f.x,
          y: f.y,
          w: f.w,
          h: f.h,
          tier: f.tier,
        })),
      }),
    }).catch(() => undefined);
  }

  startReembed(profileId: string): TaskProgress {
    return this.runTimed(profileId, "reembed", "embeddings", 5_000, ["embeddings", "done"]);
  }

  startCluster(profileId: string, preset: keyof typeof LIKENESS | "custom" = "strict"): TaskProgress {
    return this.runTimed(profileId, "cluster", "clustering", 4_000, ["clustering", "done"], {
      preset,
      thresholds: LIKENESS[preset === "custom" ? "balanced" : preset],
    });
  }

  startAutoAssign(profileId: string, previewOnly = false): TaskProgress {
    return this.runTimed(
      profileId,
      "auto_assign",
      previewOnly ? "preview" : "assigning",
      3_000,
      previewOnly ? ["preview", "done"] : ["scanning", "assigning", "reclustering", "done"],
      { wouldAssign: previewOnly ? 12 : undefined },
    );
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
      };
      const result =
        opts.mode === "video" ? await generateVideo(cfg) : await generateImage(cfg);
      const j = this.jobs.get(id);
      if (!j || j.cancel) {
        if (j) {
          j.task = { ...j.task, state: "cancelled", phase: "cancelled", message: "Cancelled" };
          this.emit("task.finished", j.task);
          this.jobs.delete(id);
        }
        return;
      }
      const fallbackPreview = `data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect fill="#1a1e28" width="100%" height="100%"/><text x="50%" y="48%" fill="#9aa3b5" text-anchor="middle" font-size="18">${opts.mode} gen</text><text x="50%" y="58%" fill="#6b7280" text-anchor="middle" font-size="12">${(opts.model || opts.checkpoint || provider).slice(0, 40)}</text></svg>`,
      )}`;
      j.task = {
        ...j.task,
        state: "done",
        phase: "done",
        progress: 1,
        previewUrl: result.previewUrl || fallbackPreview,
        message: result.message,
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
        message: e instanceof Error ? e.message : "Generation failed",
      };
      this.emit("task.finished", j.task);
      this.jobs.delete(id);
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
    } = {},
  ): Promise<AssistantChatResponse> {
    void profileId;
    const caps = opts.capabilities ?? DEFAULT_ASSISTANT_CAPABILITIES;
    const turn = routeAssistant(message, caps, { selectedIds: opts.selectedIds });
    if (turn.confirmAction) {
      this.pendingConfirms.set(turn.confirmAction.id, {
        label: turn.confirmAction.label,
        action: turn.confirmAction.action,
      });
    }
    // Conversational turns (and chat-disabled fallbacks) use the local/remote LLM when configured.
    if (turn.tool === "chat" && caps.chat && !turn.unavailable) {
      const url = opts.chatEndpoint?.url?.trim() || caps.chatUrl.trim();
      if (url) {
        const spoken = await completeChat({
          url,
          model: opts.chatEndpoint?.model || caps.chatModel,
          apiKey: opts.chatEndpoint?.apiKey,
          systemPrompt: opts.chatEndpoint?.systemPrompt,
          userMessage: message,
          timeoutMs: 180_000,
        });
        if (spoken) return { ...turn, reply: spoken };
        return {
          ...turn,
          reply:
            "I couldn't reach the configured chat model. Check that Ollama (or your OpenAI-compatible endpoint) is running, and that the model name in Settings matches a local model.",
        };
      }
    }
    return turn;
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

  private emit(type: "task.progress" | "task.finished", task: TaskProgress & { previewUrl?: string }): void {
    this.onEvent({ type, task });
  }
}
