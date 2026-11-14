import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import exifr from "exifr";
import sharp from "sharp";
import type { CatalogDb } from "./db/catalog.js";
import { cacheDir } from "./db/catalog.js";
import { computeDHash } from "./dhash.js";
import { extractVideoPosterBuffer } from "./ffmpeg.js";
import { linkLivePhotos } from "./livePhotos.js";
import type { ScanHooks } from "./scan.js";

/** Rows still missing metadata, or videos that never received a poster frame. */
export const PENDING_ENRICH_WHERE =
  "missing = 0 AND (enriched = 0 OR (kind = 'video' AND has_thumb = 0 AND thumb_failed = 0))";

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
  await writeMissingVideoPosters(db, dataDir, rootPath, thumbs, hooks, priorityIds);

  const updateMeta = db.prepare(`
    UPDATE file SET width = @width, height = @height, duration = @duration, capture_time = @capture_time,
      file_gps_lat = @lat, file_gps_lon = @lon, has_thumb = @has_thumb, thumb_failed = @thumb_failed, enriched = 1
    WHERE id = @id
  `);
  const upsertHash = db.prepare(`
    INSERT INTO file_hash(file_id, sha256, phash, size, mtime) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(file_id) DO UPDATE SET
      sha256 = excluded.sha256,
      phash = COALESCE(excluded.phash, file_hash.phash),
      size = excluded.size,
      mtime = excluded.mtime
  `);
  const log = db.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'metadata')`);
  const existingHash = db.prepare(
    `SELECT sha256, size, mtime FROM file_hash WHERE file_id = ?`,
  );
  const nextBatch = db.prepare(
    `SELECT id, relative_path, kind, size, mtime, extension, is_raw, has_thumb, thumb_failed, width, height, duration
     FROM file WHERE ${PENDING_ENRICH_WHERE}
     ORDER BY mtime DESC LIMIT 40`,
  );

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
      has_thumb: number;
      thumb_failed: number;
      width: number | null;
      height: number | null;
      duration: number | null;
    }>;

    if (priorityIds.length) {
      const placeholders = priorityIds.map(() => "?").join(",");
      rows = db
        .prepare(
          `SELECT id, relative_path, kind, size, mtime, extension, is_raw, has_thumb, thumb_failed, width, height, duration
           FROM file WHERE ${PENDING_ENRICH_WHERE}
           ORDER BY CASE WHEN id IN (${placeholders}) THEN 0 ELSE 1 END, mtime DESC
           LIMIT 40`,
        )
        .all(...priorityIds) as typeof rows;
    } else {
      rows = nextBatch.all() as typeof rows;
    }
    if (!rows.length) break;

    for (const row of rows) {
      if (hooks.shouldCancel()) return;
      while (hooks.isPaused()) {
        if (hooks.shouldCancel()) return;
        await new Promise((r) => setTimeout(r, 200));
      }
      const abs = path.join(rootPath, row.relative_path);
      let width: number | null = row.width;
      let height: number | null = row.height;
      let captureTime: number | null = null;
      let lat: number | null = null;
      let lon: number | null = null;
      let duration: number | null = row.duration;
      let hasThumb = row.has_thumb ? 1 : 0;
      let thumbFailed = row.thumb_failed ? 1 : 0;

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
            } catch (e) {
              const message = e instanceof Error ? e.message : String(e);
              console.error(`[enrich] thumb failed ${abs}:`, message);
              try {
                fs.appendFileSync(
                  path.join(dataDir, "diagnostics", "catalogue-crash.log"),
                  `[enrich] thumb failed ${abs}: ${message}\n`,
                );
              } catch {
                /* ignore */
              }
            }
          }
        } else if (row.kind === "video" && !hasThumb && !thumbFailed) {
          try {
            const poster = await extractVideoPosterBuffer(abs);
            duration = poster.duration;
            const img = sharp(poster.buffer, { failOn: "none" });
            const meta = await img.metadata();
            width = meta.width ?? null;
            height = meta.height ?? null;
            const thumbPath = path.join(thumbs, `${row.id}.jpg`);
            await img
              .resize(320, 320, { fit: "inside", withoutEnlargement: true })
              .jpeg({ quality: 80 })
              .toFile(thumbPath);
            hasThumb = 1;
          } catch (e) {
            thumbFailed = 1;
            const message = e instanceof Error ? e.message : String(e);
            console.error(`[enrich] video thumb failed ${abs}:`, message);
            try {
              fs.appendFileSync(
                path.join(dataDir, "diagnostics", "catalogue-crash.log"),
                `[enrich] video thumb failed ${abs}: ${message}\n`,
              );
            } catch {
              /* ignore */
            }
          }
        }

        const prior = existingHash.get(row.id) as
          | { sha256: string | null; size: number; mtime: number }
          | undefined;
        let phash: string | null = null;
        if (row.kind === "photo") {
          phash = await computeDHash(abs);
        }
        if (!(prior?.sha256 && prior.size === row.size && prior.mtime === row.mtime)) {
          const hash = await sha256File(abs);
          upsertHash.run(row.id, hash, phash, row.size, row.mtime);
        } else if (phash) {
          db.prepare(`UPDATE file_hash SET phash = ? WHERE file_id = ?`).run(phash, row.id);
        }
      } catch {
        /* missing mid-enrich */
      }

      updateMeta.run({
        id: row.id,
        width,
        height,
        duration,
        capture_time: captureTime,
        lat,
        lon,
        has_thumb: hasThumb,
        thumb_failed: thumbFailed,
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

  hooks.onProgress({ phase: "linking-live-photos", progress: 0.97, message: "Linking Live Photos" });
  try {
    linkLivePhotos(db);
  } catch (e) {
    console.error("[enrich] live photo link failed", e);
  }
  hooks.onProgress({ phase: "flushing", progress: 0.98, message: "Flushing" });
  hooks.onProgress({ phase: "done", progress: 1, state: "done", message: "Scan complete" });
}

/** Publish video poster JPEGs before content hashing so the grid can show them. */
async function writeMissingVideoPosters(
  db: CatalogDb,
  dataDir: string,
  rootPath: string,
  thumbs: string,
  hooks: ScanHooks,
  priorityIds: string[],
): Promise<void> {
  const update = db.prepare(`
    UPDATE file SET width = @width, height = @height, duration = @duration,
      has_thumb = @has_thumb, thumb_failed = @thumb_failed
    WHERE id = @id
  `);
  const log = db.prepare(`INSERT INTO change_log(file_id, hint) VALUES (?, 'metadata')`);
  const nextBatch = db.prepare(
    `SELECT id, relative_path FROM file
     WHERE missing = 0 AND kind = 'video' AND has_thumb = 0 AND thumb_failed = 0
     ORDER BY mtime DESC LIMIT 20`,
  );
  let done = 0;
  for (;;) {
    if (hooks.shouldCancel()) return;
    while (hooks.isPaused()) {
      if (hooks.shouldCancel()) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    let rows: Array<{ id: string; relative_path: string }>;
    if (priorityIds.length) {
      const placeholders = priorityIds.map(() => "?").join(",");
      rows = db
        .prepare(
          `SELECT id, relative_path FROM file
           WHERE missing = 0 AND kind = 'video' AND has_thumb = 0 AND thumb_failed = 0
           ORDER BY CASE WHEN id IN (${placeholders}) THEN 0 ELSE 1 END, mtime DESC
           LIMIT 20`,
        )
        .all(...priorityIds) as typeof rows;
    } else {
      rows = nextBatch.all() as typeof rows;
    }
    if (!rows.length) return;

    for (const row of rows) {
      if (hooks.shouldCancel()) return;
      const abs = path.join(rootPath, row.relative_path);
      let width: number | null = null;
      let height: number | null = null;
      let duration: number | null = null;
      let hasThumb = 0;
      let thumbFailed = 0;
      try {
        const poster = await extractVideoPosterBuffer(abs);
        duration = poster.duration;
        const img = sharp(poster.buffer, { failOn: "none" });
        const meta = await img.metadata();
        width = meta.width ?? null;
        height = meta.height ?? null;
        await img
          .resize(320, 320, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toFile(path.join(thumbs, `${row.id}.jpg`));
        hasThumb = 1;
      } catch (e) {
        thumbFailed = 1;
        const message = e instanceof Error ? e.message : String(e);
        console.error(`[enrich] video thumb failed ${abs}:`, message);
        try {
          fs.appendFileSync(
            path.join(dataDir, "diagnostics", "catalogue-crash.log"),
            `[enrich] video thumb failed ${abs}: ${message}\n`,
          );
        } catch {
          /* ignore */
        }
      }
      update.run({
        id: row.id,
        width,
        height,
        duration,
        has_thumb: hasThumb,
        thumb_failed: thumbFailed,
      });
      log.run(row.id);
      done += 1;
      hooks.onProgress({
        phase: "enriching-metadata",
        progress: Math.min(0.7, 0.6 + done / (done + 40)),
        message: `Video posters ${done}`,
      });
      await new Promise((r) => setImmediate(r));
    }
  }
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    let bytes = 0;
    stream.on("data", (c) => {
      hash.update(c);
      bytes += c.length;
      // A large local file would otherwise fill the event loop and reset browse requests.
      if (bytes >= 1024 * 1024) {
        bytes = 0;
        stream.pause();
        setImmediate(() => stream.resume());
      }
    });
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}
