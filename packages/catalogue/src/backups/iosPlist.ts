import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/**
 * Read Manifest.plist IsEncrypted. BackupKeyBag alone is not enough —
 * unencrypted backups still include that key with an empty bag.
 */
export function iosBackupIsEncrypted(backupRoot: string): boolean {
  const plistPath = path.join(backupRoot, "Manifest.plist");
  if (!fs.existsSync(plistPath)) return false;
  let buf: Buffer;
  try {
    buf = fs.readFileSync(plistPath);
  } catch {
    return false;
  }
  try {
    const bplist = require("bplist-parser") as {
      parseBuffer: (data: Buffer) => unknown[];
    };
    const parsed = bplist.parseBuffer(buf);
    const root = parsed?.[0] as { IsEncrypted?: boolean } | undefined;
    if (typeof root?.IsEncrypted === "boolean") return root.IsEncrypted;
  } catch {
    /* XML or malformed binary — fall through */
  }
  const text = buf.toString("utf8");
  if (/<key>\s*IsEncrypted\s*<\/key>\s*<true\s*\/>/i.test(text)) return true;
  if (/<key>\s*IsEncrypted\s*<\/key>\s*<false\s*\/>/i.test(text)) return false;
  // Binary plist heuristic: only treat as encrypted when true follows closely.
  return /IsEncrypted[\s\S]{0,40}true/i.test(buf.toString("latin1"));
}

/**
 * Prefer Info.plist / Manifest.plist Device Name for mount labels.
 * Handles binary and XML plists; returns null when missing or unreadable.
 */
export function readIosDeviceName(backupRoot: string): string | null {
  for (const name of ["Info.plist", "Manifest.plist"] as const) {
    const plistPath = path.join(backupRoot, name);
    if (!fs.existsSync(plistPath)) continue;
    let buf: Buffer;
    try {
      buf = fs.readFileSync(plistPath);
    } catch {
      continue;
    }
    const fromObj = deviceNameFromRecord(parsePlistRecord(buf));
    if (fromObj) return fromObj;
    const fromXml = deviceNameFromXml(buf.toString("utf8"));
    if (fromXml) return fromXml;
  }
  return null;
}

function parsePlistRecord(buf: Buffer): Record<string, unknown> | null {
  if (buf.length < 6 || buf.subarray(0, 6).toString("ascii") !== "bplist") return null;
  try {
    const bplist = require("bplist-parser") as {
      parseBuffer: (data: Buffer) => unknown[];
    };
    const root = bplist.parseBuffer(buf)?.[0];
    return root && typeof root === "object" ? (root as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function deviceNameFromRecord(record: Record<string, unknown> | null): string | null {
  if (!record) return null;
  for (const key of ["Device Name", "DeviceName"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function deviceNameFromXml(text: string): string | null {
  const match = text.match(
    /<key>\s*Device\s*Name\s*<\/key>\s*<string>([^<]*)<\/string>/i,
  );
  const value = match?.[1]?.trim();
  return value || null;
}
