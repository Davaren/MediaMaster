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

function listFromMbdb(backupRoot: string, mbdbPath: string): IosMediaHit[] {
  const data = fs.readFileSync(mbdbPath);
  if (data.subarray(0, 4).toString("ascii") !== "mbdb") return [];
  let offset = 6;
  const out: IosMediaHit[] = [];
  while (offset < data.length) {
    try {
      const [domain, o1] = readString(data, offset);
      offset = o1;
      const [relativePath, o2] = readString(data, offset);
      offset = o2;
      const [, o3] = readString(data, offset);
      offset = o3;
      const [, o4] = readString(data, offset);
      offset = o4;
      const [, o5] = readBytes(data, offset);
      offset = o5;
      const [, o6] = readInt(data, offset, 2);
      offset = o6;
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
      const [mode, o15] = readInt(data, offset, 2);
      offset = o15;
      // property count
      const [propCount, o16] = readInt(data, offset, 1);
      offset = o16;
      for (let i = 0; i < propCount; i++) {
        const [, a] = readString(data, offset);
        offset = a;
        const [, b] = readBytes(data, offset);
        offset = b;
      }
      void mode;
      const source = classifyIosMediaSource(domain, relativePath);
      if (!source) continue;
      const fileId = mbdbFileId(domain, relativePath);
      const diskRelativePath = path.join(fileId.slice(0, 2), fileId).split(path.sep).join("/");
      const disk = path.join(backupRoot, diskRelativePath);
      let diskSize = size;
      let diskMtime = mtime * 1000;
      try {
        const st = fs.statSync(disk);
        diskSize = st.size;
        diskMtime = Math.trunc(st.mtimeMs);
      } catch {
        /* missing */
      }
      out.push({
        relativePath,
        domain,
        fileId,
        source,
        size: diskSize,
        mtime: diskMtime,
        diskRelativePath,
      });
    } catch {
      break;
    }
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
