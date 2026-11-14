import fs from "node:fs";
import path from "node:path";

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
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return null;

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
  // Do not list every name in a photo folder; a full readdir blocks the catalogue.
  if (
    has("Takeout") ||
    has("Mail") ||
    (has("Contacts") && has("Calendar")) ||
    dirHasMatch(root, (name) => /^takeout-/i.test(name), 200)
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

  // Modern iOS Finder/iTunes backup
  if (has("Manifest.db") && (has("Info.plist") || has("Manifest.plist"))) {
    markers.push("Manifest.db");
    const locked = has("Manifest.plist") && looksEncryptedIos(root);
    return {
      kind: "ios",
      indexesLibraryMedia: true,
      locked,
      label: locked ? "iOS backup (locked)" : "iOS backup",
      markers,
    };
  }

  // Legacy iOS mbdb
  if (has("Manifest.mbdb") && has("Manifest.mbdx")) {
    markers.push("Manifest.mbdb");
    return {
      kind: "ios_legacy",
      indexesLibraryMedia: true,
      locked: false,
      label: "iOS backup (legacy)",
      markers,
    };
  }

  // Android .ab file sitting in folder or path itself is .ab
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

  // Extracted Android tree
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
      (has("DCIM") && (has("Android") || has("WhatsApp")));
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

function looksEncryptedIos(root: string): boolean {
  try {
    const plist = fs.readFileSync(path.join(root, "Manifest.plist"));
    // Heuristic: encrypted backups include IsEncrypted / BackupKeyBag
    const text = plist.toString("latin1");
    return /IsEncrypted[\s\S]{0,40}true/i.test(text) || text.includes("BackupKeyBag");
  } catch {
    return false;
  }
}

export function findAndroidAb(root: string): string | null {
  if (root.toLowerCase().endsWith(".ab") && fs.existsSync(root) && fs.statSync(root).isFile()) {
    return root;
  }
  let found: string | null = null;
  dirHasMatch(root, (name) => {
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
  }, 200);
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
 */
export async function findNestedBackupRoots(
  folderPath: string,
  opts: { maxDepth?: number; limit?: number; includeRoot?: boolean } = {},
): Promise<Array<{ path: string; detection: BackupDetection }>> {
  const root = path.resolve(folderPath);
  const maxDepth = opts.maxDepth ?? 4;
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
    if (depth >= maxDepth) continue;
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
      let st: fs.Stats;
      try {
        st = fs.lstatSync(child);
      } catch {
        continue;
      }
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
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
