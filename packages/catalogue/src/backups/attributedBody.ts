/**
 * Extract plain text from an iMessage attributedBody typedstream blob.
 * Uses length-prefixed NSString scans — not a full typedstream parser.
 */
export function textFromAttributedBody(blob: Buffer | Uint8Array | null | undefined): string | null {
  if (!blob) return null;
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (!buf.length) return null;

  const fromTypedStream = textFromTypedStream(buf);
  if (fromTypedStream) return fromTypedStream;

  const fromNsString = extractAfterNsString(buf);
  if (fromNsString) return fromNsString;

  const fromLengthPrefix = scanLengthPrefixedUtf8(buf);
  if (fromLengthPrefix) return fromLengthPrefix;

  return longestPrintableRun(buf);
}

/** typedstream stores the message as `+` + length + UTF-8, between NSString and NSDictionary. */
function textFromTypedStream(buf: Buffer): string | null {
  const marker = Buffer.from("NSString");
  const markerAt = buf.indexOf(marker);
  const start = markerAt >= 0 ? markerAt + marker.length : 0;
  let end = buf.length;
  for (const stop of ["NSDictionary", "NSNumber", "NSMutableData", "NSValue"]) {
    const at = buf.indexOf(stop, start);
    if (at > start) end = Math.min(end, at);
  }
  const region = buf.subarray(start, end);
  const plusAt = region.indexOf(0x2b);
  if (plusAt < 0) return null;
  const parsed = readTypedLength(region, plusAt + 1);
  if (!parsed) return null;
  const slice = region.subarray(parsed.start, parsed.start + parsed.len);
  if (!isMostlyPrintableUtf8(slice)) return null;
  const text = cleanMessageText(slice.toString("utf8"));
  if (!text || looksLikeBinaryNoise(text)) return null;
  return text;
}

function readTypedLength(buf: Buffer, offset: number): { len: number; start: number } | null {
  const flag = buf[offset];
  if (flag == null) return null;
  if (flag < 0x80) {
    const start = offset + 1;
    if (flag < 1 || start + flag > buf.length) return null;
    return { len: flag, start };
  }
  if (flag === 0x81 && offset + 1 < buf.length) {
    const len = buf[offset + 1]!;
    const start = offset + 2;
    if (len < 1 || start + len > buf.length) return null;
    return { len, start };
  }
  if (flag === 0x82 && offset + 3 < buf.length) {
    const len = buf.readUInt16BE(offset + 1);
    const start = offset + 3;
    if (len < 1 || start + len > buf.length) return null;
    return { len, start };
  }
  return null;
}

function cleanMessageText(value: string): string {
  return value.replace(/\uFFFC/g, "").replace(/\u0000/g, "").trim();
}

function extractAfterNsString(buf: Buffer): string | null {
  const marker = Buffer.from("NSString");
  let idx = buf.indexOf(marker);
  if (idx < 0) return null;
  idx += marker.length;
  // Skip class / type tags until we hit a plausible length + UTF-8 payload.
  for (let i = idx; i < Math.min(idx + 64, buf.length - 2); i++) {
    const extracted = tryReadLengthPrefixedAt(buf, i);
    if (extracted && extracted.length >= 1) return extracted;
  }
  return null;
}

function scanLengthPrefixedUtf8(buf: Buffer): string | null {
  let best: string | null = null;
  for (let i = 0; i < buf.length - 2; i++) {
    const s = tryReadLengthPrefixedAt(buf, i);
    if (!s) continue;
    if (!best || s.length > best.length) best = s;
  }
  return best && best.length >= 2 ? best : null;
}

function tryReadLengthPrefixedAt(buf: Buffer, offset: number): string | null {
  // 1-byte length (typedstream often uses this for short strings)
  if (offset + 1 < buf.length) {
    const len1 = buf[offset]!;
    if (len1 >= 1 && len1 <= 200 && offset + 1 + len1 <= buf.length) {
      const slice = buf.subarray(offset + 1, offset + 1 + len1);
      if (isMostlyPrintableUtf8(slice)) {
        const s = slice.toString("utf8").trim();
        if (s.length >= 1 && !looksLikeBinaryNoise(s)) return s;
      }
    }
  }
  // 2-byte big-endian length
  if (offset + 2 < buf.length) {
    const len2 = buf.readUInt16BE(offset);
    if (len2 >= 1 && len2 <= 4000 && offset + 2 + len2 <= buf.length) {
      const slice = buf.subarray(offset + 2, offset + 2 + len2);
      if (isMostlyPrintableUtf8(slice)) {
        const s = slice.toString("utf8").trim();
        if (s.length >= 1 && !looksLikeBinaryNoise(s)) return s;
      }
    }
  }
  return null;
}

function isMostlyPrintableUtf8(slice: Buffer): boolean {
  try {
    const s = slice.toString("utf8");
    if (Buffer.byteLength(s, "utf8") !== slice.length) return false;
    let printable = 0;
    for (const ch of s) {
      const code = ch.codePointAt(0) ?? 0;
      if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 0x7f)) printable += 1;
    }
    return printable / Math.max(s.length, 1) >= 0.85;
  } catch {
    return false;
  }
}

function looksLikeBinaryNoise(s: string): boolean {
  if (/NSObject|NSDictionary|NSMutable|NSNumber|NSValue|streamtyped/i.test(s)) return true;
  if (s.length <= 2 && /^[\x00-\x1f]+$/.test(s)) return true;
  return false;
}

function longestPrintableRun(buf: Buffer): string | null {
  let best = "";
  let cur = "";
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]!;
    if (b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127)) {
      cur += String.fromCharCode(b);
    } else {
      if (cur.length > best.length) best = cur;
      cur = "";
    }
  }
  if (cur.length > best.length) best = cur;
  const trimmed = best.trim();
  if (trimmed.length < 2 || looksLikeBinaryNoise(trimmed)) return null;
  return trimmed;
}
