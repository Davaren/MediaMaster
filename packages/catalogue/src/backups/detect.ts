import fs from "node:fs";
import path from "node:path";
import { iosBackupIsEncrypted, readIosDeviceName } from "./iosPlist.js";

export type BackupKind =
  | "ios"
  | "ios_legacy"
  | "android_ab"
  | "android_tree"
  | "smart_switch"
  | "takeout"
  | "icloud_stub";

export type BackupDetection = {
  kind: BackupKind;
  indexesLibraryMedia: boolean;
  locked: boolean;
  label: string;
  markers: string[];
};

/**
 * Detect phone-backup / export kind by on-disk markers (spec §5.2).
 * Documented formats only — no OEM SDKs.
 */
export function detectBackupRoot(rootPath: string): BackupDetection | null {
  const root = path.resolve(rootPath);
  if (!fs.existsSync(root)) return null;

  const st = fs.statSync(root);
  // Direct path to an Android backup archive
  if (st.isFile() && root.toLowerCase().endsWith(".ab")) {
    const locked = isAndroidAbEncrypted(root);
    return {
      kind: "android_ab",
      indexesLibraryMedia: true,
      locked,
      label: locked ? "Android backup (locked)" : "Android backup (.ab)",
      markers: [path.basename(root)],
    };
  }
  if (!st.isDirectory()) return null;

  const has = (...parts: string[]) => fs.existsSync(path.join(root, ...parts));
  const markers: string[] = [];

  // Local iCloud cache stub — marker only, no media index, no network
  if (has("Status.plist") && (has("Mobile Documents") || has("com~apple~CloudDocs"))) {
    markers.push("Status.plist");
    return {
      kind: "icloud_stub",
      indexesLibraryMedia: false,
      locked: false,
      label: "iCloud cache (stub)",
      markers,
    };
  }

  // Google Takeout — structured data only (contacts/calendar/mail/Keep).
  // Prefer explicit Takeout markers; require Mail+Contacts+Calendar together so a
  // lone Mail folder cannot steal an iOS/Android tree.
  if (
    has("Takeout") ||
    dirHasMatch(root, (name) => /^takeout-/i.test(name), 200) ||
    (has("Mail") && has("Contacts") && has("Calendar"))
  ) {
    markers.push("Takeout");
    return {
      kind: "takeout",
      indexesLibraryMedia: false,
      locked: false,
      label: "Google Takeout",
      markers,
    };
  }

  // Samsung Smart Switch export
  if (has("SmartSwitch") || has("SM_") || has("sec_backup") || has("backupHistoryInfo.xml")) {
    markers.push("SmartSwitch");
    return {
      kind: "smart_switch",
      indexesLibraryMedia: true,
      locked: false,
      label: "Samsung Smart Switch",
      markers,
    };
  }

  // Modern iOS Finder/iTunes backup (Manifest.db + any status/info plist)
  if (has("Manifest.db") && (has("Info.plist") || has("Manifest.plist") || has("Status.plist"))) {
    markers.push("Manifest.db");
    const locked = iosBackupIsEncrypted(root);
    return {
      kind: "ios",
      indexesLibraryMedia: true,
      locked,
      label: iosBackupLabel(root, locked, "iOS backup"),
      markers,
    };
  }

  // Legacy iOS mbdb — Manifest.mbdx was only present on some early builds;
  // real iTunes backups often ship Manifest.mbdb + Info/Manifest.plist alone.
  if (
    has("Manifest.mbdb") &&
    (has("Info.plist") || has("Manifest.plist") || has("Manifest.mbdx") || has("Status.plist"))
  ) {
    markers.push("Manifest.mbdb");
    const locked = iosBackupIsEncrypted(root);
    return {
      kind: "ios_legacy",
      indexesLibraryMedia: true,
      locked,
      label: iosBackupLabel(root, locked, "iOS backup (legacy)"),
      markers,
    };
  }

  // Very old iOS: .mdinfo / .mdbackup sidecars next to blobs
  if (
    (has("Info.plist") || has("Manifest.plist") || has("Status.plist")) &&
    dirHasMatch(root, (name) => /\.(mdinfo|mdbackup)$/i.test(name), 500)
  ) {
    markers.push("mdinfo");
    const locked = iosBackupIsEncrypted(root);
    return {
      kind: "ios_legacy",
      indexesLibraryMedia: true,
      locked,
      label: iosBackupLabel(root, locked, "iOS backup (legacy)"),
      markers,
    };
  }

  // Android .ab file sitting in folder
  const abFile = findAndroidAb(root);
  if (abFile) {
    markers.push(path.basename(abFile));
    const locked = isAndroidAbEncrypted(abFile);
    return {
      kind: "android_ab",
      indexesLibraryMedia: true,
      locked,
      label: locked ? "Android backup (locked)" : "Android backup (.ab)",
      markers,
    };
  }

  // Extracted Android tree / ADB backup extract / OEM copies
  if (
    has("data") ||
    has("apps") ||
    has("shared") ||
    has("com.android.providers.media") ||
    has("DCIM")
  ) {
    const androidish =
      has(path.join("data", "data")) ||
      has("apps") ||
      has("shared") ||
      (has("DCIM") && (has("Android") || has("WhatsApp") || has("Download"))) ||
      has("com.android.providers.telephony") ||
      has("com.android.providers.contacts");
    if (androidish || has("backup.ab") || has("_manifest")) {
      markers.push("android-tree");
      return {
        kind: "android_tree",
        indexesLibraryMedia: true,
        locked: false,
        label: "Android folder tree",
        markers,
      };
    }
  }

  return null;
}

