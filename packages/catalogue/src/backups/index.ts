export {
  detectBackupRoot,
  findNestedBackupRoots,
  findAndroidAb,
  type BackupDetection,
  type BackupKind,
} from "./detect.js";
export { backupPhoneBrowserCategories, phoneBrowserPayload, type PhoneBrowserPayload, type PhoneCategoryStatus } from "./phoneBrowser.js";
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
  healSkippedIosBackupFiles,
  type IosMediaHit,
  type PhoneBrowserCategory,
} from "./ios.js";
export {
  listLegacyIosMedia,
  resolveLegacyMbdbFile,
  resolveLegacyBlobPath,
} from "./iosLegacy.js";
export { iosBackupIsEncrypted, readIosDeviceName } from "./iosPlist.js";
export { textFromAttributedBody } from "./attributedBody.js";
export {
  unlockIosKeybag,
  decryptIosBlobToCache,
  parseEncryptionKeyBlob,
  aesUnwrap,
  aesWrap,
} from "./iosKeybag.js";
export {
  resolveIosDbDecrypted,
  encryptedIosNeedsUnlock,
  type IosDecryptContext,
} from "./iosDecrypt.js";
export {
  listPhoneCategory,
  listChatMessages,
  listChatMedia,
  getPhoneContact,
  getPhoneNote,
  getPhoneCalendarEvent,
  getPhoneMail,
  getPhoneCall,
  resolveIosDb,
  resolveMessageOrigin,
  resolveVoicemailAudioPath,
  type MessageOrigin,
  type PhoneListItem,
  type PhoneMessage,
  type PhoneChatMessagesResult,
  type PhoneChatMediaItem,
  type PhoneChatMediaResult,
  type PhoneContactDetail,
  type PhoneContactField,
  type PhoneContactMediaItem,
  type PhoneNoteDetail,
  type PhoneCalendarDetail,
  type PhoneMailDetail,
  type PhoneCallDetail,
} from "./phoneData.js";
export {
  APP_REGISTRY,
  detectRegisteredApps,
  listRegisteredAppChats,
  listRegisteredAppMessages,
  isAppNamespacedChatId,
  type AppMessengerId,
} from "./appMessaging.js";
export {
  detectWhatsAppCryptFiles,
  resolveWhatsAppMsgstore,
  decryptWhatsAppCrypt,
} from "./whatsappCrypt.js";
export { exportPhoneBackupForensic } from "./phoneExport.js";
export {
  decodeAppleNoteData,
  appleNoteToHtml,
  plainOrMarkdownToHtml,
} from "./appleNotes.js";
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
