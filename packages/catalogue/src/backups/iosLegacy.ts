import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { classifyIosMediaSource } from "./classify.js";
import type { IosMediaHit } from "./ios.js";

function readBytes(data: Buffer, offset: number): [Buffer, number] {
  if (offset + 2 > data.length) return [Buffer.alloc(0), data.length];
  const len = data.readUInt16BE(offset);
  offset += 2;
  if (len === 0xffff) return [Buffer.alloc(0), offset];
  if (offset + len > data.length) return [Buffer.alloc(0), data.length];
  return [data.subarray(offset, offset + len), offset + len];
}

function readString(data: Buffer, offset: number): [string, number] {
  const [bytes, next] = readBytes(data, offset);
  return [bytes.toString("utf8"), next];
}

function readInt(data: Buffer, offset: number, size: number): [number, number] {
  let value = 0;
  for (let i = 0; i < size; i++) value = (value << 8) + data[offset + i];
  return [value, offset + size];
}

function mbdbFileId(domain: string, relativePath: string): string {
  return crypto.createHash("sha1").update(`${domain}-${relativePath}`).digest("hex");
}

/** Flat (pre-iOS 10) or sharded `xx/hash` blob path under a legacy backup root. */
export function resolveLegacyBlobPath(backupRoot: string, fileId: string): string | null {
  const flat = path.join(backupRoot, fileId);
  if (fs.existsSync(flat)) return flat;
  const sharded = path.join(backupRoot, fileId.slice(0, 2), fileId);
  if (fs.existsSync(sharded)) return sharded;
  return null;
}

export function relativeLegacyBlobPath(backupRoot: string, fileId: string): string {
  const abs = resolveLegacyBlobPath(backupRoot, fileId);
  if (abs) return path.relative(backupRoot, abs).split(path.sep).join("/");
  // Prefer flat layout when neither exists yet (older iTunes backups).
  return fileId;
}

/**
 * Resolve a hashed blob via Manifest.mbdb by relativePath LIKE patterns
 * (e.g. "%sms.db", "%Library/SMS/sms.db").
 */
export function resolveLegacyMbdbFile(backupRoot: string, likePatterns: string[]): string | null {
  const mbdbPath = path.join(backupRoot, "Manifest.mbdb");
  if (!fs.existsSync(mbdbPath)) return null;
  let data: Buffer;
  try {
    data = fs.readFileSync(mbdbPath);
  } catch {
    return null;
  }
  if (data.subarray(0, 4).toString("ascii") !== "mbdb") return null;
  const patterns = likePatterns.map(likeToRegExp);
  let offset = 6;
  while (offset < data.length) {
    const rec = readMbdbRecord(data, offset);
    if (!rec) break;
    offset = rec.next;
    if (!patterns.some((re) => re.test(rec.relativePath))) continue;
    const fileId = mbdbFileId(rec.domain, rec.relativePath);
    const disk = resolveLegacyBlobPath(backupRoot, fileId);
    if (disk) return disk;
  }
  return null;
}

