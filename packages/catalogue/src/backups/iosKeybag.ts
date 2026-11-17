import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { iosBackupIsEncrypted } from "./iosPlist.js";

const require = createRequire(import.meta.url);

type TlvMap = Map<string, Buffer[]>;

export type IosClassKeys = Map<number, Buffer>;

export type IosKeybagUnlock = {
  classKeys: IosClassKeys;
  /** Manifest.db encryption key from Manifest.plist when present. */
  manifestKey: Buffer | null;
};

function readTlv(data: Buffer): TlvMap {
  const map: TlvMap = new Map();
  let offset = 0;
  while (offset + 8 <= data.length) {
    const tag = data.subarray(offset, offset + 4).toString("ascii");
    offset += 4;
    const length = data.readUInt32BE(offset);
    offset += 4;
    if (offset + length > data.length) break;
    const value = data.subarray(offset, offset + length);
    offset += length;
    const list = map.get(tag) ?? [];
    list.push(value);
    map.set(tag, list);
  }
  return map;
}

/** RFC 3394 AES Key Wrap unwrap (Apple iOS backup class / file keys). */
export function aesUnwrap(kek: Buffer, wrapped: Buffer): Buffer {
  if (wrapped.length % 8 !== 0 || wrapped.length < 24) {
    throw new Error("Invalid wrapped key length");
  }
  const n = wrapped.length / 8 - 1;
  let a = Buffer.from(wrapped.subarray(0, 8));
  const r: Buffer[] = [];
  for (let i = 0; i < n; i++) {
    r.push(Buffer.from(wrapped.subarray(8 + i * 8, 16 + i * 8)));
  }
  const algo = kek.length === 16 ? "aes-128-ecb" : "aes-256-ecb";
  for (let j = 5; j >= 0; j--) {
    for (let i = n; i >= 1; i--) {
      const t = n * j + i;
      const tBuf = Buffer.alloc(8);
      tBuf.writeUInt32BE(Math.floor(t / 0x100000000), 0);
      tBuf.writeUInt32BE(t >>> 0, 4);
      const aXor = Buffer.alloc(8);
      for (let k = 0; k < 8; k++) aXor[k] = a[k]! ^ tBuf[k]!;
      const block = Buffer.concat([aXor, r[i - 1]!]);
      const decipher = crypto.createDecipheriv(algo, kek, null);
      decipher.setAutoPadding(false);
      const out = Buffer.concat([decipher.update(block), decipher.final()]);
      a = out.subarray(0, 8);
      r[i - 1] = out.subarray(8, 16);
    }
  }
  if (a.toString("hex") !== "a6a6a6a6a6a6a6a6") {
    throw new Error("AES key unwrap failed");
  }
  return Buffer.concat(r);
}

/** RFC 3394 AES Key Wrap (for tests and round-trips). */
export function aesWrap(kek: Buffer, key: Buffer): Buffer {
  if (key.length % 8 !== 0 || key.length < 16) throw new Error("Invalid key length");
  const n = key.length / 8;
  let a = Buffer.from("a6a6a6a6a6a6a6a6", "hex");
  const r: Buffer[] = [];
  for (let i = 0; i < n; i++) r.push(Buffer.from(key.subarray(i * 8, i * 8 + 8)));
  const algo = kek.length === 16 ? "aes-128-ecb" : "aes-256-ecb";
  for (let j = 0; j <= 5; j++) {
    for (let i = 1; i <= n; i++) {
      const block = Buffer.concat([a, r[i - 1]!]);
      const cipher = crypto.createCipheriv(algo, kek, null);
      cipher.setAutoPadding(false);
      const out = Buffer.concat([cipher.update(block), cipher.final()]);
      const t = n * j + i;
      const tBuf = Buffer.alloc(8);
      tBuf.writeUInt32BE(Math.floor(t / 0x100000000), 0);
      tBuf.writeUInt32BE(t >>> 0, 4);
      a = out.subarray(0, 8);
      for (let k = 0; k < 8; k++) a[k] = a[k]! ^ tBuf[k]!;
      r[i - 1] = out.subarray(8, 16);
    }
  }
  return Buffer.concat([a, ...r]);
}

/**
 * Extract BackupKeyBag blob from Manifest.plist (binary or XML).
 */
export function extractBackupKeyBag(manifestPlist: Buffer): Buffer | null {
  const xml = /<key>BackupKeyBag<\/key>\s*<data>\s*([^<]+)\s*<\/data>/i.exec(
    manifestPlist.toString("utf8"),
  );
  if (xml?.[1]) {
    try {
      return Buffer.from(xml[1].replace(/\s+/g, ""), "base64");
    } catch {
      /* continue */
    }
  }
  try {
    const bplist = require("bplist-parser") as {
      parseBuffer: (buf: Buffer) => unknown[];
    };
    const parsed = bplist.parseBuffer(manifestPlist);
    const root = parsed?.[0] as { BackupKeyBag?: Buffer } | undefined;
    if (root?.BackupKeyBag && Buffer.isBuffer(root.BackupKeyBag)) {
      return root.BackupKeyBag;
    }
  } catch {
    /* not binary plist or missing key */
  }
  const marker = Buffer.from("BackupKeyBag", "ascii");
  const idx = manifestPlist.indexOf(marker);
  if (idx < 0) return null;
  for (let i = idx; i < manifestPlist.length - 8; i++) {
    if (manifestPlist.subarray(i, i + 4).toString("ascii") === "VERS") {
      return manifestPlist.subarray(i);
    }
  }
  return null;
}

