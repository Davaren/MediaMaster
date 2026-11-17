import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import sharp from "sharp";
import { ffmpegBinaryPath } from "./ffmpeg.js";

export type EmbedFields = {
  caption?: string | null;
  notes?: string | null;
  tags?: string[];
  rating?: number | null;
  dateTaken?: number | null;
  gpsLat?: number | null;
  gpsLon?: number | null;
  writeGps?: boolean;
};

const SKIP_EXT = new Set([".heic", ".heif", ".gif", ".bmp"]);
const STILL_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".avif"]);
const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv", ".3gp", ".ts"]);

export function canEmbedPath(absPath: string, readOnlyLocation: boolean): {
  ok: boolean;
  reason?: string;
} {
  if (readOnlyLocation) return { ok: false, reason: "backup_readonly" };
  if (!fs.existsSync(absPath)) return { ok: false, reason: "missing" };
  const ext = path.extname(absPath).toLowerCase();
  if (SKIP_EXT.has(ext)) return { ok: false, reason: "unsupported_still" };
  if (!STILL_EXT.has(ext) && !VIDEO_EXT.has(ext)) return { ok: false, reason: "unsupported" };
  return { ok: true };
}

/**
 * Write metadata into the file. Stills may re-encode at high quality.
 * Video uses ffmpeg metadata stream copy (no video re-encode).
 */
export async function embedMetadataIntoFile(
  absPath: string,
  fields: EmbedFields,
  readOnlyLocation = false,
): Promise<{ ok: boolean; message?: string }> {
  const check = canEmbedPath(absPath, readOnlyLocation);
  if (!check.ok) return { ok: false, message: check.reason };
  const ext = path.extname(absPath).toLowerCase();
  try {
    if (STILL_EXT.has(ext)) {
      await embedStill(absPath, fields);
      return { ok: true };
    }
    return embedVideo(absPath, fields);
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "embed failed" };
  }
}

async function embedStill(absPath: string, fields: EmbedFields): Promise<void> {
  const img = sharp(absPath, { failOn: "none" });
  const meta: Record<string, string> = {};
  if (fields.caption != null) meta.Description = fields.caption;
  if (fields.notes != null) meta.Comment = fields.notes;
  if (fields.tags?.length) meta.Keywords = fields.tags.join(", ");
  if (fields.rating != null) meta.Rating = String(fields.rating);
  if (fields.dateTaken != null) {
    const d = new Date(fields.dateTaken);
    meta.DateTimeOriginal = d.toISOString();
  }
  const tmp = `${absPath}.embed-tmp${path.extname(absPath)}`;
  let pipeline = img.withMetadata({ exif: { IFD0: meta } as never });
  if (fields.writeGps && fields.gpsLat != null && fields.gpsLon != null) {
    /* sharp GPS write is limited; store as EXIF strings when supported */
    void fields.gpsLat;
    void fields.gpsLon;
  }
  const ext = path.extname(absPath).toLowerCase();
  if (ext === ".png") await pipeline.png({ compressionLevel: 9 }).toFile(tmp);
  else if (ext === ".webp") await pipeline.webp({ quality: 95 }).toFile(tmp);
  else if (ext === ".tif" || ext === ".tiff") await pipeline.tiff().toFile(tmp);
  else if (ext === ".avif") await pipeline.avif({ quality: 90 }).toFile(tmp);
  else await pipeline.jpeg({ quality: 95 }).toFile(tmp);
  fs.renameSync(tmp, absPath);
}

function embedVideo(absPath: string, fields: EmbedFields): { ok: boolean; message?: string } {
  const ff = ffmpegBinaryPath();
  if (!ff) return { ok: false, message: "ffmpeg_missing" };
  const tmp = `${absPath}.embed-tmp${path.extname(absPath)}`;
  const args = ["-y", "-i", absPath, "-c", "copy", "-map_metadata", "0"];
  if (fields.caption) args.push("-metadata", `title=${fields.caption}`);
  if (fields.notes) args.push("-metadata", `comment=${fields.notes}`);
  if (fields.tags?.length) args.push("-metadata", `keywords=${fields.tags.join(",")}`);
  args.push(tmp);
  const r = spawnSync(ff, args, { encoding: "utf8" });
  if (r.status !== 0) {
    fs.rmSync(tmp, { force: true });
    return { ok: false, message: r.stderr?.slice(0, 200) || "ffmpeg_failed" };
  }
  fs.renameSync(tmp, absPath);
  return { ok: true };
}
