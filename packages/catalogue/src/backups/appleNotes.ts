/**
 * Decode Apple Notes ZICNOTEDATA.ZDATA (gzip/zlib protobuf) into plain text + HTML.
 * Supports the common Document→Note and Document→Version→Note wrappers.
 */
import zlib from "node:zlib";

export type AppleNoteAttributeRun = {
  length: number;
  styleType?: number;
  indent?: number;
  checklistDone?: boolean;
  fontWeight?: number;
  underlined?: boolean;
  strikethrough?: boolean;
  link?: string;
  attachmentId?: string;
  attachmentUti?: string;
};

export type DecodedAppleNote = {
  text: string;
  runs: AppleNoteAttributeRun[];
};

const STYLE_TITLE = 0;
const STYLE_HEADING = 1;
const STYLE_SUBHEADING = 2;
const STYLE_MONOSPACED = 4;
const STYLE_DOTTED = 100;
const STYLE_DASHED = 101;
const STYLE_NUMBERED = 102;
const STYLE_CHECKLIST = 103;

/** Decompress and parse an Apple Notes body blob into text + formatting runs. */
export function decodeAppleNoteData(
  blob: Buffer | Uint8Array | null | undefined,
): DecodedAppleNote | null {
  if (!blob) return null;
  const raw = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (!raw.length) return null;

  const inflated = inflateNoteBlob(raw);
  if (!inflated) return null;

  const note = findNoteInProtobuf(inflated);
  if (!note?.text) return null;
  return note;
}

/** Render decoded Apple Notes markup to safe HTML (all text escaped). */
export function appleNoteToHtml(note: DecodedAppleNote): string {
  const text = note.text.replace(/\uFFFC/g, "");
  const runs = note.runs.length ? note.runs : [{ length: [...text].length }];
  const lines = splitNoteLines(text, runs);
  const parts: string[] = [];
  let inCode = false;
  let listOpen: "ul" | "ol" | null = null;

  const closeList = () => {
    if (listOpen) {
      parts.push(`</${listOpen}>`);
      listOpen = null;
    }
  };

  for (const line of lines) {
    const style = line.styleType;
    const isCode = style === STYLE_MONOSPACED;
    const isBullet = style === STYLE_DOTTED || style === STYLE_DASHED || style === STYLE_CHECKLIST;
    const isNumbered = style === STYLE_NUMBERED;

    if (isCode && !inCode) {
      closeList();
      parts.push("<pre><code>");
      inCode = true;
    } else if (!isCode && inCode) {
      parts.push("</code></pre>");
      inCode = false;
    }

    if (isCode) {
      parts.push(`${escapeHtml(line.text)}\n`);
      continue;
    }

    if (isBullet) {
      if (listOpen !== "ul") {
        closeList();
        parts.push("<ul>");
        listOpen = "ul";
      }
      const indent = line.indent ? ` style="margin-left:${Math.min(line.indent, 8)}em"` : "";
      const check =
        style === STYLE_CHECKLIST
          ? `<input type="checkbox" disabled${line.checklistDone ? " checked" : ""} /> `
          : "";
      parts.push(`<li${indent}>${check}${renderInlineHtml(line.text, line.runs)}</li>`);
      continue;
    }

    if (isNumbered) {
      if (listOpen !== "ol") {
        closeList();
        parts.push("<ol>");
        listOpen = "ol";
      }
      const indent = line.indent ? ` style="margin-left:${Math.min(line.indent, 8)}em"` : "";
      parts.push(`<li${indent}>${renderInlineHtml(line.text, line.runs)}</li>`);
      continue;
    }

    closeList();
    const inner = renderInlineHtml(line.text, line.runs);
    if (style === STYLE_TITLE) parts.push(`<h1>${inner}</h1>`);
    else if (style === STYLE_HEADING) parts.push(`<h2>${inner}</h2>`);
    else if (style === STYLE_SUBHEADING) parts.push(`<h3>${inner}</h3>`);
    else if (!line.text.trim()) parts.push("<p><br /></p>");
    else parts.push(`<p>${inner}</p>`);
  }

  if (inCode) parts.push("</code></pre>");
  closeList();
  return parts.join("");
}

