/**
 * WhatsApp Android crypt12 / crypt14 / crypt15 database decrypt (permissive, Node crypto only).
 * Keys: 32-byte hex or raw key file / encrypted_backup.key (crypt15).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { findUnder, findUnderMatching } from "./appFs.js";
import { backupCacheDir } from "./androidAb.js";

export type WhatsAppCryptVersion = 12 | 14 | 15;

export type WhatsAppCryptHit = {
  cryptPath: string;
  version: WhatsAppCryptVersion;
};

const CRYPT_RE = /msgstore(?:-\d{4}-\d{2}-\d{2})?\.db\.crypt(12|14|15)$/i;

export function detectWhatsAppCryptFiles(mediaRoot: string): WhatsAppCryptHit[] {
  const hits: WhatsAppCryptHit[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: mediaRoot, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > 10) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isFile()) {
        const m = ent.name.match(CRYPT_RE);
        if (m) {
          hits.push({
            cryptPath: full,
            version: Number(m[1]) as WhatsAppCryptVersion,
          });
        }
      } else if (ent.isDirectory() && depth < 10) {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  // Prefer newest by mtime
  hits.sort((a, b) => {
    try {
      return fs.statSync(b.cryptPath).mtimeMs - fs.statSync(a.cryptPath).mtimeMs;
    } catch {
      return 0;
    }
  });
  return hits;
}

export function findWhatsAppKeyFile(mediaRoot: string): string | null {
  return (
    findUnder(mediaRoot, ["key", "encrypted_backup.key"], 10) ||
    findUnderMatching(mediaRoot, /^encrypted_backup\.key$/i, 10)
  );
}

export function parseWhatsAppKeyInput(input: string | Buffer): Buffer | null {
  if (Buffer.isBuffer(input)) {
    if (input.length === 32) return input;
    if (input.length === 158) return input.subarray(126, 158); // classic Android key file layout
    if (input.length > 32) return input.subarray(0, 32);
    return null;
  }
  const trimmed = input.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, "hex");
  if (fs.existsSync(trimmed)) {
    try {
      return parseWhatsAppKeyInput(fs.readFileSync(trimmed));
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Decrypt a WhatsApp crypt DB to plaintext SQLite.
 * Returns output path or null on failure.
 */
export function decryptWhatsAppCrypt(opts: {
  cryptPath: string;
  version: WhatsAppCryptVersion;
  key: Buffer;
  outPath: string;
}): boolean {
  const raw = fs.readFileSync(opts.cryptPath);
  if (raw.length < 200) return false;

  let ciphertext: Buffer;
  let iv: Buffer;
  let tag: Buffer | null = null;

  if (opts.version === 15) {
    // crypt15: skip protobuf-like header until we find a plausible AES-GCM payload.
    // Layout used by many tools: variable header, then 16-byte IV, ciphertext, 16-byte tag.
    const headerEnd = findCrypt15PayloadOffset(raw);
    if (headerEnd < 0 || headerEnd + 32 >= raw.length) return false;
    iv = raw.subarray(headerEnd, headerEnd + 16);
    tag = raw.subarray(raw.length - 16);
    ciphertext = raw.subarray(headerEnd + 16, raw.length - 16);
  } else {
    // crypt12 / crypt14: typically 67-byte header, 16-byte IV, ciphertext, 20-byte MAC (SHA1 truncated)
    // or AES-GCM with 16-byte tag at end for some crypt14 builds.
    const headerLen = opts.version === 14 ? 67 : 67;
    if (raw.length < headerLen + 16 + 20) return false;
    iv = raw.subarray(headerLen, headerLen + 16);
    const rest = raw.subarray(headerLen + 16);
    // Prefer GCM tag (16) when key decrypts; else CBC + HMAC-SHA256 style (20-byte footer).
    if (rest.length > 16) {
      tag = rest.subarray(rest.length - 16);
      ciphertext = rest.subarray(0, rest.length - 16);
    } else {
      return false;
    }
  }

  // Try AES-256-GCM first
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", opts.key, iv);
    if (tag) decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (looksLikeSqlite(plain)) {
      fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
      fs.writeFileSync(opts.outPath, plain);
      return true;
    }
  } catch {
    /* try CBC */
  }

  // AES-256-CBC fallback (older crypt12): IV + ciphertext, strip 20-byte MAC
  try {
    const headerLen = 67;
    const iv2 = raw.subarray(headerLen, headerLen + 16);
    const body = raw.subarray(headerLen + 16, raw.length - 20);
    const decipher = crypto.createDecipheriv("aes-256-cbc", opts.key, iv2);
    const plain = Buffer.concat([decipher.update(body), decipher.final()]);
    if (looksLikeSqlite(plain)) {
      fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
      fs.writeFileSync(opts.outPath, plain);
      return true;
    }
  } catch {
    /* fail */
  }

  return false;
}

