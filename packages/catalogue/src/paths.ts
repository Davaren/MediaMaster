import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function defaultDataDir(): string {
  if (process.env.MEDIAMASTER_DATA_DIR) return process.env.MEDIAMASTER_DATA_DIR;
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "MediaMaster");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "MediaMaster");
  }
  return path.join(os.homedir(), ".media-master");
}

export function ensureDataLayout(root: string): void {
  for (const sub of [
    "profiles",
    "catalogs",
    "caches",
    "backup-cache",
    "models",
    "holding",
    "diagnostics",
  ]) {
    fs.mkdirSync(path.join(root, sub), { recursive: true });
  }
}

export function catalogMediaRoot(dataDir: string, catalogId: string, fallbackRoot: string, mediaRootMeta: string | null): string {
  if (mediaRootMeta && fs.existsSync(mediaRootMeta)) return mediaRootMeta;
  const cache = path.join(dataDir, "backup-cache", catalogId);
  if (mediaRootMeta === "cache" && fs.existsSync(cache)) return cache;
  return fallbackRoot;
}
