import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_IGNORE_NAMES,
  extensionOf,
  isRawExtension,
  isSupportedMediaName,
  kindFromExtension,
  newId,
  type TaskProgress,
} from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";
import type { BackupMediaSource } from "./backups/classify.js";

export type ScanHooks = {
  onProgress: (task: Partial<TaskProgress> & { phase: string }) => void;
  shouldCancel: () => boolean;
  isPaused: () => boolean;
};

/** Pre-resolved media entry (iOS manifest list, or any non-walk ingest). */
export type DiscoverEntry = {
  /** Path used to open bytes under rootPath. */
  relativePath: string;
  /** Display name (phone basename). */
  name: string;
  size: number;
  mtime: number;
  birthTime?: number;
  backupSource?: BackupMediaSource | null;
  originPath?: string | null;
  backupDomain?: string | null;
  backupFileId?: string | null;
  messageChatId?: string | null;
  messageId?: string | null;
};

export type DiscoverOptions = {
  ignorePatterns?: string[];
  /** When set, insert these rows instead of walking the filesystem. */
  entries?: DiscoverEntry[];
  /**
   * When walking, classify each relative path. Return null to skip.
   * When omitted, every supported media file is indexed with null backup_source.
   */
  classify?: (relativePath: string) => BackupMediaSource | null | undefined;
};

function shouldIgnore(name: string, ignore: string[]): boolean {
  return ignore.some((p) => p.toLowerCase() === name.toLowerCase());
}

