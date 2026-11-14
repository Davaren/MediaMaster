import fs from "node:fs";

export type QuickTimeLiveMeta = {
  contentIdentifier: string | null;
  videoCodec: "hevc" | "h264" | "other" | null;
};

const HEVC = new Set(["hvc1", "hev1", "dvh1", "dvhe"]);
const H264 = new Set(["avc1", "avc3"]);

/**
 * Read Apple Live Photo content identifier and primary video codec from a
 * QuickTime / MP4 file without spawning ffprobe.
 */
export function readQuickTimeLiveMeta(filePath: string): QuickTimeLiveMeta {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const size = fs.fstatSync(fd).size;
    const root = walkBoxes(fd, 0, size, 0);
    return {
      contentIdentifier: root.contentIdentifier,
      videoCodec: root.videoCodec,
    };
  } catch {
    return { contentIdentifier: null, videoCodec: null };
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

type WalkResult = {
  contentIdentifier: string | null;
  videoCodec: "hevc" | "h264" | "other" | null;
};

function walkBoxes(fd: number, start: number, end: number, depth: number): WalkResult {
  let offset = start;
  let contentIdentifier: string | null = null;
  let videoCodec: WalkResult["videoCodec"] = null;
  while (offset + 8 <= end) {
    const header = Buffer.alloc(8);
    fs.readSync(fd, header, 0, 8, offset);
    let size = header.readUInt32BE(0);
    const type = header.toString("ascii", 4, 8);
    let headerLen = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      const large = Buffer.alloc(8);
      fs.readSync(fd, large, 0, 8, offset + 8);
      size = Number(large.readBigUInt64BE(0));
      headerLen = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerLen || offset + size > end) break;
    const boxStart = offset + headerLen;
    const boxEnd = offset + size;

    if (type === "moov" || type === "trak" || type === "mdia" || type === "minf" || type === "stbl") {
      const nested = walkBoxes(fd, boxStart, boxEnd, depth + 1);
      contentIdentifier ??= nested.contentIdentifier;
      videoCodec ??= nested.videoCodec;
    } else if (type === "meta") {
      // meta may start with a 4-byte version/flags field
      const nested = walkBoxes(fd, boxStart + 4, boxEnd, depth + 1);
      contentIdentifier ??= nested.contentIdentifier;
    } else if (type === "keys" && !contentIdentifier) {
      contentIdentifier = readContentIdFromKeysIlst(fd, boxStart, boxEnd, end, offset);
    } else if (type === "stsd") {
      videoCodec ??= readVideoCodecFromStsd(fd, boxStart, boxEnd);
    }

    if (contentIdentifier && videoCodec) break;
    offset = boxEnd;
  }
  return { contentIdentifier, videoCodec };
}

function readContentIdFromKeysIlst(
  fd: number,
  keysStart: number,
  keysEnd: number,
  searchEnd: number,
  keysBoxOffset: number,
): string | null {
  // keys box: version(1)+flags(3)+entry_count(4)+entries
  if (keysEnd - keysStart < 8) return null;
  const head = Buffer.alloc(8);
  fs.readSync(fd, head, 0, 8, keysStart);
  const entryCount = head.readUInt32BE(4);
  const keyNames: string[] = [];
  let pos = keysStart + 8;
  for (let i = 0; i < entryCount && pos + 8 <= keysEnd; i++) {
    const sizeBuf = Buffer.alloc(4);
    fs.readSync(fd, sizeBuf, 0, 4, pos);
    const keySize = sizeBuf.readUInt32BE(0);
    if (keySize < 8 || pos + keySize > keysEnd) break;
    const nameLen = keySize - 8;
    const nameBuf = Buffer.alloc(nameLen);
    fs.readSync(fd, nameBuf, 0, nameLen, pos + 8);
    keyNames.push(nameBuf.toString("utf8"));
    pos += keySize;
  }
  const idIndex = keyNames.findIndex((k) => k === "com.apple.quicktime.content.identifier");
  if (idIndex < 0) return null;

  // Find sibling ilst after keys within the same meta container. Search forward
  // from the keys box within a reasonable window.
  const ilst = findSiblingIlst(fd, keysBoxOffset, searchEnd);
  if (!ilst) return null;
  return readIlstDataAtIndex(fd, ilst.start, ilst.end, idIndex + 1);
}

