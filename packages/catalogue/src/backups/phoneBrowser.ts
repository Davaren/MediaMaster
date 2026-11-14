import path from "node:path";
import { androidAbCategoryAvailability, androidTreeCategoryAvailability } from "./android.js";
import { detectBackupRoot, findAndroidAb, type BackupKind } from "./detect.js";
import { iosCategoryAvailability, type PhoneBrowserCategory } from "./ios.js";
import { takeoutCategoryAvailability } from "./takeout.js";

export type PhoneBrowserCategories = Record<PhoneBrowserCategory, boolean>;

export function backupPhoneBrowserCategories(rootPath: string, kind?: BackupKind): PhoneBrowserCategories {
  const detected = kind ? { kind, indexesLibraryMedia: false, locked: false, label: "", markers: [] } : detectBackupRoot(rootPath);
  const k = detected?.kind;
  if (!k) {
    return emptyCategories();
  }
  switch (k) {
    case "ios":
    case "ios_legacy":
      return iosCategoryAvailability(rootPath);
    case "takeout":
      return takeoutCategoryAvailability(rootPath);
    case "android_tree":
    case "smart_switch":
      return androidTreeCategoryAvailability(rootPath);
    case "android_ab": {
      const ab = findAndroidAb(path.resolve(rootPath));
      return androidAbCategoryAvailability(rootPath, ab);
    }
  case "icloud_stub":
    return emptyCategories();
  default:
    return emptyCategories();
  }
}

function emptyCategories(): PhoneBrowserCategories {
  return {
    messages: false,
    contacts: false,
    calendar: false,
    notes: false,
    email: false,
    calls: false,
    voicemail: false,
    web: false,
    apps: false,
    music: false,
    camera: false,
  };
}