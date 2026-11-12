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

export type ScanHooks = {
  onProgress: (task: Partial<TaskProgress> & { phase: string }) => void;
  shouldCancel: () => boolean;
  isPaused: () => boolean;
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

export async function discoverFolder(
  db: CatalogDb,
  rootPath: string,
  ignorePatterns: string[] = DEFAULT_IGNORE_NAMES,
  hooks: ScanHooks,
): Promise<{ inserted: number; seen: number }> {
  hooks.onProgress({ phase: "discovering", progress: 0, message: "Listing files" });
  let inserted = 0;
  let seen = 0;

  const insert = db.prepare(`
    INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, birth_time, is_raw, missing, has_thumb, enriched)
    VALUES (@id, @relative_path, @name, @extension, @kind, @size, @mtime, @birth_time, @is_raw, 0, 0, 0)
    ON CONFLICT(relative_path) DO UPDATE SET
      size = excluded.size,
      mtime = excluded.mtime,
      missing = 0,
      name = excluded.name
  `);
  const selectExisting = db.prepare(
    `SELECT id, size, mtime FROM file WHERE relative_path = ?`,
  );
  const log = db.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, ?)`);
  const markMissingPrep = db.prepare(`UPDATE file SET missing = 1 WHERE relative_path = ?`);

  const seenPaths = new Set<string>();

  async function walk(dir: string): Promise<void> {
    if (!(await waitWhilePaused(hooks))) return;
    if (hooks.shouldCancel()) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (hooks.shouldCancel()) return;
      if (!(await waitWhilePaused(hooks))) return;
      if (shouldIgnore(ent.name, ignorePatterns)) continue;
      const abs = path.join(dir, ent.name);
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
      seenPaths.add(relativePath);
      seen += 1;
      const ext = extensionOf(ent.name);
      const kind = kindFromExtension(ext)!;
      const existing = selectExisting.get(relativePath) as
        | { id: string; size: number; mtime: number }
        | undefined;
      // Assumption Q6: reuse UUID when size+mtime match; else new id if missing, or update path row
      let id = existing?.id;
      if (!existing) {
        id = newId();
      } else if (existing.size !== st.size || existing.mtime !== Math.trunc(st.mtimeMs)) {
        // same path, different file → keep UUID but treat as content change
        id = existing.id;
      }
      insert.run({
        id,
        relative_path: relativePath,
        name: ent.name,
        extension: ext,
        kind,
        size: st.size,
        mtime: Math.trunc(st.mtimeMs),
        birth_time: Math.trunc(st.birthtimeMs),
        is_raw: isRawExtension(ext) ? 1 : 0,
      });
      log.run(id, existing ? "metadata" : "add");
      if (!existing) inserted += 1;
      if (seen % 50 === 0) {
        hooks.onProgress({
          phase: "indexing",
          progress: Math.min(0.5, seen / 1000),
          message: `Indexed ${seen} files`,
        });
        await new Promise((r) => setImmediate(r));
      }
    }
  }

  // Mark previously known paths missing if not seen — after walk
  const prior = db.prepare(`SELECT relative_path FROM file`).all() as { relative_path: string }[];

  await walk(rootPath);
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
