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
]);

/** Containers a browser <video> element can play directly. */
const BROWSER_VIDEO = new Set([".mp4", ".m4v", ".mov", ".webm"]);

/**
 * AVI, MKV, WMV, and MPEG transport streams are indexed, but browsers will not
 * decode them. Playback serves an H.264 MP4 proxy instead.
 */
export function needsPlaybackTranscode(name: string): boolean {
  const ext = extensionOf(name);
  return VIDEO.has(ext) && !BROWSER_VIDEO.has(ext);
}

const AUDIO = new Set([".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg", ".aiff", ".aif"]);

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