function findSiblingIlst(
  fd: number,
  from: number,
  end: number,
): { start: number; end: number } | null {
  let offset = from;
  while (offset + 8 <= end) {
    const header = Buffer.alloc(8);
    fs.readSync(fd, header, 0, 8, offset);
    let size = header.readUInt32BE(0);
    const type = header.toString("ascii", 4, 8);
    let headerLen = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      const large = Buffer.alloc(8);
      fs.readSync(fd, large, 0, 8, offset + 8);
      size = Number(large.readBigUInt64BE(0));
      headerLen = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerLen || offset + size > end) break;
    if (type === "ilst") {
      return { start: offset + headerLen, end: offset + size };
    }
    offset += size;
  }
  return null;
}

function readIlstDataAtIndex(
  fd: number,
  start: number,
  end: number,
  oneBasedIndex: number,
): string | null {
  // ilst children are named with 4-byte big-endian index (e.g. 0x00000001)
  let offset = start;
  while (offset + 8 <= end) {
    const header = Buffer.alloc(8);
    fs.readSync(fd, header, 0, 8, offset);
    let size = header.readUInt32BE(0);
    const index = header.readUInt32BE(4);
    let headerLen = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      const large = Buffer.alloc(8);
      fs.readSync(fd, large, 0, 8, offset + 8);
      size = Number(large.readBigUInt64BE(0));
      headerLen = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerLen || offset + size > end) break;
    if (index === oneBasedIndex) {
      return readDataBoxString(fd, offset + headerLen, offset + size);
    }
    offset += size;
  }
  return null;
}

function readDataBoxString(fd: number, start: number, end: number): string | null {
  let offset = start;
  while (offset + 8 <= end) {
    const header = Buffer.alloc(8);
    fs.readSync(fd, header, 0, 8, offset);
    let size = header.readUInt32BE(0);
    const type = header.toString("ascii", 4, 8);
    let headerLen = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      const large = Buffer.alloc(8);
      fs.readSync(fd, large, 0, 8, offset + 8);
      size = Number(large.readBigUInt64BE(0));
      headerLen = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerLen || offset + size > end) break;
    if (type === "data") {
      // data: version/type(4) + locale(4) + payload
      const payloadStart = offset + headerLen + 8;
      const payloadLen = offset + size - payloadStart;
      if (payloadLen <= 0) return null;
      const buf = Buffer.alloc(payloadLen);
      fs.readSync(fd, buf, 0, payloadLen, payloadStart);
      const text = buf.toString("utf8").replace(/\0/g, "").trim();
      return text || null;
    }
    offset += size;
  }
  return null;
}

function readVideoCodecFromStsd(fd: number, start: number, end: number): WalkResult["videoCodec"] {
  // stsd: version(1)+flags(3)+entry_count(4)+sample entries
  if (end - start < 16) return null;
  const head = Buffer.alloc(8);
  fs.readSync(fd, head, 0, 8, start);
  const entryCount = head.readUInt32BE(4);
  let pos = start + 8;
  for (let i = 0; i < entryCount && pos + 8 <= end; i++) {
    const sizeBuf = Buffer.alloc(8);
    fs.readSync(fd, sizeBuf, 0, 8, pos);
    const entrySize = sizeBuf.readUInt32BE(0);
    const codec = sizeBuf.toString("ascii", 4, 8);
    if (HEVC.has(codec)) return "hevc";
    if (H264.has(codec)) return "h264";
    if (entrySize < 8 || pos + entrySize > end) break;
    pos += entrySize;
  }
  return "other";
}
