import fs from "node:fs/promises";
import convert from "heic-convert";
import sharp from "sharp";
import { extractFfmpegFrame } from "./ffmpeg.js";

/** Extensions sharp's Windows libvips build cannot open. */
const FFMPEG_IMAGE_EXT = new Set([".bmp", ".dib"]);
const HEIC_EXT = new Set([".heic", ".heif"]);

export function needsExternalImageDecode(extension: string): boolean {
  const ext = extension.toLowerCase();
  return FFMPEG_IMAGE_EXT.has(ext) || HEIC_EXT.has(ext);
}

/**
 * Decode a still image into a buffer sharp can read (JPEG/PNG pixels),
 * or return the original path when sharp can open it directly.
 */
export async function openImageForSharp(
  absPath: string,
  extension: string,
): Promise<string | Buffer> {
  const ext = extension.toLowerCase();
  if (HEIC_EXT.has(ext)) {
    const input = await fs.readFile(absPath);
    const jpeg = await convert({
      buffer: input,
      format: "JPEG",
      quality: 0.92,
    });
    return Buffer.from(jpeg);
  }
  if (FFMPEG_IMAGE_EXT.has(ext)) {
    const { buffer } = await extractFfmpegFrame(absPath);
    return buffer;
  }
  return absPath;
}

/** Write a JPEG display proxy (used for HEIC in the browser) and return dimensions. */
export async function writeDisplayJpeg(
  absPath: string,
  extension: string,
  destPath: string,
  maxEdge = 2048,
): Promise<{ width: number | null; height: number | null }> {
  const source = await openImageForSharp(absPath, extension);
  const img = sharp(source, { failOn: "none" }).rotate();
  const meta = await img.metadata();
  await img
    .resize(maxEdge, maxEdge, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toFile(destPath);
  return { width: meta.width ?? null, height: meta.height ?? null };
}

/** Resize any supported still into a 320px JPEG thumbnail. */
export async function writePhotoThumbnail(
  absPath: string,
  extension: string,
  thumbPath: string,
): Promise<{ width: number | null; height: number | null }> {
  const source = await openImageForSharp(absPath, extension);
  const img = sharp(source, { failOn: "none" }).rotate();
  const meta = await img.metadata();
  await img
    .resize(320, 320, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toFile(thumbPath);
  return { width: meta.width ?? null, height: meta.height ?? null };
}
