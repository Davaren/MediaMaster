import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

type TlvMap = Map<string, Buffer[]>;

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

function aesUnwrap(kek: Buffer, wrapped: Buffer): Buffer {
  const n = wrapped.length / 8 - 1;
  if (n < 1) throw new Error("Invalid wrapped key length");
  const a = Buffer.from(wrapped.subarray(0, 8));
  const r: Buffer[] = [];
  for (let i = 0; i < n; i++) {
    r.push(Buffer.from(wrapped.subarray(8 + i * 8, 16 + i * 8)));
  }
  const cipher = crypto.createDecipheriv("aes-256-ecb", kek, null);
  cipher.setAutoPadding(false);
  for (let j = 5; j >= 0; j--) {
    for (let i = n; i >= 1; i--) {
      const t = n * j + i;
      const b = Buffer.alloc(8);
      b.writeUInt32BE(Math.floor(t / 0x100000000), 0);
      b.writeUInt32BE(t >>> 0, 4);
      const buf = Buffer.concat([a, b, r[i - 1]!]);
      const out = Buffer.concat([cipher.update(buf), cipher.final()]);
      a.set(out.subarray(0, 8));
      r[i - 1] = out.subarray(8, 16);
    }
  }
  if (a.toString("hex") !== "a6a6a6a6a6a6a6a6") {
    throw new Error("AES key unwrap failed");
  }
  return Buffer.concat(r);
}

/**
 * Extract BackupKeyBag blob from Manifest.plist (binary or XML).
 */
export function extractBackupKeyBag(manifestPlist: Buffer): Buffer | null {
  // XML plist base64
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
    // Dynamic import kept sync via createRequire-style: package is CJS.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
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

export function tryUnlockIosKeybag(backupRoot: string, password: string): boolean {
  const plistPath = path.join(backupRoot, "Manifest.plist");
  if (!fs.existsSync(plistPath)) return false;
  const plist = fs.readFileSync(plistPath);
  const looksEncrypted =
    /IsEncrypted[\s\S]{0,40}true/i.test(plist.toString("latin1")) || plist.includes("BackupKeyBag");
  if (!looksEncrypted) return true;
  if (!password) return false;
  const keybagData = extractBackupKeyBag(plist);
  if (!keybagData) return false;
  try {
    const attrs = readTlv(keybagData);
    const dpsl = attrs.get("DPSL")?.[0];
    const dpw = attrs.get("DPWK")?.[0];
    const salt = attrs.get("SALT")?.[0];
    const iterBuf = attrs.get("ITER")?.[0];
    if (!salt || !iterBuf) return false;
    const iterations = iterBuf.readUInt32BE(0);
    let kek = crypto.pbkdf2Sync(password, salt, iterations, 32, "sha1");
    if (dpsl && dpw) {
      const doubleSalt = crypto.pbkdf2Sync(password, dpsl, 32, 32, "sha256");
      kek = Buffer.from(aesUnwrap(doubleSalt, dpw));
    }
    const classes = attrs.get("CLAS") ?? [];
    const wpky = attrs.get("WPKY") ?? [];
    let unlocked = 0;
    for (let i = 0; i < classes.length; i++) {
      const wrapped = wpky[i];
      if (!wrapped) continue;
      try {
        aesUnwrap(kek, wrapped);
        unlocked += 1;
      } catch {
        /* class may not unwrap */
      }
    }
    return unlocked > 0;
  } catch {
    return false;
  }
}

/**
 * Decrypt an iOS backup file blob into the cache directory when a wrapped key is available.
 * Without per-file keys from Manifest.db, returns false (caller keeps encrypted path).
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
    const decipher = crypto.createDecipheriv(
      fileKey.length === 16 ? "aes-128-cbc" : "aes-256-cbc",
      fileKey,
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
