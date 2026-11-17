import fs from "node:fs";
import path from "node:path";
import type { DiscoverEntry } from "../scan.js";
import { backupCacheDir, extractAbToDirectory } from "./androidAb.js";
import { classifyAndroidMediaPath } from "./classify.js";
import { findAndroidAb, type BackupKind } from "./detect.js";
import { iosHitsToDiscoverEntries, listIosManifestMedia } from "./ios.js";
import { listLegacyIosMedia } from "./iosLegacy.js";

export type MaterializeResult = {
  /** Directory discoverFolder opens files from. */
  mediaRoot: string;
  /** Pre-built entries (iOS). When set, walk is skipped. */
  entries?: DiscoverEntry[];
  /** When walking, classify each path. */
  classify?: (relativePath: string) => ReturnType<typeof classifyAndroidMediaPath>;
  /** Kinds that must not index library media. */
  skipLibraryMedia: boolean;
};

export type MaterializeOpts = {
  kind: BackupKind;
  backupRoot: string;
  dataDir: string;
  catalogId: string;
  password?: string;
  onProgress?: (message: string) => void;
};

/**
 * Produce a readable media root (and optional entry list) for the shared discover pipeline.
 */
export async function materializeBackupForScan(opts: MaterializeOpts): Promise<MaterializeResult> {
  const { kind, backupRoot, dataDir, catalogId } = opts;

  if (kind === "icloud_stub") {
    return { mediaRoot: backupRoot, skipLibraryMedia: true };
  }

  if (kind === "takeout") {
    // Index Takeout Photos / Drive media when present; still walk with classifier.
    return {
      mediaRoot: backupRoot,
      classify: classifyAndroidMediaPath,
      skipLibraryMedia: false,
    };
  }

  if (kind === "ios" || kind === "ios_legacy") {
    const hits =
      kind === "ios" ? listIosManifestMedia(backupRoot) : listLegacyIosMedia(backupRoot);
    return {
      mediaRoot: backupRoot,
      entries: iosHitsToDiscoverEntries(hits),
      skipLibraryMedia: false,
    };
  }

  if (kind === "android_ab") {
    const ab = findAndroidAb(backupRoot);
    if (!ab) {
      return {
        mediaRoot: backupRoot,
        classify: classifyAndroidMediaPath,
        skipLibraryMedia: false,
      };
    }
    const outDir = backupCacheDir(dataDir, catalogId);
    const { extractRoot } = await extractAbToDirectory({
      abPath: ab,
      outDir,
      password: opts.password,
      onProgress: opts.onProgress,
    });
    return {
      mediaRoot: extractRoot,
      classify: classifyAndroidMediaPath,
      skipLibraryMedia: false,
    };
  }

  if (kind === "android_tree" || kind === "smart_switch") {
    return {
      mediaRoot: backupRoot,
      classify: classifyAndroidMediaPath,
      skipLibraryMedia: false,
    };
  }

  return { mediaRoot: backupRoot, skipLibraryMedia: false };
}

export function mediaRootMetaValue(mediaRoot: string, backupRoot: string, dataDir: string, catalogId: string): string {
  const cache = backupCacheDir(dataDir, catalogId);
  if (path.resolve(mediaRoot) === path.resolve(cache)) return mediaRoot;
  if (path.resolve(mediaRoot) === path.resolve(backupRoot)) return backupRoot;
  return mediaRoot;
}

export function resolveCatalogMediaRoot(
  dataDir: string,
  catalogId: string,
  backupRoot: string,
  mediaRootMeta: string | null,
): string {
  if (mediaRootMeta && fs.existsSync(mediaRootMeta)) return mediaRootMeta;
  const cache = backupCacheDir(dataDir, catalogId);
  if (fs.existsSync(path.join(cache, ".ab-extract.json"))) return cache;
  return backupRoot;
}