function likeToRegExp(like: string): RegExp {
  const escaped = like.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

/**
 * List library media from Manifest.mbdb / .mdinfo / .mdbackup (legacy iOS).
 */
export function listLegacyIosMedia(backupRoot: string): IosMediaHit[] {
  const mbdb = path.join(backupRoot, "Manifest.mbdb");
  if (fs.existsSync(mbdb)) return listFromMbdb(backupRoot, mbdb);

  const mdinfoHits = listFromMdSidecar(backupRoot, ".mdinfo");
  if (mdinfoHits.length) return mdinfoHits;

  return listFromMdSidecar(backupRoot, ".mdbackup");
}

/**
 * Parse one Manifest.mbdb record. Layout matches iTunes mbdb (7×uint32 after mode,
 * then flag + propertyCount). Older docs omit one uint32 and mis-size the trailer.
 */
function readMbdbRecord(
  data: Buffer,
  start: number,
): {
  domain: string;
  relativePath: string;
  mode: number;
  mtime: number;
  size: number;
  next: number;
} | null {
  try {
    let offset = start;
    const [domain, o1] = readString(data, offset);
    offset = o1;
    const [relativePath, o2] = readString(data, offset);
    offset = o2;
    const [, o3] = readBytes(data, offset); // link target
    offset = o3;
    const [, o4] = readBytes(data, offset); // data hash
    offset = o4;
    const [, o5] = readBytes(data, offset); // encryption key
    offset = o5;
    const [mode, o6] = readInt(data, offset, 2);
    offset = o6;
    // inode, unk, uid, gid, mtime, atime, ctime
    const [, o7] = readInt(data, offset, 4);
    offset = o7;
    const [, o8] = readInt(data, offset, 4);
    offset = o8;
    const [, o9] = readInt(data, offset, 4);
    offset = o9;
    const [, o10] = readInt(data, offset, 4);
    offset = o10;
    const [mtime, o11] = readInt(data, offset, 4);
    offset = o11;
    const [, o12] = readInt(data, offset, 4);
    offset = o12;
    const [, o13] = readInt(data, offset, 4);
    offset = o13;
    const [size, o14] = readInt(data, offset, 8);
    offset = o14;
    const [, o15] = readInt(data, offset, 1); // flag
    offset = o15;
    const [propCount, o16] = readInt(data, offset, 1);
    offset = o16;
    for (let i = 0; i < propCount; i++) {
      const [, a] = readBytes(data, offset);
      offset = a;
      const [, b] = readBytes(data, offset);
      offset = b;
    }
    return { domain, relativePath, mode, mtime, size, next: offset };
  } catch {
    return null;
  }
}

function listFromMbdb(backupRoot: string, mbdbPath: string): IosMediaHit[] {
  const data = fs.readFileSync(mbdbPath);
  if (data.subarray(0, 4).toString("ascii") !== "mbdb") return [];
  let offset = 6;
  const out: IosMediaHit[] = [];
  while (offset < data.length) {
    const rec = readMbdbRecord(data, offset);
    if (!rec) break;
    offset = rec.next;
    // Skip directories (S_IFDIR)
    if ((rec.mode & 0xf000) === 0x4000) continue;
    const source = classifyIosMediaSource(rec.domain, rec.relativePath);
    if (!source) continue;
    const fileId = mbdbFileId(rec.domain, rec.relativePath);
    const diskRelativePath = relativeLegacyBlobPath(backupRoot, fileId);
    const disk = path.join(backupRoot, diskRelativePath);
    let diskSize = rec.size;
    let diskMtime = rec.mtime * 1000;
    try {
      const st = fs.statSync(disk);
      diskSize = st.size;
      diskMtime = Math.trunc(st.mtimeMs);
    } catch {
      /* missing */
    }
    out.push({
      relativePath: rec.relativePath,
      domain: rec.domain,
      fileId,
      source,
      size: diskSize,
      mtime: diskMtime,
      diskRelativePath,
    });
  }
  return out;
}

/**
 * Legacy .mdinfo / .mdbackup: each sidecar names a sibling blob.
 * .mdbackup may embed plaintext in a plist Data field — we look for a sibling file
 * with the same basename first, then hash-named blobs.
 */
function listFromMdSidecar(backupRoot: string, ext: ".mdinfo" | ".mdbackup"): IosMediaHit[] {
  const out: IosMediaHit[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(backupRoot);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!name.toLowerCase().endsWith(ext)) continue;
    const sidecar = path.join(backupRoot, name);
    let text = "";
    try {
      text = fs.readFileSync(sidecar).toString("utf8");
    } catch {
      continue;
    }
    // Heuristic: Domain / Path keys appear as XML plist strings.
    const domain = /<key>Domain<\/key>\s*<string>([^<]+)<\/string>/i.exec(text)?.[1] ?? "";
    const relativePath =
      /<key>Path<\/key>\s*<string>([^<]+)<\/string>/i.exec(text)?.[1] ??
      /<key>RelativePath<\/key>\s*<string>([^<]+)<\/string>/i.exec(text)?.[1] ??
      "";
    if (!domain && !relativePath) continue;
    const source = classifyIosMediaSource(domain || "MediaDomain", relativePath);
    if (!source) continue;
    const base = name.slice(0, -ext.length);
    const candidates = [
      path.join(backupRoot, base),
      path.join(backupRoot, base.slice(0, 2), base),
    ];
    let diskRelativePath = base;
    let size = 0;
    let mtime = Date.now();
    for (const c of candidates) {
      try {
        const st = fs.statSync(c);
        if (st.isFile()) {
          size = st.size;
          mtime = Math.trunc(st.mtimeMs);
          diskRelativePath = path.relative(backupRoot, c).split(path.sep).join("/");
          break;
        }
      } catch {
        /* try next */
      }
    }
    out.push({
      relativePath: relativePath || base,
      domain: domain || "MediaDomain",
      fileId: base,
      source,
      size,
      mtime,
      diskRelativePath,
    });
  }
  return out;
}
