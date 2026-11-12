import fs from "node:fs";
import path from "node:path";
import { newId } from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";

export type OrganizeMode = "year" | "year-month" | "year-month-day" | "type";

export type OrganizePlanItem = {
  fileId: string;
  fromRelative: string;
  toRelative: string;
};

export type OrganizePlan = {
  items: OrganizePlanItem[];
  mode: OrganizeMode;
};

/** Folder dates use file mtime, not capture date (spec §11). */
export function buildOrganizePlan(
  catalogDb: CatalogDb,
  mode: OrganizeMode,
): OrganizePlan {
  const rows = catalogDb
    .prepare(
      `SELECT id, relative_path, name, kind, mtime, extension FROM file WHERE missing = 0`,
    )
    .all() as Array<{
    id: string;
    relative_path: string;
    name: string;
    kind: string;
    mtime: number;
    extension: string;
  }>;

  const items: OrganizePlanItem[] = [];
  for (const row of rows) {
    const d = new Date(row.mtime);
    const y = String(d.getFullYear());
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    let folder: string;
    switch (mode) {
      case "year":
        folder = y;
        break;
      case "year-month":
        folder = path.join(y, `${y}-${m}`);
        break;
      case "year-month-day":
        folder = path.join(y, `${y}-${m}`, `${y}-${m}-${day}`);
        break;
      case "type":
        folder = row.kind;
        break;
    }
    const toRelative = path.join(folder, row.name).split(path.sep).join("/");
    if (toRelative !== row.relative_path) {
      items.push({ fileId: row.id, fromRelative: row.relative_path, toRelative });
    }
  }
  return { items, mode };
}

function uniqueDest(abs: string): string {
  if (!fs.existsSync(abs)) return abs;
  const ext = path.extname(abs);
  const base = abs.slice(0, -ext.length);
  let i = 2;
  while (fs.existsSync(`${base} (${i})${ext}`)) i += 1;
  return `${base} (${i})${ext}`;
}

export function applyOrganizePlan(opts: {
  catalogDb: CatalogDb;
  rootPath: string;
  plan: OrganizePlan;
  profileId: string;
}): { moved: number; errors: string[] } {
  let moved = 0;
  const errors: string[] = [];
  const update = opts.catalogDb.prepare(
    `UPDATE file SET relative_path = ?, name = ? WHERE id = ?`,
  );
  const audit = opts.catalogDb.prepare(
    `INSERT INTO audit_event(id, time, profile_id, action, file_id, detail_json) VALUES (?, ?, ?, 'organize_move', ?, ?)`,
  );

  for (const item of opts.plan.items) {
    const fromAbs = path.join(opts.rootPath, item.fromRelative);
    let toAbs = path.join(opts.rootPath, item.toRelative);
    // Reject escape of root (Assumption Q44-adjacent)
    if (!path.resolve(toAbs).startsWith(path.resolve(opts.rootPath))) {
      errors.push(`escape blocked: ${item.toRelative}`);
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(toAbs), { recursive: true });
      if (fs.existsSync(toAbs)) toAbs = uniqueDest(toAbs);
      fs.renameSync(fromAbs, toAbs);
      const newRel = path.relative(opts.rootPath, toAbs).split(path.sep).join("/");
      update.run(newRel, path.basename(toAbs), item.fileId);
      audit.run(
        newId(),
        Date.now(),
        opts.profileId,
        item.fileId,
        JSON.stringify({ from: item.fromRelative, to: newRel }),
      );
      opts.catalogDb
        .prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'move')`)
        .run(item.fileId);
      moved += 1;
    } catch (e) {
      errors.push(`${item.fromRelative}: ${e instanceof Error ? e.message : "move failed"}`);
    }
  }
  return { moved, errors };
}