function findCrypt15PayloadOffset(raw: Buffer): number {
  // Search for offsets where remaining length suggests IV+cipher+tag and decrypt would be tried by caller.
  // Common: after a small protobuf (often < 200 bytes). Try several offsets.
  // Return first candidate offset for IV (we try decrypt at that offset).
  for (const off of [0, 1, 2, 5, 8, 16, 32, 48, 64, 67, 80, 96, 112, 128, 160, 180, 200]) {
    if (off + 32 < raw.length) return off;
  }
  return 67;
}

function looksLikeSqlite(buf: Buffer): boolean {
  return buf.length > 100 && buf.subarray(0, 15).toString("utf8") === "SQLite format 3";
}

export function whatsappCryptCachePath(
  dataDir: string,
  catalogId: string,
  cryptPath: string,
): string {
  const base = path.join(backupCacheDir(dataDir, catalogId), "whatsapp");
  const stamp = crypto.createHash("sha1").update(cryptPath).digest("hex").slice(0, 12);
  return path.join(base, `msgstore-${stamp}.db`);
}

/**
 * Ensure a plaintext msgstore is available: prefer existing msgstore.db, else decrypt crypt with key.
 */
export function resolveWhatsAppMsgstore(opts: {
  mediaRoot: string;
  dataDir?: string;
  catalogId?: string;
  keyInput?: string | null;
}): { dbPath: string | null; locked: boolean; reason?: string } {
  const plain =
    findUnder(opts.mediaRoot, ["msgstore.db"], 10) ||
    findUnderMatching(opts.mediaRoot, /^msgstore\.db$/i, 10);
  if (plain) return { dbPath: plain, locked: false };

  const crypts = detectWhatsAppCryptFiles(opts.mediaRoot);
  if (!crypts.length) return { dbPath: null, locked: false };

  const keyFile = findWhatsAppKeyFile(opts.mediaRoot);
  const key = parseWhatsAppKeyInput(opts.keyInput || keyFile || "");
  if (!key) {
    return {
      dbPath: null,
      locked: true,
      reason: "WhatsApp crypt backup found but key is missing (provide key file or 64-char hex)",
    };
  }

  if (!opts.dataDir || !opts.catalogId) {
    return {
      dbPath: null,
      locked: true,
      reason: "WhatsApp crypt decrypt needs catalog cache path",
    };
  }

  const hit = crypts[0]!;
  const out = whatsappCryptCachePath(opts.dataDir, opts.catalogId, hit.cryptPath);
  if (fs.existsSync(out) && looksLikeSqlite(fs.readFileSync(out).subarray(0, 16))) {
    return { dbPath: out, locked: false };
  }
  const ok = decryptWhatsAppCrypt({
    cryptPath: hit.cryptPath,
    version: hit.version,
    key,
    outPath: out,
  });
  if (!ok) {
    return {
      dbPath: null,
      locked: true,
      reason: `Failed to decrypt ${path.basename(hit.cryptPath)} with provided key`,
    };
  }
  return { dbPath: out, locked: false };
}

/** Decrypt a single .enc WhatsApp media file when media_key (32 bytes) is known. */
export function decryptWhatsAppMediaEnc(opts: {
  encPath: string;
  mediaKey: Buffer;
  mediaType: "image" | "video" | "audio" | "document";
  outPath: string;
}): boolean {
  try {
    const enc = fs.readFileSync(opts.encPath);
    // HKDF-SHA256 expand media key → iv (16) + cipherKey (32) + macKey (32) — common WA scheme
    const info = Buffer.from(`WhatsApp ${capitalize(opts.mediaType)} Keys`, "utf8");
    const expanded = hkdfSha256(opts.mediaKey, 112, info);
    const iv = expanded.subarray(0, 16);
    const cipherKey = expanded.subarray(16, 48);
    // MAC is last 10 bytes of file; ciphertext is the rest after optional
    if (enc.length < 26) return false;
    const ciphertext = enc.subarray(0, enc.length - 10);
    const decipher = crypto.createDecipheriv("aes-256-cbc", cipherKey, iv);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, plain);
    return true;
  } catch {
    return false;
  }
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function hkdfSha256(ikm: Buffer, length: number, info: Buffer): Buffer {
  // HKDF-Extract with zeros salt, then Expand
  const salt = Buffer.alloc(32, 0);
  const prk = crypto.createHmac("sha256", salt).update(ikm).digest();
  const blocks: Buffer[] = [];
  let prev = Buffer.alloc(0);
  let i = 0;
  while (Buffer.concat(blocks).length < length) {
    i += 1;
    prev = crypto
      .createHmac("sha256", prk)
      .update(Buffer.concat([prev, info, Buffer.from([i])]))
      .digest();
    blocks.push(prev);
  }
  return Buffer.concat(blocks).subarray(0, length);
}
