import fs from "node:fs";
import path from "node:path";
import type { CatalogDb } from "./db/catalog.js";
import { cacheDir } from "./db/catalog.js";

export type CacheCategory =
  | "thumbnails"
  | "heic"
  | "video"
  | "motion"
  | "face-crops"
  | "backup-cache"
  | "models"
  | "memory"
  | "edited";

export function clearCacheCategory(
  dataDir: string,
  catalogDb: CatalogDb,
  catalogId: string,
  category: string,
): void {
  const cacheRoot = path.join(dataDir, "caches", catalogId);
  switch (category as CacheCategory) {
    case "thumbnails": {
      const dir = cacheDir(dataDir, catalogId);
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (name.endsWith(".jpg")) fs.rmSync(path.join(dir, name), { force: true });
      }
      catalogDb.prepare(`UPDATE file SET has_thumb = 0, thumb_failed = 0`).run();
      break;
    }
    case "heic":
      rmDir(path.join(cacheRoot, "heic"));
      break;
    case "video":
      rmDir(path.join(cacheRoot, "video"));
      rmDir(path.join(cacheRoot, "video-posters"));
      break;
    case "motion":
      rmDir(path.join(cacheRoot, "motion"));
      break;
    case "face-crops":
      rmDir(path.join(cacheRoot, "faces"));
      break;
    case "backup-cache":
      rmDir(path.join(cacheRoot, "backup"));
      break;
    case "models":
      rmDir(path.join(dataDir, "models"));
      break;
    case "memory":
      rmDir(path.join(dataDir, "memory"));
      break;
    case "edited":
      rmDir(path.join(cacheRoot, "edited"));
      break;
    default:
      rmDir(path.join(cacheRoot, category));
  }
}

function rmDir(dir: string): void {
  if (!fs.existsSync(dir)) return;
  fs.rmSync(dir, { recursive: true, force: true });
}