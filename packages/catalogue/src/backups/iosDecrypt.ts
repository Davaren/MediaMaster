import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { createRequire } from "node:module";
import { backupCacheDir } from "./androidAb.js";
import {
  decryptIosBlobToCache,
  decryptManifestDb,
  parseEncryptionKeyBlob,
  unlockIosKeybag,
  type IosKeybagUnlock,
} from "./iosKeybag.js";
import { iosBackupIsEncrypted } from "./iosPlist.js";
import { resolveLegacyMbdbFile } from "./iosLegacy.js";

const require = createRequire(import.meta.url);

export type IosDecryptContext = {
  backupRoot: string;
  dataDir: string;
  catalogId: string;
  password: string | null;
};

function isSqliteHeader(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(16);
      const n = fs.readSync(fd, buf, 0, 16, 0);
      return n >= 16 && buf.subarray(0, 15).toString("utf8") === "SQLite format 3";
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function iosDecryptCacheDir(dataDir: string, catalogId: string): string {
  return path.join(backupCacheDir(dataDir, catalogId), "ios-decrypt");
}

function loadUnlock(ctx: IosDecryptContext): IosKeybagUnlock | null {
  if (!iosBackupIsEncrypted(ctx.backupRoot)) return null;
  if (!ctx.password) return null;
  return unlockIosKeybag(ctx.backupRoot, ctx.password);
}

/**
 * Open Manifest.db, decrypting into cache when the on-disk file is encrypted.
 */
export function resolveManifestDbPath(ctx: IosDecryptContext | null, backupRoot: string): string | null {
  const raw = path.join(backupRoot, "Manifest.db");
  if (!fs.existsSync(raw)) return null;
  if (isSqliteHeader(raw)) return raw;
  if (!ctx?.password) return null;
  const unlock = loadUnlock(ctx);
  if (!unlock?.manifestKey || unlock.classKeys.size === 0) return null;
  const dest = path.join(iosDecryptCacheDir(ctx.dataDir, ctx.catalogId), "Manifest.db");
  if (fs.existsSync(dest) && isSqliteHeader(dest)) return dest;
  const ok = decryptManifestDb({
    sourcePath: raw,
    destPath: dest,
    manifestKey: unlock.manifestKey,
    classKeys: unlock.classKeys,
  });
  return ok && isSqliteHeader(dest) ? dest : null;
}

function encryptionKeyFromFilePlist(fileBlob: Buffer): Buffer | null {
  try {
    const bplist = require("bplist-parser") as {
      parseBuffer: (buf: Buffer) => unknown[];
    };
    const parsed = bplist.parseBuffer(fileBlob);
    const root = parsed?.[0] as Record<string, unknown> | undefined;
    if (!root) return null;
    // Common shapes: EncryptionKey as Buffer, or nested dict with NS.data / data
    const key = root.EncryptionKey;
    if (Buffer.isBuffer(key)) return key;
    if (key && typeof key === "object") {
      const nested = key as { data?: Buffer; NS?: { data?: Buffer } };
      if (Buffer.isBuffer(nested.data)) return nested.data;
      if (Buffer.isBuffer(nested.NS?.data)) return nested.NS.data;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function decryptBlobIfNeeded(
  ctx: IosDecryptContext,
  unlock: IosKeybagUnlock,
  sourcePath: string,
  fileId: string,
  filePlist: Buffer | null,
): string | null {
  if (isSqliteHeader(sourcePath) || !filePlist) {
    // Non-DB blobs (attachments) may still be encrypted without sqlite header.
    if (isSqliteHeader(sourcePath)) return sourcePath;
  }
  if (isSqliteHeader(sourcePath)) return sourcePath;

  const encKey = filePlist ? encryptionKeyFromFilePlist(filePlist) : null;
  if (!encKey) {
    // Unencrypted non-sqlite (shouldn't happen for DBs) or missing key.
    return isSqliteHeader(sourcePath) ? sourcePath : null;
  }
  const parsed = parseEncryptionKeyBlob(encKey);
  if (!parsed) return null;
  const classKey = unlock.classKeys.get(parsed.classId);
  if (!classKey) return null;
  const dest = path.join(iosDecryptCacheDir(ctx.dataDir, ctx.catalogId), "files", fileId);
  if (fs.existsSync(dest) && (isSqliteHeader(dest) || fs.statSync(dest).size > 0)) {
    // Prefer cached decrypt when present.
    if (isSqliteHeader(dest) || !isSqliteHeader(sourcePath)) return dest;
  }
  const ok = decryptIosBlobToCache({
    sourcePath,
    destPath: dest,
    classKey,
    wrappedKey: parsed.wrappedKey,
  });
  return ok ? dest : null;
}

/**
 * Resolve an iOS backup database path (Manifest.db / mbdb), decrypting when needed.
 */
export function resolveIosDbDecrypted(
  backupRoot: string,
  likePatterns: string[],
  ctx?: IosDecryptContext | null,
): string | null {
  const manifestPath = resolveManifestDbPath(ctx ?? null, backupRoot);
  if (manifestPath) {
    let mdb: Database.Database | null = null;
    try {
      mdb = new Database(manifestPath, { readonly: true, fileMustExist: true });
      const unlock =
        ctx && iosBackupIsEncrypted(backupRoot) && ctx.password ? loadUnlock(ctx) : null;
      for (const like of likePatterns) {
        const row = mdb
          .prepare(
            `SELECT fileID, file FROM Files WHERE relativePath LIKE ? LIMIT 1`,
          )
          .get(like) as { fileID: string; file?: Buffer } | undefined;
        if (!row) continue;
        const sharded = path.join(backupRoot, row.fileID.slice(0, 2), row.fileID);
        const flat = path.join(backupRoot, row.fileID);
        const disk = fs.existsSync(sharded) ? sharded : fs.existsSync(flat) ? flat : null;
        if (!disk) continue;
        if (isSqliteHeader(disk)) return disk;
        if (unlock && ctx) {
          const decrypted = decryptBlobIfNeeded(
            ctx,
            unlock,
            disk,
            row.fileID,
            row.file ? Buffer.from(row.file) : null,
          );
          if (decrypted && (isSqliteHeader(decrypted) || fs.existsSync(decrypted))) {
            return decrypted;
          }
        }
      }
    } catch {
      /* fall through */
    } finally {
      mdb?.close();
    }
  }
  return resolveLegacyMbdbFile(backupRoot, likePatterns);
}

/**
 * Decrypt a single known blob by fileID when phone browser needs attachment bytes.
 */
export function decryptIosFileById(
  ctx: IosDecryptContext,
  fileId: string,
  sourcePath: string,
  filePlist: Buffer | null,
): string | null {
  if (isSqliteHeader(sourcePath)) return sourcePath;
  const unlock = loadUnlock(ctx);
  if (!unlock) return isSqliteHeader(sourcePath) ? sourcePath : null;
  return decryptBlobIfNeeded(ctx, unlock, sourcePath, fileId, filePlist);
}

export function hasIosDecryptPassword(ctx: IosDecryptContext | null | undefined): boolean {
  return !!(ctx?.password && iosBackupIsEncrypted(ctx.backupRoot));
}

export function encryptedIosNeedsUnlock(backupRoot: string, password: string | null | undefined): boolean {
  return iosBackupIsEncrypted(backupRoot) && !password;
}
