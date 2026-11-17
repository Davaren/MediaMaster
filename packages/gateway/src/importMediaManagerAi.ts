/**
 * One-time import of MediaManager AI tool settings into the local default profile.
 * Runs at most once (marker file). No UI. Secrets go in secret_store; never logged.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  patchAnalyzeSettings,
  pickAnalyzeSettings,
  stripAnalyzeSettings,
} from "./analyzeSettings.js";
import {
  defaultProfileSettings,
  getLocalDefaultProfileId,
  type DeploymentDb,
} from "./db/deployment.js";
import { storeSecret } from "./secrets.js";

const MARKER = "mm-ai-settings-imported";

function mediaManagerSettingsPath(): string {
  if (process.platform === "win32") {
    const base = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(base, "media-manager", "settings.json");
  }
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "media-manager",
      "settings.json",
    );
  }
  return path.join(os.homedir(), ".config", "media-manager", "settings.json");
}

function markerPath(dataDir: string): string {
  return path.join(dataDir, "diagnostics", MARKER);
}

function mapVideoFaceMode(raw: unknown): string {
  const v = String(raw || "");
  if (v === "off") return "off";
  if (v === "poster" || v === "keyframes" || v === "sparse") return "poster";
  if (v === "multi_sample" || v === "multi-sample") return "multi-sample";
  return "poster";
}

function mapGenProvider(prov: Record<string, unknown> | undefined): "comfyui" | "openai" | "xai" {
  const t = String(prov?.type || prov?.provider || "").toLowerCase();
  if (t === "openai" || t === "openai-compatible" || t === "ollama") return "openai";
  if (t === "xai" || t === "grok") return "xai";
  if (t === "comfyui" || t === "comfy") return "comfyui";
  if (str(prov?.baseUrl).includes("8188")) return "comfyui";
  if (str(prov?.baseUrl)) return "openai";
  return "comfyui";
}

type MmAi = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function formatNodeMapping(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  return Object.entries(raw as Record<string, unknown>)
    .filter(([, v]) => typeof v === "string" && v.trim())
    .map(([k, v]) => `${k}=${String(v).trim()}`)
    .join("\n");
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function dig(obj: unknown, ...keys: string[]): unknown {
  let cur: unknown = obj;
  for (const k of keys) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

export type AiImportResult = {
  imported: boolean;
  reason?: string;
  fields: number;
  secrets: number;
};

export function importMediaManagerAiSettings(
  db: DeploymentDb,
  dataDir: string,
): AiImportResult {
  const marker = markerPath(dataDir);
  if (fs.existsSync(marker)) {
    return { imported: false, reason: "already_imported", fields: 0, secrets: 0 };
  }

  const srcPath = mediaManagerSettingsPath();
  if (!fs.existsSync(srcPath)) {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(
      marker,
      JSON.stringify({ at: Date.now(), status: "skipped_missing_source" }),
    );
    return { imported: false, reason: "missing_source", fields: 0, secrets: 0 };
  }

  let raw: { ai?: MmAi; hideNsfw?: boolean; geo?: { geoGeocodingEnabled?: boolean } };
  try {
    raw = JSON.parse(fs.readFileSync(srcPath, "utf8")) as typeof raw;
  } catch {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({ at: Date.now(), status: "skipped_parse_error" }));
    return { imported: false, reason: "parse_error", fields: 0, secrets: 0 };
  }

  const ai = (raw.ai || {}) as MmAi;
  const profileId = getLocalDefaultProfileId(db);
  const existingRow = db
    .prepare(`SELECT json FROM profile_setting WHERE profile_id = ?`)
    .get(profileId) as { json: string } | undefined;
  const current = {
    ...defaultProfileSettings(),
    ...(existingRow ? (JSON.parse(existingRow.json) as Record<string, unknown>) : {}),
  };

  const caps = (ai.aiCapabilities || {}) as Record<string, unknown>;
  const tools = (ai.agentEnabledTools || {}) as Record<string, unknown>;
  const chatProv = dig(ai, "aiModalityProviders", "chat", "provider") as
    | Record<string, unknown>
    | undefined;
  const imageProv = dig(ai, "aiModalityProviders", "imageGeneration", "provider") as
    | Record<string, unknown>
    | undefined;
  const videoProv = dig(ai, "aiModalityProviders", "videoGeneration", "provider") as
    | Record<string, unknown>
    | undefined;
  const captionProv = dig(ai, "captioning", "provider") as Record<string, unknown> | undefined;
  const imageComfy = (imageProv?.comfyui || {}) as Record<string, unknown>;
  const videoComfy = (videoProv?.comfyui || {}) as Record<string, unknown>;

  const captionBase =
    str(captionProv?.baseUrl) || str(ai.remoteLlmBaseUrl) || str(current.captionEndpoint);
  const captionModel =
    str(captionProv?.model) ||
    str(ai.remoteLlmCaptionModel) ||
    str(ai.remoteLlmModel) ||
    "";
  const captionKind = str(captionProv?.kind || captionProv?.type || ai.captionProvider).toLowerCase();
  let captionProvider: "openai" | "ollama" | "none" = "none";
  if (captionKind === "ollama") captionProvider = "ollama";
  else if (
    captionKind === "openai" ||
    captionKind === "openai_compatible" ||
    captionKind === "openai-compatible" ||
    captionKind === "openrouter" ||
    captionKind === "grok" ||
    captionKind === "custom" ||
    captionKind === "remote"
  ) {
    captionProvider = "openai";
  } else if (captionKind === "none" || captionKind === "") {
    // Explicit none, or legacy remote flag with a URL → treat URL as openai-compatible.
    captionProvider = str(ai.captionProvider) === "remote" && captionBase ? "openai" : "none";
  } else if (captionBase) {
    captionProvider = "openai";
  }

  const patch: Record<string, unknown> = {
    faceTier: str(ai.faceTier) || current.faceTier,
    cloudFaceProvider: str(ai.cloudFaceProvider) || "ollama",
    cloudFaceEndpoint: str(ai.cloudFaceEndpoint) || current.cloudFaceEndpoint || "",
    cloudFaceModel: str(ai.cloudFaceModel) || current.cloudFaceModel || "qwen3.8:27b",
    nsfwEnabled: bool(ai.nsfwCheckEnabled, true),
    nsfwThreshold: num(ai.nsfwThreshold, 0.7),
    videoFaceMode: mapVideoFaceMode(ai.videoFaceMode),
    minSceneTagConfidence: num(ai.minSceneTagConfidence, 0.25),
    likenessPreset: str(ai.likenessPreset) || "balanced",
    faceMatchMinScore: num(ai.faceMatchMinScore, 0.48),
    faceMatchMinMargin: num(ai.faceMatchMinMargin, 0.12),
    faceClusterThreshold: num(ai.faceClusterThreshold, 0.55),
    autoAssignFaces: bool(ai.faceAutoAssignEnabled, false),
    faceAutoAssignPreset: str(ai.faceAutoAssignPreset) || "balanced",
    faceAutoAssignMinScore: num(ai.faceAutoAssignMinScore, 0.48),
    faceAutoAssignMinMargin: num(ai.faceAutoAssignMinMargin, 0.12),
    facePlaceholderAutoCreate: bool(ai.facePlaceholderAutoCreate, false),
    autoAnalyzeOnScan: bool(ai.autoAnalyzeOnScan, false),
    captionProvider,
    agentProvider: str(ai.agentProvider) || "none",
    remoteLlmPreset: str(ai.remoteLlmPreset) || "",
    captionEndpoint: captionProvider === "none" ? "" : captionBase,
    captionModel,
    captionVisionModel:
      str(captionProv?.visionModel) || str(ai.remoteLlmVisionModel) || "",
    captionPrompt: str(ai.captionPrompt) || str(dig(ai, "captioning", "captionPrompt")) || "",
    assistantChatUrl: str(chatProv?.baseUrl) || str(ai.remoteLlmBaseUrl) || "",
    assistantChatModel:
      str(chatProv?.model) || str(ai.remoteLlmAgentModel) || "",
    assistantVisionModel: str(chatProv?.visionModel) || str(ai.remoteLlmVisionModel) || "",
    agentPrompt: str(ai.agentPrompt) || "",
    assistantEnabled: bool(caps.libraryAssistantSearch, true) || bool(caps.libraryAssistantChat, true),
    assistantSearch: bool(caps.libraryAssistantSearch, true),
    assistantChat: bool(caps.libraryAssistantChat, true),
    assistantImage: bool(caps.imageGeneration, true),
    assistantVideo: bool(caps.videoGeneration, true),
    assistantAutoSpeak: bool(ai.assistantAutoSpeak, false),
    assistantToolQuery: bool(tools.queryLibrary, true),
    assistantToolDescribe: bool(tools.describeMedia, true),
    assistantToolList: bool(tools.listLibrary, true),
    assistantToolGenerate: bool(tools.generateMedia, true),
    assistantToolAction: bool(tools.libraryAction, false),
    imageGenProvider: mapGenProvider(imageProv),
    videoGenProvider: mapGenProvider(videoProv),
    comfyImageUrl: str(imageProv?.baseUrl) || "",
    comfyImageModel: str(imageProv?.model) || "",
    comfyImageCheckpoint: str(imageComfy.checkpoint) || "",
    comfyImageWorkflowPath: str(imageComfy.customWorkflowPath) || "",
    comfyImageNodeMapping: formatNodeMapping(imageComfy.nodeMapping),
    comfyVideoUrl: str(videoProv?.baseUrl) || "",
    comfyVideoModel: str(videoProv?.model) || "",
    comfyVideoCheckpoint: str(videoComfy.checkpoint) || "",
    comfyVideoReferenceCheckpoint: str(videoComfy.referenceCheckpoint) || "",
    comfyVideoClip: str(videoComfy.clip) || "",
    comfyVideoVae: str(videoComfy.vae) || "",
    comfyVideoClipVision: str(videoComfy.clipVision) || "",
    comfyVideoWorkflowPath: str(videoComfy.customWorkflowPath) || "",
    comfyVideoNodeMapping: formatNodeMapping(videoComfy.nodeMapping),
    awsRegion: str(ai.awsRegion) || "us-east-1",
    azureFaceEndpoint: str(ai.azureFaceEndpoint) || "",
    xaiTtsVoiceId: str(ai.xaiTtsVoiceId) || "",
    xaiVideoAspectRatio: str(ai.xaiVideoAspectRatio) || "",
    analysisSteps: ai.analysisSteps || undefined,
    placesGeocodingEnabled: bool(raw.geo?.geoGeocodingEnabled, true),
    importedFromMediaManagerAi: true,
  };

  let secrets = 0;
  const putSecret = (settingKey: string, plaintext: unknown) => {
    if (typeof plaintext !== "string" || !plaintext.trim()) return;
    const ptr = storeSecret(db, dataDir, plaintext);
    patch[settingKey] = ptr;
    // write-only surface: never keep plaintext in profile json
    secrets += 1;
  };

  putSecret("remoteLlmApiKeyPtr", ai.remoteLlmApiKey);
  putSecret("awsAccessKeyIdPtr", ai.awsAccessKeyId);
  putSecret("awsSecretAccessKeyPtr", ai.awsSecretAccessKey);
  putSecret("azureFaceKeyPtr", ai.azureFaceKey);
  putSecret("assistantChatApiKeyPtr", chatProv?.apiKey);
  putSecret("captionApiKeyPtr", captionProv?.apiKey);
  putSecret("imageGenApiKeyPtr", imageProv?.apiKey);
  putSecret("videoGenApiKeyPtr", videoProv?.apiKey);

  // Caption endpoint field is a URL in MediaMaster settings UI; keep URL plain.
  // API keys only via *Ptr.

  // Analyze / face / NSFW / caption → deployment-global; remaining AI prefs stay on profile.
  const analyzePatch = pickAnalyzeSettings(patch);
  if (Object.keys(analyzePatch).length) patchAnalyzeSettings(db, analyzePatch);

  const merged = stripAnalyzeSettings({ ...current, ...patch });
  db.prepare(
    `INSERT INTO profile_setting(profile_id, json) VALUES (?, ?)
     ON CONFLICT(profile_id) DO UPDATE SET json = excluded.json`,
  ).run(profileId, JSON.stringify(merged));

  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(
    marker,
    JSON.stringify({
      at: Date.now(),
      status: "imported",
      fields: Object.keys(patch).length,
      secrets,
      source: srcPath,
      analyzeGlobal: true,
    }),
  );

  return {
    imported: true,
    fields: Object.keys(patch).length,
    secrets,
  };
}
