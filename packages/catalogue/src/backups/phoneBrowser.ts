import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { CatalogDb } from "../db/catalog.js";
import { findAndroidAb, type BackupKind } from "./detect.js";
import { isAbEncrypted } from "./androidAb.js";
import type { PhoneBrowserCategory } from "./ios.js";
import { encryptedIosNeedsUnlock, resolveManifestDbPath, type IosDecryptContext } from "./iosDecrypt.js";
import { resolveLegacyMbdbFile } from "./iosLegacy.js";
import { iosBackupIsEncrypted } from "./iosPlist.js";
import { resolveCatalogMediaRoot } from "./materialize.js";
import { takeoutCategoryAvailability } from "./takeout.js";

export type PhoneCategoryStatus = {
  id: PhoneBrowserCategory;
  available: boolean;
  reason?: string;
};

export type PhoneBrowserPayload = {
  categories: PhoneCategoryStatus[];
  counts: { camera: number; messages: number; music: number };
};

const CATEGORY_ORDER: PhoneBrowserCategory[] = [
  "messages",
  "contacts",
  "calendar",
  "notes",
  "email",
  "calls",
  "voicemail",
  "web",
  "apps",
  "music",
  "camera",
];

export function backupPhoneBrowserCategories(
  rootPath: string,
  kind?: BackupKind,
): Record<PhoneBrowserCategory, boolean> {
  // Legacy boolean map for older callers.
  const payload = phoneBrowserPayload(null, rootPath, kind);
  const out = {} as Record<PhoneBrowserCategory, boolean>;
  for (const c of payload.categories) out[c.id] = c.available;
  return out;
}

export function phoneBrowserPayload(
  catalogDb: CatalogDb | null,
  rootPath: string,
  kind?: BackupKind,
  dataDir?: string,
  catalogId?: string,
  decrypt?: IosDecryptContext | null,
): PhoneBrowserPayload {
  const counts = catalogDb
    ? countSources(catalogDb)
    : { camera: 0, messages: 0, music: 0 };
  const mediaRoot =
    dataDir && catalogId
      ? resolveCatalogMediaRoot(
          dataDir,
          catalogId,
          rootPath,
          (
            catalogDb
              ?.prepare(`SELECT value FROM meta WHERE key = 'media_root'`)
              .get() as { value: string } | undefined
          )?.value ?? null,
        )
      : rootPath;

  if (encryptedIosNeedsUnlock(rootPath, decrypt?.password)) {
    const categories: PhoneCategoryStatus[] = CATEGORY_ORDER.map((id) => ({
      id,
      available: false,
      reason: "Encrypted iPhone backup must be unlocked before browsing phone data",
    }));
    return { categories, counts };
  }

  const flags = detectCategoryFlags(rootPath, mediaRoot, kind, counts, decrypt);
  const categories: PhoneCategoryStatus[] = CATEGORY_ORDER.map((id) => {
    const available = !!flags[id];
    return {
      id,
      available,
      reason: available ? undefined : reasonFor(id, kind),
    };
  });
  return { categories, counts };
}

