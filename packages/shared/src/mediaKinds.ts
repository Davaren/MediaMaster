export type MediaKind = "photo" | "video" | "audio";

const PHOTO = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".bmp",
  ".webp",
  ".tif",
  ".tiff",
  ".heic",
  ".heif",
  ".avif",
  ".dng",
  ".cr2",
  ".cr3",
  ".nef",
  ".arw",
]);

const VIDEO = new Set([
  ".mp4",
  ".m4v",
  ".mov",
  ".avi",
  ".mkv",
  ".webm",
  ".wmv",
  ".mts",
  ".m2ts",
  ".3gp",
  ".ts",
]);

/**
 * Containers a browser <video> element can usually play directly.
 * `.mov` is intentionally excluded: Chromium often rejects `video/quicktime`
 * even for H.264, and iPhone `.mov` is frequently HEVC.
 */
const BROWSER_VIDEO = new Set([".mp4", ".m4v", ".webm"]);

/**
 * AVI, MKV, WMV, 3GP, MPEG transport streams, and QuickTime `.mov` need a
 * browser-safe MP4 proxy. HEVC / unknown non-H.264 codecs inside `.mp4` /
 * `.m4v` likewise need an H.264 proxy on platforms without hardware HEVC.
 */
export function needsPlaybackTranscode(name: string, codec?: string | null): boolean {
  if (codec === "hevc" || codec === "other") return true;
  const ext = extensionOf(name);
  if (!VIDEO.has(ext)) return false;
  if (!BROWSER_VIDEO.has(ext)) return true;
  // Browser container but codec unknown: keep direct play (enrich / serve-time
  // probe should fill HEVC). Explicit non-H.264 already returned above.
  return false;
}

/** Prefer a cheap remux when the source is already H.264 in a QuickTime/MP4 family file. */
export function prefersPlaybackRemux(name: string, codec?: string | null): boolean {
  if (codec !== "h264") return false;
  const ext = extensionOf(name);
  return ext === ".mov" || ext === ".mp4" || ext === ".m4v";
}

/** HEIC/HEIF stills need a JPEG proxy; browsers will not decode them natively. */
const BROWSER_IMAGE_PROXY = new Set([".heic", ".heif"]);

export function needsImageProxy(name: string): boolean {
  return BROWSER_IMAGE_PROXY.has(extensionOf(name));
}

const AUDIO = new Set([
  ".mp3",
  ".m4a",
  ".aac",
  ".flac",
  ".wav",
  ".ogg",
  ".aiff",
  ".aif",
  ".amr",
]);

const RAW = new Set([".dng", ".cr2", ".cr3", ".nef", ".arw"]);

export const DEFAULT_IGNORE_NAMES = [
  "Thumbs.db",
  "@eaDir",
  ".DS_Store",
  "desktop.ini",
  ".thumbnails",
];

export function extensionOf(name: string): string {
  const i = name.lastIndexOf(".");
  if (i < 0) return "";
  return name.slice(i).toLowerCase();
}

export function kindFromExtension(ext: string): MediaKind | null {
  const e = ext.toLowerCase();
  if (PHOTO.has(e)) return "photo";
  if (VIDEO.has(e)) return "video";
  if (AUDIO.has(e)) return "audio";
  return null;
}

export function isRawExtension(ext: string): boolean {
  return RAW.has(ext.toLowerCase());
}

export function isSupportedMediaName(name: string): boolean {
  return kindFromExtension(extensionOf(name)) !== null;
}
