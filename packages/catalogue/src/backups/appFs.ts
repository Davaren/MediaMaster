import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

/** Breadth-first find of a file by exact name under root. */
export function findUnder(root: string, names: string[], depthMax = 8): string | null {
  if (!root || !fs.existsSync(root)) return null;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  const lowerNames = names.map((n) => n.toLowerCase());
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > depthMax) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isFile() && lowerNames.includes(ent.name.toLowerCase())) {
        return path.join(dir, ent.name);
      }
      if (ent.isDirectory() && depth < depthMax) {
        queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
      }
    }
  }
  return null;
}

/** Find first file matching a name regex. */
export function findUnderMatching(root: string, pattern: RegExp, depthMax = 8): string | null {
  if (!root || !fs.existsSync(root)) return null;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > depthMax) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isFile() && pattern.test(ent.name)) return path.join(dir, ent.name);
      if (ent.isDirectory() && depth < depthMax) {
        queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
      }
    }
  }
  return null;
}

/** Collect all files matching names (capped). */
export function findAllUnder(
  root: string,
  names: string[],
  depthMax = 8,
  cap = 40,
): string[] {
  if (!root || !fs.existsSync(root)) return [];
  const out: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  const lowerNames = names.map((n) => n.toLowerCase());
  while (queue.length && out.length < cap) {
    const { dir, depth } = queue.shift()!;
    if (depth > depthMax) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isFile() && lowerNames.includes(ent.name.toLowerCase())) {
        out.push(path.join(dir, ent.name));
        if (out.length >= cap) break;
      } else if (ent.isDirectory() && depth < depthMax) {
        queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
      }
    }
  }
  return out;
}

export function openReadonly(dbPath: string): Database.Database | null {
  try {
    return new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
}

export function tableExists(db: Database.Database, name: string): boolean {
  try {
    return !!db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?`)
      .get(name);
  } catch {
    return false;
  }
}

export function columnExists(db: Database.Database, table: string, column: string): boolean {
  try {
    const rows = db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{
      name: string;
    }>;
    return rows.some((r) => r.name === column);
  } catch {
    return false;
  }
}

/** Walk package-like roots (data/data, apps/, Android/media, dual-app nests). */
export function candidatePackageRoots(mediaRoot: string): string[] {
  const roots = new Set<string>();
  const add = (p: string) => {
    if (fs.existsSync(p)) roots.add(path.resolve(p));
  };
  add(mediaRoot);
  add(path.join(mediaRoot, "data"));
  add(path.join(mediaRoot, "data", "data"));
  add(path.join(mediaRoot, "apps"));
  add(path.join(mediaRoot, "app"));
  add(path.join(mediaRoot, "Android", "media"));
  add(path.join(mediaRoot, "Android", "data"));
  // Dual / Parallel Space nests
  for (const nest of [
    path.join(mediaRoot, "data", "data", "com.lbe.parallel"),
    path.join(mediaRoot, "data", "com.lbe.parallel"),
    path.join(mediaRoot, "ParallelSpace"),
    path.join(mediaRoot, "SecureFolder"),
    path.join(mediaRoot, "WorkProfile"),
  ]) {
    add(nest);
    if (fs.existsSync(nest)) {
      try {
        for (const name of fs.readdirSync(nest).slice(0, 100)) {
          add(path.join(nest, name));
        }
      } catch {
        /* ignore */
      }
    }
  }
  return [...roots];
}

export function findPackageDir(mediaRoot: string, packageNames: string[]): string | null {
  const lower = packageNames.map((p) => p.toLowerCase());
  for (const root of candidatePackageRoots(mediaRoot)) {
    try {
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        if (lower.includes(ent.name.toLowerCase())) return path.join(root, ent.name);
      }
    } catch {
      /* ignore */
    }
    // Also try direct join
    for (const pkg of packageNames) {
      const direct = path.join(root, pkg);
      if (fs.existsSync(direct)) return direct;
    }
  }
  return null;
}

export function listDirItems(
  absDir: string,
  idPrefix = "",
  cap = 500,
): Array<{ id: string; title: string; subtitle?: string; isDir: boolean }> {
  if (!fs.existsSync(absDir)) return [];
  try {
    return fs
      .readdirSync(absDir, { withFileTypes: true })
      .slice(0, cap)
      .map((ent) => ({
        id: path.join(idPrefix, ent.name).replace(/\\/g, "/"),
        title: ent.name,
        subtitle: ent.isDirectory() ? "folder" : "file",
        isDir: ent.isDirectory(),
      }));
  } catch {
    return [];
  }
}

export function pathLooksLikeMedia(filePath: string): boolean {
  return /\.(jpe?g|png|gif|webp|heic|heif|bmp|mp4|mov|m4v|avi|mkv|3gp|webm|mp3|m4a|aac|ogg|wav|opus|pdf|doc|docx|zip)$/i.test(
    filePath,
  );
}
