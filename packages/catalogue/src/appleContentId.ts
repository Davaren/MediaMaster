import exifr from "exifr";

const APPLE_CONTENT_ID_TAG = 0x0011;

/**
 * Read Apple Live Photo content identifier from a still image's MakerNote
 * (tag 0x0011 / key "17"). Returns "" when the file has no identifier so
 * callers can mark the row as already inspected.
 */
export async function readStillContentIdentifier(filePath: string): Promise<string> {
  try {
    const ex = await exifr.parse(filePath, {
      makerNote: true,
      pick: [],
      translateKeys: false,
      reviveValues: false,
    });
    const note = ex?.makerNote;
    if (!note) return "";
    const buf = Buffer.isBuffer(note)
      ? note
      : note instanceof ArrayBuffer
        ? Buffer.from(note)
        : note instanceof Uint8Array
          ? Buffer.from(note.buffer, note.byteOffset, note.byteLength)
          : null;
    if (!buf || buf.length < 14) return "";
    return parseAppleMakerNoteContentId(buf) ?? "";
  } catch {
    return "";
  }
}

/**
 * Apple MakerNote is a TIFF IFD. Tag 0x0011 holds the Live Photo UUID string.
 */
export function parseAppleMakerNoteContentId(buf: Buffer): string | null {
  // Some Apple notes start with "Apple iOS" ASCII; skip a short prefix if present.
  let base = 0;
  const ascii = buf.toString("ascii", 0, Math.min(16, buf.length));
  if (ascii.startsWith("Apple iOS")) {
    // Prefer locating a TIFF header (II / MM) after the banner.
    const ii = buf.indexOf("II");
    const mm = buf.indexOf("MM");
    const candidates = [ii, mm].filter((i) => i >= 0);
    if (candidates.length) base = Math.min(...candidates);
  }

  if (base + 8 > buf.length) return null;
  const order = buf.toString("ascii", base, base + 2);
  let little: boolean;
  if (order === "II") little = true;
  else if (order === "MM") little = false;
  else {
    // Many iPhone MakerNotes omit the TIFF header and start at the IFD.
    return readIfdContentId(buf, 0, true) ?? readIfdContentId(buf, 0, false);
  }

  const magic = readU16(buf, base + 2, little);
  if (magic !== 42) {
    return readIfdContentId(buf, base, little);
  }
  const ifdOffset = readU32(buf, base + 4, little);
  return readIfdContentId(buf, base + ifdOffset, little, base);
}

function readIfdContentId(
  buf: Buffer,
  ifdPos: number,
  little: boolean,
  offsetBase = 0,
): string | null {
  if (ifdPos < 0 || ifdPos + 2 > buf.length) return null;
  const count = readU16(buf, ifdPos, little);
  if (count <= 0 || count > 512) return null;
  let pos = ifdPos + 2;
  for (let i = 0; i < count; i++) {
    if (pos + 12 > buf.length) break;
    const tag = readU16(buf, pos, little);
    const type = readU16(buf, pos + 2, little);
    const num = readU32(buf, pos + 4, little);
    const valueOrOffset = readU32(buf, pos + 8, little);
    if (tag === APPLE_CONTENT_ID_TAG) {
      const unit = type === 1 || type === 2 || type === 7 ? 1 : type === 3 ? 2 : 4;
      const byteLen = num * unit;
      let data: Buffer;
      if (byteLen <= 4) {
        data = buf.subarray(pos + 8, pos + 8 + byteLen);
      } else {
        const abs = offsetBase + valueOrOffset;
        if (abs < 0 || abs + byteLen > buf.length) return null;
        data = buf.subarray(abs, abs + byteLen);
      }
      const text = data.toString("utf8").replace(/\0/g, "").trim();
      return text || null;
    }
    pos += 12;
  }
  return null;
}

function readU16(buf: Buffer, offset: number, little: boolean): number {
  return little ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset);
}

function readU32(buf: Buffer, offset: number, little: boolean): number {
  return little ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
}
