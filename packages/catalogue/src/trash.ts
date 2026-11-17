import fs from "node:fs";
import path from "node:path";
import { newId, type RecentlyDeletedItem } from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";
import { holdingDir } from "./db/catalog.js";

const DEFAULT_RETENTION_DAYS = 30;

export function trashFiles(opts: {
  catalogDb: CatalogDb;
  overlayDb: CatalogDb;
  dataDir: string;
  catalogId: string;
  rootPath: string;
  profileId: string;
  fileIds: string[];
  retentionDays?: number;
  /** browser/server: move to holding. desktop would also OS-trash; Phase 4 browser path. */
  mode: "holding" | "mark-only";
}): RecentlyDeletedItem[] {
  const retentionMs = (opts.retentionDays ?? DEFAULT_RETENTION_DAYS) * 24 * 60 * 60 * 1000;
  const now = Date.now();
  const out: RecentlyDeletedItem[] = [];
  const holdRoot = holdingDir(opts.dataDir);

  for (const fileId of opts.fileIds) {
    const row = opts.catalogDb
      .prepare(`SELECT id, relative_path, name FROM file WHERE id = ? AND missing = 0`)
      .get(fileId) as { id: string; relative_path: string; name: string } | undefined;
    if (!row) continue;

    const abs = path.join(opts.rootPath, row.relative_path);
    let holdingPath: string | null = null;
    if (opts.mode === "holding" && fs.existsSync(abs)) {
      const dest = path.join(holdRoot, opts.catalogId, `${fileId}__${path.basename(row.relative_path)}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try {
        fs.renameSync(abs, dest);
        holdingPath = dest;
      } catch {
        try {
          fs.copyFileSync(abs, dest);
          fs.rmSync(abs, { force: true });
          holdingPath = dest;
        } catch {
          holdingPath = null;
        }
      }
    }

    opts.catalogDb.prepare(`UPDATE file SET missing = 1 WHERE id = ?`).run(fileId);
    opts.catalogDb.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'remove')`).run(fileId);

    const id = newId();
    const expiresAt = now + retentionMs;
    opts.overlayDb
      .prepare(
        `INSERT INTO recently_deleted(id, file_id, catalog_id, original_relative_path, name, trashed_at, expires_at, holding_path, profile_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        fileId,
        opts.catalogId,
        row.relative_path,
        row.name,
        now,
        expiresAt,
        holdingPath,
        opts.profileId,
      );

    out.push({
      id,
      fileId,
      catalogId: opts.catalogId,
      name: row.name,
      originalRelativePath: row.relative_path,
      trashedAt: now,
      expiresAt,
      holdingPath,
    });
  }
  return out;
}

export function listRecentlyDeleted(overlayDb: CatalogDb, profileId: string): RecentlyDeletedItem[] {
  return (
    overlayDb
      .prepare(
        `SELECT id, file_id, catalog_id, original_relative_path, name, trashed_at, expires_at, holding_path
         FROM recently_deleted WHERE profile_id = ? ORDER BY trashed_at DESC`,
      )
      .all(profileId) as Array<{
      id: string;
      file_id: string;
      catalog_id: string;
      original_relative_path: string;
      name: string;
      trashed_at: number;
      expires_at: number;
      holding_path: string | null;
    }>
  ).map((r) => ({
    id: r.id,
    fileId: r.file_id,
    catalogId: r.catalog_id,
    name: r.name,
    originalRelativePath: r.original_relative_path,
    trashedAt: r.trashed_at,
    expiresAt: r.expires_at,
    holdingPath: r.holding_path,
  }));
}

export function restoreDeleted(opts: {
  catalogDb: CatalogDb;
  overlayDb: CatalogDb;
  rootPath: string;
  deletedId: string;
}): { ok: true } | { ok: false; message: string } {
  const row = opts.overlayDb
    .prepare(`SELECT * FROM recently_deleted WHERE id = ?`)
    .get(opts.deletedId) as
    | {
        id: string;
        file_id: string;
        catalog_id: string;
        original_relative_path: string;
        holding_path: string | null;
      }
    | undefined;
  if (!row) return { ok: false, message: "Not found" };

  const dest = path.join(opts.rootPath, row.original_relative_path);
  if (row.holding_path && fs.existsSync(row.holding_path)) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    try {
      fs.renameSync(row.holding_path, dest);
    } catch {
      return { ok: false, message: "Could not restore file from holding area" };
    }
  } else if (!fs.existsSync(dest)) {
    // Assumption Q22: OS trash / holding gone
    return {
      ok: false,
      message: "Original file is no longer available to restore. You can permanently delete this entry.",
    };
  }

  opts.catalogDb.prepare(`UPDATE file SET missing = 0 WHERE id = ?`).run(row.file_id);
  opts.catalogDb.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'add')`).run(row.file_id);
  opts.overlayDb.prepare(`DELETE FROM recently_deleted WHERE id = ?`).run(row.id);
  return { ok: true };
}

export function permanentDelete(opts: {
  catalogDb: CatalogDb;
  overlayDb: CatalogDb;
  deletedId: string;
}): void {
  const row = opts.overlayDb
    .prepare(`SELECT * FROM recently_deleted WHERE id = ?`)
    .get(opts.deletedId) as
    | { id: string; file_id: string; holding_path: string | null }
    | undefined;
  if (!row) return;
  if (row.holding_path && fs.existsSync(row.holding_path)) {
    fs.rmSync(row.holding_path, { force: true });
  }
  opts.catalogDb.prepare(`DELETE FROM file_hash WHERE file_id = ?`).run(row.file_id);
  opts.catalogDb.prepare(`DELETE FROM nsfw_cache WHERE file_id = ?`).run(row.file_id);
  opts.catalogDb.prepare(`DELETE FROM file WHERE id = ?`).run(row.file_id);
  opts.overlayDb.prepare(`DELETE FROM overlay WHERE file_id = ?`).run(row.file_id);
  opts.overlayDb.prepare(`DELETE FROM overlay_tag WHERE file_id = ?`).run(row.file_id);
  try {
    opts.overlayDb.prepare(`DELETE FROM person_file_tag WHERE file_id = ?`).run(row.file_id);
  } catch {
    /* table missing on older overlays */
  }
  opts.overlayDb.prepare(`DELETE FROM album_item WHERE file_id = ?`).run(row.file_id);
  opts.overlayDb.prepare(`DELETE FROM recently_deleted WHERE id = ?`).run(row.id);
  opts.catalogDb.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'remove')`).run(row.file_id);
}

export function sweepExpired(overlayDb: CatalogDb, catalogDbs: Map<string, CatalogDb>): number {
  const now = Date.now();
  const due = overlayDb
    .prepare(`SELECT id, catalog_id FROM recently_deleted WHERE expires_at <= ?`)
    .all(now) as { id: string; catalog_id: string }[];
  let n = 0;
  for (const row of due) {
    const catalogDb = catalogDbs.get(row.catalog_id);
    if (!catalogDb) continue;
    permanentDelete({ catalogDb, overlayDb, deletedId: row.id });
    n += 1;
  }
  return n;
}
