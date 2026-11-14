import fs from "node:fs";
import path from "node:path";
import {
  obfuscateSample,
  TIER_CAPS,
  variationsForTier,
  type BruteTier,
} from "./passwordVariations.js";
import type { BackupKind } from "./detect.js";
import { checkAbPassword, isAbEncrypted, readAbHeader } from "./androidAb.js";
import { findAndroidAb } from "./detect.js";
import { tryUnlockIosKeybag } from "./iosKeybag.js";

export type UnlockCheckpoint = {
  locationId: string;
  tier: BruteTier;
  tried: number;
  total: number;
  status: "running" | "paused" | "cancelled" | "done";
  seedFingerprint: string;
  updatedAt: number;
};

export type UnlockProgress = {
  tier: BruteTier;
  tried: number;
  total: number;
  currentSample?: string;
};

export type UnlockOutcome =
  | { found: true; password: string; tried: number; tier: BruteTier }
  | { found: false; paused: true; tried: number; total: number; tier: BruteTier }
  | { found: false; cancelled: true; tried: number; total: number; tier: BruteTier }
  | { found: false; tried: number; total: number; tier: BruteTier };

/**
 * Try a password against a locked backup using format-native verifiers.
 * Does not write anything into the backup directory.
 */
export async function tryBackupPassword(
  kind: BackupKind,
  rootPath: string,
  password: string,
): Promise<boolean> {
  if (kind === "ios" || kind === "ios_legacy") {
    return tryIosPassword(rootPath, password);
  }
  if (kind === "android_ab") {
    return tryAndroidAbPassword(rootPath, password);
  }
  return true;
}

function iosLooksEncrypted(rootPath: string): boolean {
  try {
    const plist = fs.readFileSync(path.join(rootPath, "Manifest.plist"));
    const text = plist.toString("latin1");
    return /IsEncrypted[\s\S]{0,40}true/i.test(text) || text.includes("BackupKeyBag");
  } catch {
    return false;
  }
}

function tryIosPassword(rootPath: string, password: string): boolean {
  if (!iosLooksEncrypted(rootPath)) return true;
  if (!password) return false;
  return tryUnlockIosKeybag(rootPath, password);
}

function tryAndroidAbPassword(rootPath: string, password: string): boolean {
  const ab = findAndroidAb(rootPath);
  if (!ab) return false;
  try {
    if (!isAbEncrypted(ab)) return true;
  } catch {
    try {
      const header = readAbHeader(ab);
      if (header.encryption === "none") return true;
    } catch {
      return false;
    }
  }
  if (!password) return false;
  return checkAbPassword(ab, password);
}

/** @deprecated No longer writes into the backup; kept for call-site compatibility. */
export function markUnlocked(_rootPath: string, _password: string, _kind: BackupKind): void {
  /* unlock state lives in catalog meta + encrypted password store */
}

export async function runBruteForce(opts: {
  kind: BackupKind;
  rootPath: string;
  seeds: string[];
  tiers?: BruteTier[];
  checkpoint?: UnlockCheckpoint | null;
  shouldCancel: () => boolean;
  shouldPause: () => boolean;
  onProgress: (p: UnlockProgress) => void;
}): Promise<UnlockOutcome> {
  const tiers = opts.tiers ?? (["exact", "moderate", "aggressive"] as BruteTier[]);
  let tried = opts.checkpoint?.tried ?? 0;
  let startTier = tiers;
  if (opts.checkpoint?.tier) {
    const idx = tiers.indexOf(opts.checkpoint.tier);
    if (idx >= 0) startTier = tiers.slice(idx);
  }

  for (const tier of startTier) {
    const candidates = variationsForTier(opts.seeds, tier, TIER_CAPS[tier]);
    const total = candidates.length;
    let i = tier === opts.checkpoint?.tier ? opts.checkpoint.tried % Math.max(total, 1) : 0;
    for (; i < candidates.length; i++) {
      if (opts.shouldCancel()) {
        return { found: false, cancelled: true, tried, total, tier };
      }
      if (opts.shouldPause()) {
        return { found: false, paused: true, tried, total, tier };
      }
      const password = candidates[i]!;
      opts.onProgress({
        tier,
        tried,
        total,
        currentSample: obfuscateSample(password),
      });
      const ok = await tryBackupPassword(opts.kind, opts.rootPath, password);
      tried += 1;
      if (ok) {
        return { found: true, password, tried, tier };
      }
    }
  }
  return {
    found: false,
    tried,
    total: tried,
    tier: startTier[startTier.length - 1] ?? "aggressive",
  };
}

export function seedFingerprint(seeds: string[]): string {
  return seeds
    .map((s) => s.trim())
    .filter(Boolean)
    .sort()
    .join("\u0000");
}
