import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { newId } from "@mediamaster/shared";
import { DEPLOYMENT_SCHEMA } from "./schema.js";

export type DeploymentDb = Database.Database;

const DEFAULT_SETTINGS: Record<string, string> = {
  auth_required: "false",
  bind_address: "127.0.0.1",
  idle_timeout_ms: String(7 * 24 * 60 * 60 * 1000),
  absolute_timeout_ms: String(30 * 24 * 60 * 60 * 1000),
  anonymous_local_only: "true",
  public_port: "8787",
  shared_secret_ptr: "",
  automation_profile_id: "",
};

export function openDeploymentDb(dataDir: string): DeploymentDb {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, "deployment.sqlite"));
  db.exec(DEPLOYMENT_SCHEMA);
  ensureColumn(db, "oauth_transaction", "return_origin", "TEXT");
  ensureColumn(db, "profile_mount", "parent_mount_id", "TEXT");
  seedDefaults(db);
  return db;
}

function ensureColumn(db: DeploymentDb, table: string, column: string, decl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}

function seedDefaults(db: DeploymentDb): void {
  const upsert = db.prepare(
    `INSERT INTO deployment_setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING`,
  );
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) upsert.run(k, v);

  for (const id of ["google", "facebook", "azure"] as const) {
    db.prepare(
      `INSERT INTO oauth_provider(id, enabled) VALUES (?, 0) ON CONFLICT(id) DO NOTHING`,
    ).run(id);
  }

  const local = db.prepare(`SELECT id FROM profile WHERE account_id IS NULL LIMIT 1`).get() as
    | { id: string }
    | undefined;
  if (!local) {
    const id = newId();
    db.prepare(
      `INSERT INTO profile(id, account_id, name, role, restriction, restriction_lock, created_at)
       VALUES (?, NULL, ?, 'editor', 'block_nsfw', 0, ?)`,
    ).run(id, "Local profile", Date.now());
    db.prepare(`INSERT INTO profile_setting(profile_id, json) VALUES (?, ?)`).run(
      id,
      JSON.stringify(defaultProfileSettings()),
    );
  }
}

export function defaultProfileSettings() {
  return {
    theme: "system",
    hideLiveCompanions: true,
    scanOnLoad: false,
    preserveAppleOriginals: true,
    embedOnSave: false,
    writeGps: false,
    watchEnabled: true,
    ignorePatterns: ["Thumbs.db", "@eaDir", ".DS_Store", "desktop.ini", ".thumbnails"],
    recentlyDeletedRetentionDays: 30,
    uploadDuplicatePolicy: "skip",
    viewMode: "grid",
    hammingThreshold: 8,
    faceTier: "essential" as "essential" | "enhanced" | "cloud",
    /** ollama (local OpenAI-compatible) | aws-rekognition | azure-face */
    cloudFaceProvider: "ollama" as "ollama" | "aws-rekognition" | "azure-face",
    /** OpenAI-compatible base URL for cloud face detection; falls back to captionEndpoint */
    cloudFaceEndpoint: "",
    cloudFaceModel: "qwen3.8:27b",
    nsfwEnabled: true,
    nsfwThreshold: 0.7,
    videoFaceMode: "poster" as "off" | "poster" | "multi-sample",
    minSceneTagConfidence: 0.25,
    likenessPreset: "balanced",
    likenessPresets: [] as string[],
    autoAssignFaces: false,
    autoAnalyzeOnScan: false,
    captionEndpoint: "",
    captionModel: "qwen3.8:27b",
    captionVisionModel: "qwen3.8:27b",
    captionPrompt: "",
    /** openai | ollama | none — OpenAI-compatible caption / vision endpoint */
    captionProvider: "openai",
    /** comfyui | openai | xai */
    imageGenProvider: "comfyui" as "comfyui" | "openai" | "xai",
    /** comfyui | openai | xai */
    videoGenProvider: "comfyui" as "comfyui" | "openai" | "xai",
    assistantEnabled: true,
    assistantConfirmDestructive: true,
    assistantSearch: true,
    assistantChat: true,
    assistantImage: true,
    assistantVideo: true,
    assistantAutoSpeak: false,
    assistantToolQuery: true,
    assistantToolDescribe: true,
    assistantToolList: true,
    assistantToolGenerate: true,
    assistantToolAction: true,
    assistantChatUrl: "http://127.0.0.1:11434/v1",
    assistantChatModel: "qwen3.8:27b",
    assistantVisionModel: "",
    agentPrompt: "",
    comfyImageUrl: "http://127.0.0.1:8188",
    comfyImageModel: "qwen-rapid-aio",
    comfyImageCheckpoint: "",
    comfyImageWorkflowPath: "",
    comfyImageNodeMapping: "",
    comfyVideoUrl: "http://127.0.0.1:8188",
    comfyVideoModel: "minimax-h3",
    comfyVideoCheckpoint: "",
    comfyVideoReferenceCheckpoint: "",
    comfyVideoClip: "",
    comfyVideoVae: "",
    comfyVideoClipVision: "",
    comfyVideoWorkflowPath: "",
    comfyVideoNodeMapping: "",
    awsRegion: "us-east-1",
    azureFaceEndpoint: "",
    placesNominatimUrl: "https://nominatim.openstreetmap.org",
    placesGeocodingEnabled: true,
    mobileAutoUpload: false,
    mobileAutoUploadUnmeteredOnly: true,
  };
}

export function getSetting(db: DeploymentDb, key: string): string {
  const row = db.prepare(`SELECT value FROM deployment_setting WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? "";
}

export function setSetting(db: DeploymentDb, key: string, value: string): void {
  db.prepare(
    `INSERT INTO deployment_setting(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

export function getLocalDefaultProfileId(db: DeploymentDb): string {
  const row = db.prepare(`SELECT id FROM profile WHERE account_id IS NULL LIMIT 1`).get() as {
    id: string;
  };
  return row.id;
}
