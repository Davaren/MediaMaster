import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import exifr from "exifr";
import sharp from "sharp";
import type { CatalogDb } from "./db/catalog.js";
import { cacheDir } from "./db/catalog.js";
import type { ScanHooks } from "./scan.js";

export async function enrichPending(
  db: CatalogDb,
  dataDir: string,
  catalogId: string,
  rootPath: string,
  hooks: ScanHooks,
  priorityIds: string[] = [],
): Promise<void> {
  hooks.onProgress({ phase: "enriching-metadata", progress: 0.6, message: "Enriching" });
  const thumbs = cacheDir(dataDir, catalogId);

  const updateMeta = db.prepare(`
    UPDATE file SET width = @width, height = @height, capture_time = @capture_time,
      file_gps_lat = @lat, file_gps_lon = @lon, has_thumb = @has_thumb, enriched = 1
    WHERE id = @id
  `);
  const upsertHash = db.prepare(`
    INSERT INTO file_hash(file_id, sha256, size, mtime) VALUES (?, ?, ?, ?)
    ON CONFLICT(file_id) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, mtime = excluded.mtime
  `);
  const log = db.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'metadata')`);

  let done = 0;
  for (;;) {
    if (hooks.shouldCancel()) {
      hooks.onProgress({ phase: "cancelled", state: "cancelled" });
      return;
    }
    while (hooks.isPaused()) {
      if (hooks.shouldCancel()) return;
      await new Promise((r) => setTimeout(r, 200));
    }

    let rows: Array<{
      id: string;
      relative_path: string;
      kind: string;
      size: number;
      mtime: number;
      extension: string;
      is_raw: number;
    }>;

    if (priorityIds.length) {
      const placeholders = priorityIds.map(() => "?").join(",");
      rows = db
        .prepare(
          `SELECT id, relative_path, kind, size, mtime, extension, is_raw
           FROM file WHERE missing = 0 AND enriched = 0
           ORDER BY CASE WHEN id IN (${placeholders}) THEN 0 ELSE 1 END, mtime DESC
           LIMIT 40`,
        )
        .all(...priorityIds) as typeof rows;
    } else {
      rows = db
        .prepare(
          `SELECT id, relative_path, kind, size, mtime, extension, is_raw
           FROM file WHERE missing = 0 AND enriched = 0
           ORDER BY mtime DESC LIMIT 40`,
        )
        .all() as typeof rows;
    }
    if (!rows.length) break;

    for (const row of rows) {
      if (hooks.shouldCancel()) return;
      while (hooks.isPaused()) {
        if (hooks.shouldCancel()) return;
        await new Promise((r) => setTimeout(r, 200));
      }
      const abs = path.join(rootPath, row.relative_path);
      let width: number | null = null;
      let height: number | null = null;
      let captureTime: number | null = null;
      let lat: number | null = null;
      let lon: number | null = null;
      let hasThumb = 0;

      try {
        if (row.kind === "photo") {
          try {
            const ex = await exifr.parse(abs, {
              pick: ["DateTimeOriginal", "CreateDate", "latitude", "longitude"],
            });
            if (ex?.DateTimeOriginal instanceof Date) captureTime = ex.DateTimeOriginal.getTime();
            else if (ex?.CreateDate instanceof Date) captureTime = ex.CreateDate.getTime();
            if (typeof ex?.latitude === "number") lat = ex.latitude;
            if (typeof ex?.longitude === "number") lon = ex.longitude;
          } catch {
            /* ignore EXIF failures */
          }
          if (!row.is_raw) {
            try {
              const img = sharp(abs, { failOn: "none" }).rotate();
              const meta = await img.metadata();
              width = meta.width ?? null;
              height = meta.height ?? null;
              const thumbPath = path.join(thumbs, `${row.id}.jpg`);
              await img
                .resize(320, 320, { fit: "inside", withoutEnlargement: true })
                .jpeg({ quality: 80 })
                .toFile(thumbPath);
              hasThumb = 1;
            } catch {
              /* undecodable */
            }
          }
        }

        const hash = await sha256File(abs);
        upsertHash.run(row.id, hash, row.size, row.mtime);
      } catch {
        /* missing mid-enrich */
      }

      updateMeta.run({
        id: row.id,
        width,
        height,
        capture_time: captureTime,
        lat,
        lon,
        has_thumb: hasThumb,
      });
      log.run(row.id);
      done += 1;
      hooks.onProgress({
        phase: "enriching-metadata",
        progress: Math.min(0.95, 0.6 + done / (done + 20)),
        message: `Enriched ${done}`,
      });
      await new Promise((r) => setImmediate(r));
    }
  }

  hooks.onProgress({ phase: "flushing", progress: 0.98, message: "Flushing" });
  hooks.onProgress({ phase: "done", progress: 1, state: "done", message: "Scan complete" });
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (c) => hash.update(c));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}
