import path from "node:path";
import { extensionOf, kindFromExtension } from "@mediamaster/shared";

export type BackupMediaSource = "camera" | "messages" | "music";

export function normalizeBackupPath(relativePath: string): string {
  return relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
}

/** True when the path is under cache or thumbnail dirs we never index. */
export function isSkippedBackupMediaPath(relativePath: string): boolean {
  const p = `/${normalizeBackupPath(relativePath).toLowerCase()}/`;
  return (
    p.includes("/cache/") ||
    p.includes("/.thumbnails/") ||
    p.includes("/thumbnails/") ||
    p.includes("/stickercache/") ||
    p.includes("/photocloudsharingdata/") ||
    p.includes("/photodata/mutations/") ||
    // iOS Photos generates small proxy JPEGs here; full-res lives under Media/DCIM.
    p.includes("/photodata/thumbnails/")
  );
}

export function isBackupMusicPath(relativePath: string): boolean {
  const normalized = normalizeBackupPath(relativePath).toLowerCase();
  const kind = kindFromExtension(extensionOf(path.basename(normalized)));
  if (kind !== "audio") return false;
  return (
    normalized.includes("itunes_control/music/") ||
    normalized.includes("musiclibrary/") ||
    /(?:^|[/])music[/]/.test(normalized) ||
    normalized.includes("media/audio/") ||
    (normalized.includes("android/media/") && normalized.includes("/audio/"))
  );
}

const APP_MEDIA_HINTS = [
  "whatsapp",
  "com.whatsapp",
  "telegram",
  "org.telegram",
  "skype",
  "com.skype",
  "signal",
  "org.thoughtcrime.securesms",
  "messenger",
  "com.facebook.orca",
  "instagram",
  "com.instagram",
  "viber",
  "com.viber",
  "discord",
  "com.discord",
  "line",
  "jp.naver.line",
  "snapchat",
  "com.snapchat",
  "wickr",
  "threema",
  "session",
  "loki.messenger",
  "element",
  "vector.app",
  "wire",
  "briar",
  "kakao",
  "kakaotalk",
  "tencent",
  "wechat",
  "micromsg",
  "hangouts",
  "shareit",
  "xender",
  "sendanywhere",
  "dropbox",
  "onedrive",
  "skydrive",
  "mega",
  "keepsafe",
  "kii.safe",
  "vaulty",
  "photovault",
  "privatephoto",
  "hidephoto",
  "lockmypic",
  "calculator.vault",
  "hide.calculator",
  "hidepictures",
  "nearbyshare",
  "bluetooth",
  "localsend",
  "secure folder",
  "parallel",
];

export function isBackupMessagePath(relativePath: string): boolean {
  const p = normalizeBackupPath(relativePath).toLowerCase();
  if (
    p.includes("library/sms/attachments/") ||
    p.includes("/mms/") ||
    p.includes("/sms/") ||
    p.includes("mmssms.db") ||
    p.includes("telephony") ||
    p.includes("/bugle/") ||
    p.includes("com.google.android.apps.messaging") ||
    p.includes("com.samsung.android.messaging") ||
    (p.includes("/attachments/") && (p.includes("sms") || p.includes("mms") || p.includes("message")))
  ) {
    return true;
  }
  return APP_MEDIA_HINTS.some((h) => p.includes(h));
}

/**
 * Classify Android / Smart Switch / extracted-.ab media for the library.
 * Non-message, non-music media with a supported extension is camera
 * (covers Screenshots, Downloads, DCIM, and similar).
 * Returns null when the file should not enter the library.
 */
export function classifyAndroidMediaPath(relativePath: string): BackupMediaSource | null {
  if (isSkippedBackupMediaPath(relativePath)) return null;
  const name = path.basename(relativePath);
  const ext = extensionOf(name);
  const kind = kindFromExtension(ext);
  if (!kind) return null;
  if (isBackupMessagePath(relativePath)) return "messages";
  if (isBackupMusicPath(relativePath)) return "music";
  return "camera";
}

/**
 * Classify iOS manifest media. Only camera roll / DCIM, SMS attachments, and music
 * enter the library. Everything else returns null (app sandboxes stay out).
 */
export function classifyIosMediaSource(
  domain: string,
  relativePath: string,
): BackupMediaSource | null {
  if (isSkippedBackupMediaPath(relativePath)) return null;
  const d = domain.toLowerCase();
  const p = normalizeBackupPath(relativePath).toLowerCase();
  const ext = extensionOf(path.basename(relativePath));
  if (!kindFromExtension(ext)) return null;

  if (
    d === "camerarolldomain" ||
    d === "mediadomain" ||
    p.startsWith("media/dcim/") ||
    d.includes("cameraroll")
  ) {
    if (p.includes("library/sms/attachments/")) return "messages";
    if (isBackupMusicPath(relativePath)) return "music";
    // CameraRollDomain also stores Photos proxies (thumbnails, cloud stubs, mutations).
    // Keep DCIM + PhotoData Sync full-res; drop other PhotoData trees.
    if (p.includes("/photodata/") && !p.includes("/photodata/sync/")) return null;
    return "camera";
  }
  if (p.includes("library/sms/attachments/") || d.includes("sms")) return "messages";
  // App-domain messaging / vault media (forensic ingest)
  if (d.startsWith("appdomain-") || d.startsWith("appdomaingroup-") || d.includes("appdomain")) {
    if (isBackupMessagePath(relativePath) || isBackupMessagePath(d) || isBackupMessagePath(`${d}/${p}`)) {
      return "messages";
    }
  }
  if (
    p.startsWith("itunes_control/music/") ||
    p.startsWith("musiclibrary/") ||
    isBackupMusicPath(relativePath)
  ) {
    return "music";
  }
  return null;
}
