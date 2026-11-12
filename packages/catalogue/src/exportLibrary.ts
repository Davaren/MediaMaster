import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CatalogDb } from "./db/catalog.js";

export type ExportResult = {
  outDir: string;
  fileCount: number;
  deduped: number;
  indexPath: string;
};

/** Library-only unified export with offline index.html and byte-identical dedupe. */
export function exportLibraryPackage(opts: {
  catalogDb: CatalogDb;
  rootPath: string;
  outDir: string;
  fileIds?: string[];
}): ExportResult {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const mediaDir = path.join(opts.outDir, "media");
  fs.mkdirSync(mediaDir, { recursive: true });

  let rows: Array<{ id: string; relative_path: string; name: string; kind: string }>;
  if (opts.fileIds?.length) {
    const ph = opts.fileIds.map(() => "?").join(",");
    rows = opts.catalogDb
      .prepare(
        `SELECT id, relative_path, name, kind FROM file WHERE missing = 0 AND id IN (${ph})`,
      )
      .all(...opts.fileIds) as typeof rows;
  } else {
    rows = opts.catalogDb
      .prepare(`SELECT id, relative_path, name, kind FROM file WHERE missing = 0`)
      .all() as typeof rows;
  }

  const seenHash = new Map<string, string>();
  let fileCount = 0;
  let deduped = 0;
  const entries: Array<{ id: string; name: string; kind: string; href: string }> = [];

  for (const row of rows) {
    const abs = path.join(opts.rootPath, row.relative_path);
    if (!fs.existsSync(abs)) continue;
    const buf = fs.readFileSync(abs);
    const hash = crypto.createHash("sha256").update(buf).digest("hex");
    let href: string;
    if (seenHash.has(hash)) {
      href = seenHash.get(hash)!;
      deduped += 1;
    } else {
      const destName = `${hash.slice(0, 16)}_${row.name}`;
      const dest = path.join(mediaDir, destName);
      fs.writeFileSync(dest, buf);
      href = `media/${destName}`;
      seenHash.set(hash, href);
      fileCount += 1;
    }
    entries.push({ id: row.id, name: row.name, kind: row.kind, href });
  }

  const indexPath = path.join(opts.outDir, "index.html");
  const list = entries
    .map(
      (e) =>
        `<li><a href="${escapeHtml(e.href)}">${escapeHtml(e.name)}</a> <small>${escapeHtml(e.kind)}</small></li>`,
    )
    .join("\n");
  fs.writeFileSync(
    indexPath,
    `<!doctype html><html><head><meta charset="utf-8"/><title>MediaMaster export</title></head>
<body><h1>Library export</h1><p>${entries.length} items (${deduped} deduped links)</p><ul>${list}</ul></body></html>`,
  );
  fs.writeFileSync(path.join(opts.outDir, "manifest.json"), JSON.stringify({ entries }, null, 2));

  return { outDir: opts.outDir, fileCount, deduped, indexPath };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}