function extractManifestKey(manifestPlist: Buffer): Buffer | null {
  try {
    const bplist = require("bplist-parser") as {
      parseBuffer: (buf: Buffer) => unknown[];
    };
    const parsed = bplist.parseBuffer(manifestPlist);
    const root = parsed?.[0] as { ManifestKey?: Buffer } | undefined;
    if (root?.ManifestKey && Buffer.isBuffer(root.ManifestKey)) {
      return root.ManifestKey;
    }
  } catch {
    /* XML fallback */
  }
  const xml = /<key>ManifestKey<\/key>\s*<data>\s*([^<]+)\s*<\/data>/i.exec(
    manifestPlist.toString("utf8"),
  );
  if (xml?.[1]) {
    try {
      return Buffer.from(xml[1].replace(/\s+/g, ""), "base64");
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Unlock the backup keybag and return per-class keys for file decrypt.
 */
export function unlockIosKeybag(backupRoot: string, password: string): IosKeybagUnlock | null {
  const plistPath = path.join(backupRoot, "Manifest.plist");
  if (!fs.existsSync(plistPath)) return null;
  if (!iosBackupIsEncrypted(backupRoot)) {
    return { classKeys: new Map(), manifestKey: null };
  }
  if (!password) return null;
  const plist = fs.readFileSync(plistPath);
  const keybagData = extractBackupKeyBag(plist);
  if (!keybagData) return null;
  try {
    const attrs = readTlv(keybagData);
    const dpsl = attrs.get("DPSL")?.[0];
    const dpw = attrs.get("DPWK")?.[0];
    const salt = attrs.get("SALT")?.[0];
    const iterBuf = attrs.get("ITER")?.[0];
    if (!salt || !iterBuf) return null;
    const iterations = iterBuf.readUInt32BE(0);
    let kek = crypto.pbkdf2Sync(password, salt, iterations, 32, "sha1");
    if (dpsl && dpw) {
      const doubleSalt = crypto.pbkdf2Sync(password, dpsl, 32, 32, "sha256");
      kek = Buffer.from(aesUnwrap(doubleSalt, dpw));
    }
    const classes = attrs.get("CLAS") ?? [];
    const wpky = attrs.get("WPKY") ?? [];
    const classKeys: IosClassKeys = new Map();
    for (let i = 0; i < classes.length; i++) {
      const clasBuf = classes[i];
      const wrapped = wpky[i];
      if (!clasBuf || !wrapped) continue;
      const classId = clasBuf.length >= 4 ? clasBuf.readUInt32BE(clasBuf.length - 4) : clasBuf[0]!;
      try {
        classKeys.set(classId, aesUnwrap(kek, wrapped));
      } catch {
        /* class may not unwrap */
      }
    }
    if (classKeys.size === 0) return null;
    return { classKeys, manifestKey: extractManifestKey(plist) };
  } catch {
    return null;
  }
}

export function tryUnlockIosKeybag(backupRoot: string, password: string): boolean {
  return unlockIosKeybag(backupRoot, password) != null;
}

/**
 * Parse EncryptionKey blob: 4-byte protection class (BE) + AES-wrapped file key.
 */
export function parseEncryptionKeyBlob(blob: Buffer): { classId: number; wrappedKey: Buffer } | null {
  if (!blob || blob.length < 12) return null;
  const classId = blob.readUInt32BE(0);
  const wrappedKey = blob.subarray(4);
  if (wrappedKey.length % 8 !== 0 || wrappedKey.length < 16) return null;
  return { classId, wrappedKey };
}

/**
 * Decrypt an iOS backup file blob into the cache directory.
 * EncryptionKey layout: 4-byte class id + wrapped key; unwrap with the matching class key.
 */
export function decryptIosBlobToCache(opts: {
  sourcePath: string;
  destPath: string;
  classKey: Buffer;
  wrappedKey: Buffer;
}): boolean {
  try {
    const fileKey = aesUnwrap(opts.classKey, opts.wrappedKey);
    const data = fs.readFileSync(opts.sourcePath);
    const iv = Buffer.alloc(16, 0);
    // File key from unwrap is typically 32 bytes; some older backups use 16.
    const key =
      fileKey.length === 16 || fileKey.length === 32
        ? fileKey
        : fileKey.length > 32
          ? fileKey.subarray(0, 32)
          : fileKey.subarray(0, 16);
    const decipher = crypto.createDecipheriv(
      key.length === 16 ? "aes-128-cbc" : "aes-256-cbc",
      key,
      iv,
    );
    decipher.setAutoPadding(true);
    const out = Buffer.concat([decipher.update(data), decipher.final()]);
    fs.mkdirSync(path.dirname(opts.destPath), { recursive: true });
    fs.writeFileSync(opts.destPath, out);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decrypt Manifest.db when ManifestKey is present (class id + wrapped key).
 */
export function decryptManifestDb(opts: {
  sourcePath: string;
  destPath: string;
  manifestKey: Buffer;
  classKeys: IosClassKeys;
}): boolean {
  const parsed = parseEncryptionKeyBlob(opts.manifestKey);
  if (!parsed) return false;
  const classKey = opts.classKeys.get(parsed.classId);
  if (!classKey) return false;
  return decryptIosBlobToCache({
    sourcePath: opts.sourcePath,
    destPath: opts.destPath,
    classKey,
    wrappedKey: parsed.wrappedKey,
  });
}