function countSources(db: CatalogDb): { camera: number; messages: number; music: number } {
  const row = (source: string) =>
    (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM file WHERE missing = 0 AND backup_source = ?`,
        )
        .get(source) as { c: number }
    ).c;
  return { camera: row("camera"), messages: row("messages"), music: row("music") };
}

function detectCategoryFlags(
  rootPath: string,
  mediaRoot: string,
  kind: BackupKind | undefined,
  counts: { camera: number; messages: number; music: number },
  decrypt?: IosDecryptContext | null,
): Record<PhoneBrowserCategory, boolean> {
  if (kind === "icloud_stub") {
    return emptyFlags();
  }
  if (kind === "takeout") {
    const t = takeoutCategoryAvailability(rootPath);
    return {
      ...emptyFlags(),
      contacts: t.contacts,
      calendar: t.calendar,
      notes: t.notes,
      email: t.email,
      messages: t.messages,
      web: t.web,
      apps: t.apps,
    };
  }
  if (kind === "android_ab") {
    const ab = findAndroidAb(rootPath);
    if (ab && isAbEncrypted(ab) && !fs.existsSync(path.join(mediaRoot, ".ab-extract.json"))) {
      return emptyFlags();
    }
  }

  const flags = emptyFlags();
  flags.camera = counts.camera > 0 || fileExistsUnder(mediaRoot, /dcim|camera/i);
  flags.music = counts.music > 0 || fileExistsUnder(mediaRoot, /music|\.mp3|\.m4a/i);
  flags.messages =
    counts.messages > 0 ||
    openableDb(rootPath, mediaRoot, [/sms\.db$/i, /chat\.db$/i, /mmssms\.db$/i, /bugle.*\.db$/i], decrypt);
  flags.contacts = openableDb(
    rootPath,
    mediaRoot,
    [/AddressBook\.sqlitedb$/i, /contacts2?\.db$/i],
    decrypt,
  );
  flags.calendar = openableDb(
    rootPath,
    mediaRoot,
    [/Calendar\.sqlitedb$/i, /calendar\.db$/i],
    decrypt,
  );
  flags.notes = openableDb(rootPath, mediaRoot, [/NoteStore\.sqlite$/i, /notes/i, /keep/i], decrypt);
  flags.email = openableDb(rootPath, mediaRoot, [/EnvelopeIndex$/i, /mail/i, /gmail/i], decrypt);
  flags.calls = openableDb(
    rootPath,
    mediaRoot,
    [/CallHistory\.storedata$/i, /calllog/i, /calls\.db$/i],
    decrypt,
  );
  flags.voicemail = openableDb(rootPath, mediaRoot, [/voicemail/i], decrypt);
  flags.web = openableDb(
    rootPath,
    mediaRoot,
    [/History\.db$/i, /browser/i, /chrome/i],
    decrypt,
  );
  flags.apps =
    openableDb(rootPath, mediaRoot, [/ChatStorage\.sqlite$/i, /msgstore\.db$/i], decrypt) ||
    dirExists(mediaRoot, "apps") ||
    dirExists(mediaRoot, "AppDomain");
  return flags;
}

function emptyFlags(): Record<PhoneBrowserCategory, boolean> {
  return {
    messages: false,
    contacts: false,
    calendar: false,
    notes: false,
    email: false,
    calls: false,
    voicemail: false,
    web: false,
    apps: false,
    music: false,
    camera: false,
  };
}

function reasonFor(id: PhoneBrowserCategory, kind?: BackupKind): string {
  if (kind === "icloud_stub") return "iCloud stub has no local phone databases";
  if (kind === "takeout" && (id === "camera" || id === "music" || id === "calls" || id === "voicemail")) {
    return "Not available for Google Takeout";
  }
  return "Database or files not found in this backup";
}

function dirExists(root: string, name: string): boolean {
  return fs.existsSync(path.join(root, name));
}

function fileExistsUnder(root: string, re: RegExp, depth = 4): boolean {
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth: d } = queue.shift()!;
    if (d > depth) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (re.test(ent.name)) return true;
      if (ent.isDirectory() && d < depth) queue.push({ dir: path.join(dir, ent.name), depth: d + 1 });
    }
  }
  return false;
}

function openableDb(
  backupRoot: string,
  mediaRoot: string,
  patterns: RegExp[],
  decrypt?: IosDecryptContext | null,
): boolean {
  for (const root of [backupRoot, mediaRoot]) {
    if (findDbFile(root, patterns)) return true;
  }
  // iOS modern: resolve via Manifest.db (possibly decrypted)
  const manifest =
    decrypt && iosBackupIsEncrypted(backupRoot)
      ? resolveManifestDbPath(decrypt, backupRoot)
      : path.join(backupRoot, "Manifest.db");
  if (manifest && fs.existsSync(manifest)) {
    try {
      const db = new Database(manifest, { readonly: true, fileMustExist: true });
      try {
        for (const re of patterns) {
          const rows = db
            .prepare(`SELECT fileID, relativePath FROM Files WHERE relativePath IS NOT NULL LIMIT 2000`)
            .all() as Array<{ fileID: string; relativePath: string }>;
          for (const row of rows) {
            if (re.test(row.relativePath) || re.test(path.basename(row.relativePath))) {
              const candidates = [
                path.join(backupRoot, row.fileID.slice(0, 2), row.fileID),
                path.join(backupRoot, row.fileID),
              ];
              for (const disk of candidates) {
                if (!fs.existsSync(disk)) continue;
                try {
                  const probe = new Database(disk, { readonly: true, fileMustExist: true });
                  probe.close();
                  return true;
                } catch {
                  /* encrypted or not sqlite — treat as available when we can decrypt */
                  if (decrypt?.password && iosBackupIsEncrypted(backupRoot)) return true;
                }
              }
            }
          }
        }
      } finally {
        db.close();
      }
    } catch {
      /* fall through to legacy mbdb */
    }
  }
  // Legacy iTunes: hashed blobs via Manifest.mbdb
  const likes = patterns.map((re) => `%${stripRegexAnchors(re.source)}%`);
  for (const like of likes) {
    const disk = resolveLegacyMbdbFile(backupRoot, [like]);
    if (!disk) continue;
    try {
      const probe = new Database(disk, { readonly: true, fileMustExist: true });
      probe.close();
      return true;
    } catch {
      /* not sqlite */
    }
  }
  return false;
}

function stripRegexAnchors(source: string): string {
  return source.replace(/^\^/, "").replace(/\$$/, "").replace(/\\/g, "");
}

function findDbFile(root: string, patterns: RegExp[]): string | null {
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > 5) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isFile() && patterns.some((re) => re.test(ent.name) || re.test(full))) {
        return full;
      }
      if (ent.isDirectory() && depth < 5) queue.push({ dir: full, depth: depth + 1 });
    }
  }
  return null;
}