async function waitWhilePaused(hooks: ScanHooks): Promise<boolean> {
  while (hooks.isPaused()) {
    if (hooks.shouldCancel()) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
  return !hooks.shouldCancel();
}

function upsertFile(
  db: CatalogDb,
  entry: {
    relativePath: string;
    name: string;
    size: number;
    mtime: number;
    birthTime: number;
    backupSource?: BackupMediaSource | null;
    originPath?: string | null;
    backupDomain?: string | null;
    backupFileId?: string | null;
    messageChatId?: string | null;
    messageId?: string | null;
  },
): { id: string; inserted: boolean } {
  const ext = extensionOf(entry.name);
  const kind = kindFromExtension(ext);
  if (!kind) throw new Error(`unsupported: ${entry.name}`);

  const selectExisting = db.prepare(`SELECT id, size, mtime FROM file WHERE relative_path = ?`);
  const existing = selectExisting.get(entry.relativePath) as
    | { id: string; size: number; mtime: number }
    | undefined;
  const id = existing?.id ?? newId();
  db.prepare(
    `INSERT INTO file(
       id, relative_path, name, extension, kind, size, mtime, birth_time,
       is_raw, missing, has_thumb, enriched, backup_source,
       origin_path, backup_domain, backup_file_id, message_chat_id, message_id
     ) VALUES (
       @id, @relative_path, @name, @extension, @kind, @size, @mtime, @birth_time,
       @is_raw, 0, 0, 0, @backup_source,
       @origin_path, @backup_domain, @backup_file_id, @message_chat_id, @message_id
     )
     ON CONFLICT(relative_path) DO UPDATE SET
       size = excluded.size,
       mtime = excluded.mtime,
       missing = 0,
       name = excluded.name,
       backup_source = COALESCE(excluded.backup_source, file.backup_source),
       origin_path = COALESCE(excluded.origin_path, file.origin_path),
       backup_domain = COALESCE(excluded.backup_domain, file.backup_domain),
       backup_file_id = COALESCE(excluded.backup_file_id, file.backup_file_id),
       message_chat_id = COALESCE(excluded.message_chat_id, file.message_chat_id),
       message_id = COALESCE(excluded.message_id, file.message_id)`,
  ).run({
    id,
    relative_path: entry.relativePath,
    name: entry.name,
    extension: ext,
    kind,
    size: entry.size,
    mtime: entry.mtime,
    birth_time: entry.birthTime,
    is_raw: isRawExtension(ext) ? 1 : 0,
    backup_source: entry.backupSource ?? null,
    origin_path: entry.originPath ?? null,
    backup_domain: entry.backupDomain ?? null,
    backup_file_id: entry.backupFileId ?? null,
    message_chat_id: entry.messageChatId ?? null,
    message_id: entry.messageId ?? null,
  });
  db.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, ?)`).run(
    id,
    existing ? "metadata" : "add",
  );
  return { id, inserted: !existing };
}

export async function discoverFolder(
  db: CatalogDb,
  rootPath: string,
  ignorePatterns: string[] = DEFAULT_IGNORE_NAMES,
  hooks: ScanHooks,
  options: DiscoverOptions = {},
): Promise<{ inserted: number; seen: number }> {
  const ignore = options.ignorePatterns ?? ignorePatterns;
  hooks.onProgress({ phase: "discovering", progress: 0, message: "Listing files" });
  let inserted = 0;
  let seen = 0;
  const seenPaths = new Set<string>();
  const markMissingPrep = db.prepare(`UPDATE file SET missing = 1 WHERE relative_path = ?`);
  const log = db.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, ?)`);
  const prior = db.prepare(`SELECT relative_path FROM file`).all() as { relative_path: string }[];

  if (options.entries) {
    for (const entry of options.entries) {
      if (hooks.shouldCancel()) break;
      if (!(await waitWhilePaused(hooks))) break;
      const ext = extensionOf(entry.name);
      if (!kindFromExtension(ext)) continue;
      seenPaths.add(entry.relativePath);
      seen += 1;
      const result = upsertFile(db, {
        relativePath: entry.relativePath,
        name: entry.name,
        size: entry.size,
        mtime: entry.mtime,
        birthTime: entry.birthTime ?? entry.mtime,
        backupSource: entry.backupSource,
        originPath: entry.originPath,
        backupDomain: entry.backupDomain,
        backupFileId: entry.backupFileId,
        messageChatId: entry.messageChatId,
        messageId: entry.messageId,
      });
      if (result.inserted) inserted += 1;
      if (seen % 50 === 0) {
        hooks.onProgress({
          phase: "indexing",
          progress: Math.min(0.5, seen / 1000),
          message: `Indexed ${seen} files`,
        });
        await new Promise((r) => setImmediate(r));
      }
    }
  } else {
    const seenDirs = new Set<string>();

    async function walk(dir: string): Promise<void> {
      if (!(await waitWhilePaused(hooks))) return;
      if (hooks.shouldCancel()) return;
      let realDir: string;
      try {
        realDir = fs.realpathSync(dir);
      } catch {
        return;
      }
      const dirKey = process.platform === "win32" ? realDir.toLowerCase() : realDir;
      if (seenDirs.has(dirKey)) return;
      seenDirs.add(dirKey);

      let handle: fs.Dir;
      try {
        handle = fs.opendirSync(dir);
      } catch {
        return;
      }
      try {
        let ent: fs.Dirent | null;
        let walked = 0;
        while ((ent = handle.readSync())) {
          if (hooks.shouldCancel()) return;
          if (!(await waitWhilePaused(hooks))) return;
          walked += 1;
          if (walked % 50 === 0) await new Promise((r) => setImmediate(r));
          if (shouldIgnore(ent.name, ignore)) continue;
          const abs = path.join(dir, ent.name);
          if (ent.isSymbolicLink()) continue;
          let linked = false;
          try {
            linked = fs.lstatSync(abs).isSymbolicLink();
          } catch {
            continue;
          }
          if (linked) continue;
          if (ent.isDirectory()) {
            await walk(abs);
            continue;
          }
          if (!ent.isFile() || !isSupportedMediaName(ent.name)) continue;
          let st: fs.Stats;
          try {
            st = fs.statSync(abs);
          } catch {
            continue;
          }
          const relativePath = path.relative(rootPath, abs).split(path.sep).join("/");
          let backupSource: BackupMediaSource | null | undefined;
          if (options.classify) {
            backupSource = options.classify(relativePath);
            if (backupSource === null) continue;
          }
          seenPaths.add(relativePath);
          seen += 1;
          const result = upsertFile(db, {
            relativePath,
            name: ent.name,
            size: st.size,
            mtime: Math.trunc(st.mtimeMs),
            birthTime: Math.trunc(st.birthtimeMs),
            backupSource: backupSource ?? null,
            originPath: relativePath,
          });
          if (result.inserted) inserted += 1;
          if (seen % 50 === 0) {
            hooks.onProgress({
              phase: "indexing",
              progress: Math.min(0.5, seen / 1000),
              message: `Indexed ${seen} files`,
            });
            await new Promise((r) => setImmediate(r));
          }
        }
      } finally {
        handle.closeSync();
      }
    }

    await walk(rootPath);
  }

  if (hooks.shouldCancel()) {
    hooks.onProgress({ phase: "cancelled", state: "cancelled" });
    return { inserted, seen };
  }

  for (const row of prior) {
    if (!seenPaths.has(row.relative_path)) {
      markMissingPrep.run(row.relative_path);
      log.run(null, "remove");
    }
  }

  hooks.onProgress({
    phase: "discover-ready",
    progress: 0.55,
    message: `Discover-ready (${seen} files)`,
  });
  return { inserted, seen };
}
