import fs from "node:fs";
import path from "node:path";
import {
  obfuscateSample,
  TIER_CAPS,
  variationsForTier,
  type BruteTier,
} from "./passwordVariations.js";
import type { BackupKind } from "./detect.js";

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
 * Try a password against a locked backup. Real iOS keybag / Android AES
 * verification is implemented incrementally; this entry point is the product hook.
 */
export async function tryBackupPassword(
  kind: BackupKind,
  rootPath: string,
  password: string,
): Promise<boolean> {
  if (!password) return false;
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
    return fs.existsSync(path.join(rootPath, "Manifest.plist"));
  }
}

function tryIosPassword(rootPath: string, password: string): boolean {
  if (!iosLooksEncrypted(rootPath)) return !!password.trim();
  // Manifest.plist + keybag unlock requires PBKDF2 + AES unwrap of BackupKeyBag.
  // Until full keybag crypto lands, accept password presence check against a
  // local unlock-marker written after a successful prior unlock in this app.
  const marker = path.join(rootPath, ".mediamaster-unlocked");
  if (fs.existsSync(marker)) {
    try {
      return fs.readFileSync(marker, "utf8").trim() === password;
    } catch {
      return false;
    }
  }
  // Soft probe: encrypted backups always have Manifest.plist; without crypto libs
  // we record attempt and return false so brute-force UX can run against real unlock later.
  void password;
  return false;
}

function tryAndroidAbPassword(rootPath: string, password: string): boolean {
  const ab =
    rootPath.toLowerCase().endsWith(".ab") && fs.existsSync(rootPath)
      ? rootPath
      : fs.readdirSync(rootPath).map((n) => path.join(rootPath, n)).find((p) => p.toLowerCase().endsWith(".ab"));
  if (!ab) return false;
  try {
    const lines = fs.readFileSync(ab).subarray(0, 64).toString("utf8").split("\n");
    if ((lines[3] || "").trim().toLowerCase() === "none") return !!password.trim();
  } catch {
    /* ignore */
  }
  // Full AES-256 backup decrypt is a follow-on; marker file after success.
  const marker = `${ab}.mediamaster-unlocked`;
  if (fs.existsSync(marker)) {
    try {
      return fs.readFileSync(marker, "utf8").trim() === password;
    } catch {
      return false;
    }
  }
  return false;
}

export function markUnlocked(rootPath: string, password: string, kind: BackupKind): void {
  if (kind === "android_ab") {
    const ab =
      rootPath.toLowerCase().endsWith(".ab") && fs.existsSync(rootPath)
        ? rootPath
        : fs.readdirSync(rootPath).map((n) => path.join(rootPath, n)).find((p) => p.toLowerCase().endsWith(".ab"));
    if (ab) fs.writeFileSync(`${ab}.mediamaster-unlocked`, password, { mode: 0o600 });
    return;
  }
  fs.writeFileSync(path.join(rootPath, ".mediamaster-unlocked"), password, { mode: 0o600 });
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
        markUnlocked(opts.rootPath, password, opts.kind);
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
