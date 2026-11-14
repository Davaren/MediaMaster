import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { CatalogDb } from "../db/catalog.js";

/** Cocoa epoch → Unix ms. */
function iosDateToMs(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  // Photos stores seconds since 2001-01-01
  const ms = value > 1e12 ? value : (value + 978307200) * 1000;
  return Math.trunc(ms);
}

export function dcimRelativePath(directory: string, filename: string): string {
  const dir = directory.replace(/\\/g, "/").replace(/^\/+/, "");
  const file = filename.replace(/\\/g, "/").replace(/^\/+/, "");
  const joined = (dir ? `${dir.replace(/\/$/, "")}/${file}` : file).replace(/\/+/g, "/");
  const lower = joined.toLowerCase();
  if (lower.startsWith("media/dcim/")) return lower;
  if (lower.startsWith("dcim/")) return `media/${lower}`;
  return `media/dcim/${joined}`.toLowerCase();
}

function tableExists(db: Database.Database, name: string): boolean {
  const row = db.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?`).get(name) as
    | { ok: number }
    | undefined;
  return !!row;
}

function columnExists(db: Database.Database, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((r) => r.name === column);
}

/** Resolve Photos.sqlite on disk via Manifest.db when present. */
export function findPhotosSqlitePath(backupRoot: string): string | null {
  const manifest = path.join(backupRoot, "Manifest.db");
  if (fs.existsSync(manifest)) {
    try {
      const db = new Database(manifest, { readonly: true, fileMustExist: true });
      try {
        const row = db
          .prepare(
            `SELECT fileID FROM Files
             WHERE relativePath LIKE '%Photos.sqlite'
             AND (domain LIKE '%CameraRoll%' OR domain LIKE '%MediaDomain%' OR domain LIKE '%Photo%')
             LIMIT 1`,
          )
          .get() as { fileID: string } | undefined;
        if (row?.fileID) {
          const disk = path.join(backupRoot, row.fileID.slice(0, 2), row.fileID);
          if (fs.existsSync(disk)) return disk;
        }
      } finally {
        db.close();
      }
    } catch {
      /* fall through */
    }
  }
  // Extracted / tree layouts
  for (const candidate of [
    path.join(backupRoot, "Photos.sqlite"),
    path.join(backupRoot, "Media", "PhotoData", "Photos.sqlite"),
    path.join(backupRoot, "PhotoData", "Photos.sqlite"),
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export type PhotosMetaMaps = {
  dates: Map<string, number>;
  gps: Map<string, { lat: number; lon: number }>;
  livePairs: Array<{ photoPath: string; videoPath: string }>;
};

export function loadPhotosMetaMaps(photosDbPath: string): PhotosMetaMaps {
  const dates = new Map<string, number>();
  const gps = new Map<string, { lat: number; lon: number }>();
  const livePairs: Array<{ photoPath: string; videoPath: string }> = [];
  const db = new Database(photosDbPath, { readonly: true, fileMustExist: true });
  try {
    const table = tableExists(db, "ZASSET")
      ? "ZASSET"
      : tableExists(db, "ZGENERICASSET")
        ? "ZGENERICASSET"
        : null;
    if (!table) return { dates, gps, livePairs };
    if (!columnExists(db, table, "ZDIRECTORY") || !columnExists(db, table, "ZFILENAME")) {
      return { dates, gps, livePairs };
    }
    const hasTrash = columnExists(db, table, "ZTRASHEDSTATE");
    const hasDate = columnExists(db, table, "ZDATECREATED");
    const hasLat = columnExists(db, table, "ZLATITUDE") && columnExists(db, table, "ZLONGITUDE");
    const cols = ["ZDIRECTORY AS dir", "ZFILENAME AS file"];
    if (hasDate) cols.push("ZDATECREATED AS created");
    if (hasLat) cols.push("ZLATITUDE AS lat", "ZLONGITUDE AS lng");
    const rows = db
      .prepare(
        `SELECT ${cols.join(", ")} FROM ${table} ${hasTrash ? "WHERE ZTRASHEDSTATE = 0" : ""}`,
      )
      .all() as Array<{
      dir?: string;
      file?: string;
      created?: number;
      lat?: number;
      lng?: number;
    }>;
    for (const row of rows) {
      if (!row.dir || !row.file) continue;
      const key = dcimRelativePath(row.dir, row.file);
      if (hasDate && row.created != null) {
        const ms = iosDateToMs(row.created);
        if (ms != null) dates.set(key, ms);
      }
      if (
        hasLat &&
        row.lat != null &&
        row.lng != null &&
        Number.isFinite(row.lat) &&
        Number.isFinite(row.lng) &&
        !(row.lat === 0 && row.lng === 0)
      ) {
        gps.set(key, { lat: row.lat, lon: row.lng });
      }
    }

    if (tableExists(db, "ZINTERNALRESOURCE") && columnExists(db, "ZINTERNALRESOURCE", "ZFILENAME")) {
      const hasResourceType = columnExists(db, "ZINTERNALRESOURCE", "ZRESOURCETYPE");
      const hasType = columnExists(db, "ZINTERNALRESOURCE", "ZTYPE");
      const typeParts: string[] = [];
      if (hasType) typeParts.push("(ir.ZTYPE = 'pVT' OR ir.ZTYPE = 'pVr')");
      if (hasResourceType) typeParts.push("ir.ZRESOURCETYPE = 3");
      if (typeParts.length) {
        const pairRows = db
          .prepare(
            `SELECT a.ZDIRECTORY AS photoDir, a.ZFILENAME AS photoFile,
                    ir.ZDIRECTORY AS videoDir, ir.ZFILENAME AS videoFile
             FROM ${table} a
             JOIN ZINTERNALRESOURCE ir ON ir.ZASSET = a.Z_PK
             WHERE ${hasTrash ? "a.ZTRASHEDSTATE = 0" : "1"}
             AND (${typeParts.join(" OR ")})`,
          )
          .all() as Array<{
          photoDir?: string;
          photoFile?: string;
          videoDir?: string;
          videoFile?: string;
        }>;
        for (const row of pairRows) {
          if (!row.photoDir || !row.photoFile || !row.videoDir || !row.videoFile) continue;
          livePairs.push({
            photoPath: dcimRelativePath(row.photoDir, row.photoFile),
            videoPath: dcimRelativePath(row.videoDir, row.videoFile),
          });
        }
      }
    }
  } finally {
    db.close();
  }
  return { dates, gps, livePairs };
}

/**
 * Fill capture_time / GPS / live pairs from Photos.sqlite when EXIF left them empty.
 */
export function applyPhotosSqliteFallback(db: CatalogDb, backupRoot: string): { updated: number } {
  const photosPath = findPhotosSqlitePath(backupRoot);
  if (!photosPath) return { updated: 0 };
  let maps: PhotosMetaMaps;
  try {
    maps = loadPhotosMetaMaps(photosPath);
  } catch {
    return { updated: 0 };
  }
  const rows = db
    .prepare(
      `SELECT id, origin_path, capture_time, file_gps_lat, file_gps_lon FROM file
       WHERE missing = 0 AND origin_path IS NOT NULL`,
    )
    .all() as Array<{
    id: string;
    origin_path: string;
    capture_time: number | null;
    file_gps_lat: number | null;
    file_gps_lon: number | null;
  }>;
  const byOrigin = new Map<string, string>();
  for (const row of rows) {
    byOrigin.set(row.origin_path.replace(/\\/g, "/").toLowerCase(), row.id);
  }
  const update = db.prepare(`
    UPDATE file SET
      capture_time = COALESCE(capture_time, @capture_time),
      capture_source = CASE WHEN capture_time IS NULL AND @capture_time IS NOT NULL THEN 'photos_sqlite' ELSE capture_source END,
      file_gps_lat = COALESCE(file_gps_lat, @lat),
      file_gps_lon = COALESCE(file_gps_lon, @lon)
    WHERE id = @id
  `);
  let updated = 0;
  for (const row of rows) {
    const key = row.origin_path.replace(/\\/g, "/").toLowerCase();
    const date = maps.dates.get(key);
    const g = maps.gps.get(key);
    if ((date != null && row.capture_time == null) || (g && row.file_gps_lat == null)) {
      update.run({
        id: row.id,
        capture_time: date ?? null,
        lat: g?.lat ?? null,
        lon: g?.lon ?? null,
      });
      updated += 1;
    }
  }
  const link = db.prepare(`UPDATE file SET live_primary_id = ?, live_companion_id = ? WHERE id = ?`);
  for (const pair of maps.livePairs) {
    const photoId = byOrigin.get(pair.photoPath);
    const videoId = byOrigin.get(pair.videoPath);
    if (!photoId || !videoId) continue;
    link.run(photoId, videoId, photoId);
    link.run(photoId, videoId, videoId);
    updated += 1;
  }
  return { updated };
}
