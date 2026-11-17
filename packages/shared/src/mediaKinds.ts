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

/** Containers a browser <video> element can play directly. */
const BROWSER_VIDEO = new Set([".mp4", ".m4v", ".mov", ".webm"]);

/**
 * AVI, MKV, WMV, 3GP, and MPEG transport streams are indexed, but browsers will
 * not decode them. HEVC (hvc1/hev1) inside .mov/.mp4 likewise needs an H.264
 * proxy on platforms without a hardware HEVC decoder.
 */
export function needsPlaybackTranscode(name: string, codec?: string | null): boolean {
  if (codec === "hevc") return true;
  const ext = extensionOf(name);
  return VIDEO.has(ext) && !BROWSER_VIDEO.has(ext);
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
