export {
  detectBackupRoot,
  findNestedBackupRoots,
  findAndroidAb,
  type BackupDetection,
  type BackupKind,
} from "./detect.js";
export { backupPhoneBrowserCategories, phoneBrowserPayload, type PhoneBrowserPayload, type PhoneCategoryStatus } from "./phoneBrowser.js";
export type { PhoneBrowserCategory } from "./ios.js";
export {
  getRememberedPassword,
  setRememberedPassword,
  getUnlockCheckpoint,
  setUnlockCheckpoint,
} from "./remembered.js";
export {
  listIosManifestMedia,
  ingestIosManifestIntoCatalog,
  iosHitsToDiscoverEntries,
  iosCategoryAvailability,
  type IosMediaHit,
  type PhoneBrowserCategory,
} from "./ios.js";
export { listLegacyIosMedia } from "./iosLegacy.js";
export {
  classifyAndroidMediaPath,
  classifyIosMediaSource,
  type BackupMediaSource,
} from "./classify.js";
export {
  materializeBackupForScan,
  resolveCatalogMediaRoot,
} from "./materialize.js";
export {
  extractAbToDirectory,
  backupCacheDir,
  readAbHeader,
  checkAbPassword,
  isAbEncrypted,
} from "./androidAb.js";
export {
  tryBackupPassword,
  runBruteForce,
  markUnlocked,
  seedFingerprint,
  type UnlockCheckpoint,
  type UnlockOutcome,
  type UnlockProgress,
} from "./unlock.js";
export {
  variationsForTier,
  obfuscateSample,
  TIER_CAPS,
  type BruteTier,
} from "./passwordVariations.js";