/** Escape HTML, then light-touch convert common Markdown/Keep markup to HTML. */
export function plainOrMarkdownToHtml(source: string): string {
  const trimmed = source.replace(/\r\n/g, "\n").trim();
  if (!trimmed) return "";
  // Already HTML (legacy Notes / Keep export)
  if (/<\s*(p|div|br|h[1-6]|ul|ol|li|b|i|strong|em|a)\b/i.test(trimmed)) {
    return sanitizeLooseHtml(trimmed);
  }
  const lines = trimmed.split("\n");
  const parts: string[] = [];
  let inCode = false;
  let listOpen: "ul" | "ol" | null = null;
  const closeList = () => {
    if (listOpen) {
      parts.push(`</${listOpen}>`);
      listOpen = null;
    }
  };

  for (const raw of lines) {
    const fence = /^```/.test(raw);
    if (fence) {
      if (!inCode) {
        closeList();
        parts.push("<pre><code>");
        inCode = true;
      } else {
        parts.push("</code></pre>");
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      parts.push(`${escapeHtml(raw)}\n`);
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(raw);
    if (heading) {
      closeList();
      const level = heading[1]!.length;
      parts.push(`<h${level}>${inlineMarkdown(heading[2]!)}</h${level}>`);
      continue;
    }
    const checklist = /^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/.exec(raw);
    if (checklist) {
      if (listOpen !== "ul") {
        closeList();
        parts.push("<ul>");
        listOpen = "ul";
      }
      const done = checklist[2]!.toLowerCase() === "x";
      parts.push(
        `<li><input type="checkbox" disabled${done ? " checked" : ""} /> ${inlineMarkdown(checklist[3]!)}</li>`,
      );
      continue;
    }
    const bullet = /^(\s*)[-*]\s+(.*)$/.exec(raw);
    if (bullet) {
      if (listOpen !== "ul") {
        closeList();
        parts.push("<ul>");
        listOpen = "ul";
      }
      parts.push(`<li>${inlineMarkdown(bullet[2]!)}</li>`);
      continue;
    }
    const numbered = /^(\s*)\d+\.\s+(.*)$/.exec(raw);
    if (numbered) {
      if (listOpen !== "ol") {
        closeList();
        parts.push("<ol>");
        listOpen = "ol";
      }
      parts.push(`<li>${inlineMarkdown(numbered[2]!)}</li>`);
      continue;
    }
    closeList();
    if (!raw.trim()) parts.push("<p><br /></p>");
    else parts.push(`<p>${inlineMarkdown(raw)}</p>`);
  }
  if (inCode) parts.push("</code></pre>");
  closeList();
  return parts.join("");
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function inflateNoteBlob(raw: Buffer): Buffer | null {
  try {
    return zlib.gunzipSync(raw);
  } catch {
    /* try zlib/raw */
  }
  try {
    return zlib.inflateSync(raw);
  } catch {
    /* try auto window */
  }
  try {
    return zlib.inflateSync(raw, { windowBits: 47 });
  } catch {
    // Uncompressed protobuf (rare / already inflated in tests)
    if (raw[0] === 0x08 || raw[0] === 0x12 || raw[0] === 0x0a) return raw;
    return null;
  }
}

function findNoteInProtobuf(buf: Buffer): DecodedAppleNote | null {
  const root = parseProtobuf(buf);
  const direct = noteFromFields(root);
  if (direct) return direct;

  // Document { note = 3 } (Ciofeca-style)
  for (const doc of messagesAt(root, 2)) {
    const nested = noteFromFields(doc);
    if (nested) return nested;
    for (const note of messagesAt(doc, 3)) {
      const n = noteFromFields(note);
      if (n) return n;
    }
    // Document { version = 2 { data = 3 } }
    for (const version of messagesAt(doc, 2)) {
      for (const data of bytesAt(version, 3)) {
        const inner = findNoteInProtobuf(data);
        if (inner) return inner;
      }
    }
  }

  // Walk one more level for unusual wrappers
  for (const msg of collectMessages(root, 0, 3)) {
    const n = noteFromFields(msg);
    if (n?.text) return n;
  }
  return null;
}

function noteFromFields(fields: ProtoFields): DecodedAppleNote | null {
  const text = noteTextAt(fields, 2);
  if (!text) return null;
  const runs: AppleNoteAttributeRun[] = [];
  for (const runMsg of messagesAt(fields, 5)) {
    const length = numberAt(runMsg, 1) ?? 0;
    if (length <= 0) continue;
    const para = messagesAt(runMsg, 2)[0];
    const run: AppleNoteAttributeRun = { length };
    if (para) {
      run.styleType = numberAt(para, 1);
      run.indent = numberAt(para, 4);
      const todo = messagesAt(para, 5)[0];
      if (todo) run.checklistDone = (numberAt(todo, 2) ?? 0) !== 0;
    }
    run.fontWeight = numberAt(runMsg, 5);
    run.underlined = (numberAt(runMsg, 6) ?? 0) > 0;
    run.strikethrough = (numberAt(runMsg, 7) ?? 0) > 0;
    run.link = stringAt(runMsg, 9) || undefined;
    const att = messagesAt(runMsg, 12)[0];
    if (att) {
      run.attachmentId = stringAt(att, 1) || undefined;
      run.attachmentUti = stringAt(att, 2) || undefined;
    }
    runs.push(run);
  }
  // Nested Document/Version wrappers often expose field 2 as nested protobuf bytes that
  // happen to decode as UTF-8 — require either attribute runs or clean printable text.
  if (!runs.length && !isPlausibleNoteText(text)) return null;
  return { text, runs };
}

/** Note body text only — rejects nested protobuf payloads mistaken for strings. */
function noteTextAt(fields: ProtoFields, field: number): string | null {
  for (const v of fields.get(field) || []) {
    if (v.kind !== "bytes") continue;
    // Nested messages usually start with a valid protobuf tag; note text rarely does.
    if (looksLikeProtobufMessage(v.value) && !isPlausibleNoteText(v.value.toString("utf8"))) {
      continue;
    }
    try {
      const s = v.value.toString("utf8");
      if (Buffer.byteLength(s, "utf8") !== v.value.length) continue;
      if (!isPlausibleNoteText(s)) continue;
      return s;
    } catch {
      /* continue */
    }
  }
  return null;
}

function looksLikeProtobufMessage(buf: Buffer): boolean {
  if (buf.length < 2) return false;
  const tag = buf[0]!;
  const field = tag >>> 3;
  const wire = tag & 7;
  return field >= 1 && field <= 15 && (wire === 0 || wire === 2);
}

function isPlausibleNoteText(text: string): boolean {
  if (!text.length) return false;
  let printable = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 0x7f)) printable += 1;
  }
  if (printable / text.length < 0.9) return false;
  // Reject blobs that still look like wire-format leftovers.
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return false;
  return true;
}

type ProtoValue =
  | { kind: "varint"; value: number }
  | { kind: "bytes"; value: Buffer }
  | { kind: "fixed64"; value: Buffer }
  | { kind: "fixed32"; value: Buffer };
type ProtoFields = Map<number, ProtoValue[]>;

function parseProtobuf(buf: Buffer): ProtoFields {
  const fields: ProtoFields = new Map();
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    if (!tag) break;
    pos = tag.next;
    const field = tag.value >>> 3;
    const wire = tag.value & 7;
    if (!field) break;
    if (wire === 0) {
      const v = readVarint(buf, pos);
      if (!v) break;
      pos = v.next;
      pushField(fields, field, { kind: "varint", value: v.value });
    } else if (wire === 2) {
      const len = readVarint(buf, pos);
      if (!len || pos + len.value > buf.length + (len.next - pos)) break;
      pos = len.next;
      if (pos + len.value > buf.length) break;
      const slice = buf.subarray(pos, pos + len.value);
      pos += len.value;
      pushField(fields, field, { kind: "bytes", value: Buffer.from(slice) });
    } else if (wire === 1) {
      if (pos + 8 > buf.length) break;
      pushField(fields, field, { kind: "fixed64", value: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wire === 5) {
      if (pos + 4 > buf.length) break;
      pushField(fields, field, { kind: "fixed32", value: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      break;
    }
  }
  return fields;
}

function pushField(fields: ProtoFields, field: number, value: ProtoValue): void {
  const arr = fields.get(field);
  if (arr) arr.push(value);
  else fields.set(field, [value]);
}

function readVarint(buf: Buffer, pos: number): { value: number; next: number } | null {
  let value = 0;
  let shift = 0;
  let i = pos;
  while (i < buf.length && shift < 53) {
    const b = buf[i++]!;
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return { value, next: i };
    shift += 7;
  }
  return null;
}

function messagesAt(fields: ProtoFields, field: number): ProtoFields[] {
  const out: ProtoFields[] = [];
  for (const v of fields.get(field) || []) {
    if (v.kind !== "bytes") continue;
    out.push(parseProtobuf(v.value));
  }
  return out;
}

function bytesAt(fields: ProtoFields, field: number): Buffer[] {
  return (fields.get(field) || [])
    .filter((v): v is { kind: "bytes"; value: Buffer } => v.kind === "bytes")
    .map((v) => v.value);
}

function stringAt(fields: ProtoFields, field: number): string | null {
  for (const v of fields.get(field) || []) {
    if (v.kind !== "bytes") continue;
    try {
      const s = v.value.toString("utf8");
      if (Buffer.byteLength(s, "utf8") === v.value.length) return s;
    } catch {
      /* continue */
    }
  }
  return null;
}

function numberAt(fields: ProtoFields, field: number): number | undefined {
  for (const v of fields.get(field) || []) {
    if (v.kind === "varint") return v.value;
  }
  return undefined;
}

function collectMessages(fields: ProtoFields, depth: number, maxDepth: number): ProtoFields[] {
  if (depth >= maxDepth) return [];
  const out: ProtoFields[] = [];
  for (const values of fields.values()) {
    for (const v of values) {
      if (v.kind !== "bytes") continue;
      const nested = parseProtobuf(v.value);
      out.push(nested);
      out.push(...collectMessages(nested, depth + 1, maxDepth));
    }
  }
  return out;
}

type NoteLine = {
  text: string;
  runs: AppleNoteAttributeRun[];
  styleType?: number;
  indent?: number;
  checklistDone?: boolean;
};

function splitNoteLines(text: string, runs: AppleNoteAttributeRun[]): NoteLine[] {
  const lines: NoteLine[] = [];
  let pos = 0;
  let lineStart = 0;
  let lineRuns: AppleNoteAttributeRun[] = [];
  let styleType: number | undefined;
  let indent: number | undefined;
  let checklistDone: boolean | undefined;

  for (const run of runs) {
    if (run.styleType != null) styleType = run.styleType;
    if (run.indent != null) indent = run.indent;
    if (run.checklistDone != null) checklistDone = run.checklistDone;

    const runEnd = pos + run.length;
    // Convert UTF-16-ish length (Apple uses UTF-16 code units) approximately via [...text]
    // We operate on JS string indices by walking code units.
    let scan = pos;
    while (scan < runEnd && scan < text.length) {
      const nl = text.indexOf("\n", scan);
      if (nl >= 0 && nl < runEnd) {
        const before = nl - pos;
        if (before > 0) lineRuns.push({ ...run, length: before });
        lines.push({
          text: text.slice(lineStart, nl),
          runs: lineRuns,
          styleType,
          indent,
          checklistDone,
        });
        lineStart = nl + 1;
        scan = nl + 1;
        pos = scan;
        lineRuns = [];
        styleType = undefined;
        indent = undefined;
        checklistDone = undefined;
      } else {
        const remain = runEnd - pos;
        if (remain > 0) lineRuns.push({ ...run, length: remain });
        scan = runEnd;
      }
    }
    pos = runEnd;
  }

  if (lineStart < text.length || lineRuns.length) {
    lines.push({
      text: text.slice(lineStart),
      runs: lineRuns,
      styleType,
      indent,
      checklistDone,
    });
  }
  return lines;
}

function renderInlineHtml(text: string, runs: AppleNoteAttributeRun[]): string {
  if (!runs.length) return escapeHtml(text);
  let out = "";
  let pos = 0;
  for (const run of runs) {
    const segment = text.slice(pos, pos + run.length);
    pos += run.length;
    if (!segment) continue;
    if (run.attachmentId) {
      const label = run.attachmentUti?.includes("table")
        ? "[table]"
        : run.attachmentUti?.includes("drawing")
          ? "[drawing]"
          : "[attachment]";
      out += `<span class="phone-note-attachment">${escapeHtml(label)}</span>`;
      continue;
    }
    let html = escapeHtml(segment);
    const fw = run.fontWeight ?? 0;
    const bold = fw === 1 || fw === 3;
    const italic = fw === 2 || fw === 3;
    if (bold) html = `<strong>${html}</strong>`;
    if (italic) html = `<em>${html}</em>`;
    if (run.strikethrough) html = `<s>${html}</s>`;
    if (run.underlined) html = `<u>${html}</u>`;
    if (run.link) html = `<a href="${escapeHtml(run.link)}" rel="noreferrer" target="_blank">${html}</a>`;
    out += html;
  }
  if (pos < text.length) out += escapeHtml(text.slice(pos));
  return out;
}

function inlineMarkdown(source: string): string {
  let s = escapeHtml(source);
  s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" rel="noreferrer" target="_blank">$1</a>');
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  s = s.replace(/~~([^~]+)~~/g, "<s>$1</s>");
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  return s;
}

/** Allow a small set of tags from legacy HTML notes; strip scripts/events. */
function sanitizeLooseHtml(html: string): string {
  let out = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");
  // Drop unknown tags but keep content
  out = out.replace(
    /<\/?(?!\/?(?:p|div|br|h[1-6]|ul|ol|li|b|i|strong|em|a|span|u|s|pre|code|table|thead|tbody|tr|th|td)\b)[^>]*>/gi,
    "",
  );
  return out;
}
