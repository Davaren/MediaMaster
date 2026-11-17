/**
 * Analyze / face / NSFW / caption config is deployment-global (not per profile).
 * Stored in deployment_setting key `analyze_settings` as JSON.
 */
import { getSetting, setSetting, type DeploymentDb } from "./db/deployment.js";

export const ANALYZE_SETTINGS_KEY = "analyze_settings";

/** Keys owned by the global analyze config (stripped from profile_setting on save). */
export const ANALYZE_SETTING_KEYS = [
  "faceTier",
  "cloudFaceProvider",
  "cloudFaceEndpoint",
  "cloudFaceModel",
  "nsfwEnabled",
  "nsfwThreshold",
  "videoFaceMode",
  "minSceneTagConfidence",
  "likenessPreset",
  "likenessPresets",
  "autoAssignFaces",
  "faceMatchMinScore",
  "faceMatchMinMargin",
  "faceClusterThreshold",
  "faceAutoAssignPreset",
  "faceAutoAssignMinScore",
  "faceAutoAssignMinMargin",
  "facePlaceholderAutoCreate",
  "autoAnalyzeOnScan",
  "captionEndpoint",
  "captionModel",
  "captionVisionModel",
  "captionPrompt",
  "captionProvider",
  "captionApiKeyPtr",
  "remoteLlmApiKeyPtr",
  "awsRegion",
  "azureFaceEndpoint",
  "awsAccessKeyIdPtr",
  "awsSecretAccessKeyPtr",
  "azureFaceKeyPtr",
  "analysisSteps",
] as const;

export type AnalyzeSettingKey = (typeof ANALYZE_SETTING_KEYS)[number];

const ANALYZE_KEY_SET = new Set<string>(ANALYZE_SETTING_KEYS);

/** Defaults mirrored from defaultProfileSettings analyze fields (kept local to avoid import cycles). */
export function defaultAnalyzeSettings(): Record<string, unknown> {
  return {
    faceTier: "essential",
    cloudFaceProvider: "ollama",
    cloudFaceEndpoint: "",
    cloudFaceModel: "qwen3.8:27b",
    nsfwEnabled: true,
    nsfwThreshold: 0.7,
    videoFaceMode: "poster",
    minSceneTagConfidence: 0.25,
    likenessPreset: "balanced",
    likenessPresets: [] as string[],
    autoAssignFaces: false,
    faceMatchMinScore: 0.48,
    faceMatchMinMargin: 0.12,
    faceClusterThreshold: 0.55,
    faceAutoAssignPreset: "balanced",
    faceAutoAssignMinScore: 0.48,
    faceAutoAssignMinMargin: 0.12,
    facePlaceholderAutoCreate: false,
    autoAnalyzeOnScan: false,
    captionEndpoint: "",
    captionModel: "qwen3.8:27b",
    captionVisionModel: "qwen3.8:27b",
    captionPrompt: "",
    captionProvider: "openai",
    awsRegion: "us-east-1",
    azureFaceEndpoint: "",
  };
}

export function isAnalyzeSettingKey(key: string): key is AnalyzeSettingKey {
  return ANALYZE_KEY_SET.has(key);
}

export function pickAnalyzeSettings(source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ANALYZE_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
  }
  return out;
}

export function stripAnalyzeSettings<T extends Record<string, unknown>>(source: T): T {
  const out = { ...source };
  for (const key of ANALYZE_SETTING_KEYS) delete out[key];
  return out;
}

function normalizeCaptionProvider(raw: unknown, endpoint: unknown): string {
  const provider = typeof raw === "string" ? raw.trim() : "";
  const url = typeof endpoint === "string" ? endpoint : "";
  if (provider === "none" || provider === "ollama" || provider === "openai") return provider;
  if (provider === "remote") return /11434/.test(url) ? "ollama" : "openai";
  return "openai";
}

function scoreAnalyzeCandidate(settings: Record<string, unknown>): number {
  let score = 0;
  if (typeof settings.captionEndpoint === "string" && settings.captionEndpoint.trim()) score += 100;
  if (settings.captionProvider && settings.captionProvider !== "none") score += 20;
  if (settings.faceTier === "enhanced" || settings.faceTier === "cloud") score += 10;
  if (settings.nsfwEnabled !== false) score += 5;
  if (settings.captionApiKeyPtr || settings.remoteLlmApiKeyPtr) score += 15;
  return score;
}

/** One-time: promote the richest profile analyze config into deployment_setting. */
export function ensureAnalyzeSettingsMigrated(db: DeploymentDb): void {
  const existing = getSetting(db, ANALYZE_SETTINGS_KEY);
  if (existing.trim()) return;

  const rows = db.prepare(`SELECT profile_id, json FROM profile_setting`).all() as Array<{
    profile_id: string;
    json: string;
  }>;
  let best: Record<string, unknown> = {};
  let bestScore = -1;
  for (const row of rows) {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(row.json) as Record<string, unknown>;
    } catch {
      continue;
    }
    const candidate = pickAnalyzeSettings(parsed);
    const score = scoreAnalyzeCandidate(candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }

  const merged = {
    ...defaultAnalyzeSettings(),
    ...best,
  };
  merged.captionProvider = normalizeCaptionProvider(merged.captionProvider, merged.captionEndpoint);
  setSetting(db, ANALYZE_SETTINGS_KEY, JSON.stringify(merged));

  // Strip analyze keys from profiles so they cannot drift per-profile.
  const update = db.prepare(`UPDATE profile_setting SET json = ? WHERE profile_id = ?`);
  for (const row of rows) {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(row.json) as Record<string, unknown>;
    } catch {
      continue;
    }
    update.run(JSON.stringify(stripAnalyzeSettings(parsed)), row.profile_id);
  }
}

export function loadAnalyzeSettings(db: DeploymentDb): Record<string, unknown> {
  ensureAnalyzeSettingsMigrated(db);
  const raw = getSetting(db, ANALYZE_SETTINGS_KEY);
  let parsed: Record<string, unknown> = {};
  if (raw.trim()) {
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  }
  const merged = {
    ...defaultAnalyzeSettings(),
    ...pickAnalyzeSettings(parsed),
  };
  merged.captionProvider = normalizeCaptionProvider(merged.captionProvider, merged.captionEndpoint);
  return merged;
}

export function saveAnalyzeSettings(db: DeploymentDb, settings: Record<string, unknown>): void {
  const merged = {
    ...defaultAnalyzeSettings(),
    ...pickAnalyzeSettings(settings),
  };
  merged.captionProvider = normalizeCaptionProvider(merged.captionProvider, merged.captionEndpoint);
  setSetting(db, ANALYZE_SETTINGS_KEY, JSON.stringify(merged));
}

export function patchAnalyzeSettings(
  db: DeploymentDb,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next = {
    ...loadAnalyzeSettings(db),
    ...pickAnalyzeSettings(patch),
  };
  saveAnalyzeSettings(db, next);
  return loadAnalyzeSettings(db);
}