/** Prefer the device/phone name from Info.plist when labeling iOS backups. */
function iosBackupLabel(root: string, locked: boolean, fallback: string): string {
  const deviceName = readIosDeviceName(root);
  const base = deviceName || fallback;
  return locked ? `${base} (locked)` : base;
}

export function findAndroidAb(root: string): string | null {
  if (root.toLowerCase().endsWith(".ab") && fs.existsSync(root) && fs.statSync(root).isFile()) {
    return root;
  }
  let found: string | null = null;
  dirHasMatch(
    root,
    (name) => {
      if (!name.toLowerCase().endsWith(".ab")) return false;
      const p = path.join(root, name);
      try {
        if (fs.statSync(p).isFile()) {
          found = p;
          return true;
        }
      } catch {
        /* ignore */
      }
      return false;
    },
    200,
  );
  return found;
}

function isAndroidAbEncrypted(abPath: string): boolean {
  try {
    // Lazy import avoided — keep detect free of extract deps; parse header inline.
    const fd = fs.openSync(abPath, "r");
    const buf = Buffer.alloc(256);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const lines = buf.subarray(0, n).toString("utf8").split("\n");
    if ((lines[0] || "").trim() !== "ANDROID BACKUP") return false;
    return (lines[3] || "").trim().toLowerCase() !== "none";
  } catch {
    return false;
  }
}

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "$recycle.bin",
  "system volume information",
  "windows",
  "program files",
  "program files (x86)",
]);

/**
 * Find phone-backup / export roots under a folder mount (spec §5.2 nested mounts).
 * Includes the folder itself when it is a backup, plus descendants up to maxDepth.
 * maxDepth 0 (default) means uncapped.
 */
export async function findNestedBackupRoots(
  folderPath: string,
  opts: { maxDepth?: number; limit?: number; includeRoot?: boolean } = {},
): Promise<Array<{ path: string; detection: BackupDetection }>> {
  const root = path.resolve(folderPath);
  const maxDepth = opts.maxDepth ?? 0;
  const limit = opts.limit ?? 50;
  const includeRoot = opts.includeRoot !== false;
  const out: Array<{ path: string; detection: BackupDetection }> = [];
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return out;

  if (includeRoot) {
    const self = detectBackupRoot(root);
    if (self) {
      out.push({ path: root, detection: self });
      // Root is itself a backup — still look one level for sibling-style nests only if empty.
      // Prefer treating the mount as the backup; nested search continues for children.
    }
  }

  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length && out.length < limit) {
    const { dir, depth } = queue.shift()!;
    // Let browse/query requests run. A deep sync walk resets those connections.
    await new Promise((r) => setImmediate(r));
    if (maxDepth > 0 && depth >= maxDepth) continue;
    let names: string[];
    try {
      names = readDirCapped(dir, 5000);
    } catch {
      continue;
    }
    for (const name of names) {
      if (out.length >= limit) break;
      if (SKIP_DIR_NAMES.has(name.toLowerCase())) continue;
      const child = path.join(dir, name);
      let childSt: fs.Stats;
      try {
        childSt = fs.lstatSync(child);
      } catch {
        continue;
      }
      if (childSt.isSymbolicLink() || !childSt.isDirectory()) continue;
      const hit = detectBackupRoot(child);
      if (hit) {
        // Avoid duplicating the root entry
        if (path.resolve(child) !== root) out.push({ path: child, detection: hit });
        // Do not descend into an identified backup tree
        continue;
      }
      queue.push({ dir: child, depth: depth + 1 });
    }
  }
  return out;
}

/** Read up to `cap` names so one giant folder cannot pin the catalogue process. */
function readDirCapped(dir: string, cap: number): string[] {
  const names: string[] = [];
  const handle = fs.opendirSync(dir);
  try {
    let ent: fs.Dirent | null;
    while (names.length < cap && (ent = handle.readSync())) names.push(ent.name);
  } finally {
    handle.closeSync();
  }
  return names;
}

function dirHasMatch(dir: string, test: (name: string) => boolean, cap: number): boolean {
  try {
    for (const name of readDirCapped(dir, cap)) {
      if (test(name)) return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}
