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
  pruneEmptyDirectories(opts.rootPath, opts.plan.items.map((i) => path.dirname(path.join(opts.rootPath, i.fromRelative))));
  return { moved, errors };
}

export type SendCopyPlanItem = {
  fileId: string;
  catalogId: string;
  from: string;
  to: string;
  copyOnly: boolean;
};

export type SendCopyPlan = {
  items: SendCopyPlanItem[];
  destRelative: string;
  mode: "move" | "copy";
};

export function buildSendCopyPlan(opts: {
  catalogDb: CatalogDb;
  rootPath: string;
  fileIds: string[];
  destRelative: string;
  mode: "move" | "copy";
  backupSource: boolean;
}): SendCopyPlan {
  const destDir = opts.destRelative.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!opts.fileIds.length) return { items: [], destRelative: destDir, mode: opts.mode };
  const select = opts.catalogDb.prepare(
    `SELECT id, relative_path, name FROM file WHERE missing = 0 AND id IN (${opts.fileIds.map(() => "?").join(",")})`,
  );
  const rows = select.all(...opts.fileIds) as Array<{ id: string; relative_path: string; name: string }>;
  const copyOnly = opts.backupSource;
  const mode = copyOnly ? "copy" : opts.mode;
  const items: SendCopyPlanItem[] = [];
  for (const row of rows) {
    const toRelative = path.join(destDir, row.name).split(path.sep).join("/");
    items.push({
      fileId: row.id,
      catalogId: "",
      from: path.join(opts.rootPath, row.relative_path),
      to: path.join(opts.rootPath, toRelative),
      copyOnly,
    });
  }
  return { items, destRelative: destDir, mode };
}

export function applySendCopyPlan(opts: {
  catalogDb: CatalogDb;
  rootPath: string;
  plan: SendCopyPlan;
  profileId: string;
}): { moved: number; copied: number; errors: string[] } {
  let moved = 0;
  let copied = 0;
  const errors: string[] = [];
  const touchedFromDirs = new Set<string>();
  const update = opts.catalogDb.prepare(
    `UPDATE file SET relative_path = ?, name = ? WHERE id = ?`,
  );

  for (const item of opts.plan.items) {
    const fromAbs = item.from;
    let toAbs = item.to;
    if (!path.resolve(toAbs).startsWith(path.resolve(opts.rootPath))) {
      errors.push(`escape blocked: ${item.to}`);
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(toAbs), { recursive: true });
      if (fs.existsSync(toAbs)) toAbs = uniqueDest(toAbs);
      if (item.copyOnly || opts.plan.mode === "copy") {
        fs.copyFileSync(fromAbs, toAbs);
        copied += 1;
      } else {
        fs.renameSync(fromAbs, toAbs);
        touchedFromDirs.add(path.dirname(fromAbs));
        moved += 1;
        const newRel = path.relative(opts.rootPath, toAbs).split(path.sep).join("/");
        update.run(newRel, path.basename(toAbs), item.fileId);
      }
    } catch (e) {
      errors.push(`${fromAbs}: ${e instanceof Error ? e.message : "send/copy failed"}`);
    }
  }
  if (touchedFromDirs.size) {
    pruneEmptyDirectories(opts.rootPath, [...touchedFromDirs]);
  }
  return { moved, copied, errors };
}

export function listEmptyFolders(rootPath: string): string[] {
  const empty: string[] = [];
  const root = path.resolve(rootPath);
  function walk(dir: string) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return;
    }
    if (!entries.length) {
      const rel = path.relative(root, dir).split(path.sep).join("/");
      if (rel && rel !== ".") empty.push(rel);
      return;
    }
    for (const name of entries) {
      const abs = path.join(dir, name);
      try {
        if (fs.statSync(abs).isDirectory()) walk(abs);
      } catch {
        /* skip */
      }
    }
  }
  walk(root);
  return empty.sort();
}

export function removeListedEmptyFolders(
  rootPath: string,
  relativePaths: string[],
): { removed: number; errors: string[] } {
  const errors: string[] = [];
  let removed = 0;
  const root = path.resolve(rootPath);
  const sorted = [...relativePaths].sort((a, b) => b.length - a.length);
  for (const rel of sorted) {
    const abs = path.resolve(rootPath, rel);
    if (!abs.startsWith(root)) {
      errors.push(`blocked: ${rel}`);
      continue;
    }
    try {
      if (fs.existsSync(abs) && fs.readdirSync(abs).length === 0) {
        fs.rmdirSync(abs);
        removed += 1;
      }
    } catch (e) {
      errors.push(`${rel}: ${e instanceof Error ? e.message : "rm failed"}`);
    }
  }
  return { removed, errors };
}

export function pruneEmptyDirectories(rootPath: string, startDirs: string[]): void {
  const root = path.resolve(rootPath);
  const seen = new Set<string>();
  for (const dir of startDirs) {
    let cur = path.resolve(dir);
    while (cur.startsWith(root) && cur !== root) {
      if (seen.has(cur)) break;
      seen.add(cur);
      try {
        const entries = fs.readdirSync(cur);
        if (entries.length) break;
        fs.rmdirSync(cur);
      } catch {
        break;
      }
      cur = path.dirname(cur);
    }
  }
}
