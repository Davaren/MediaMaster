import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import {
  appleNoteToHtml,
  decodeAppleNoteData,
  plainOrMarkdownToHtml,
} from "./appleNotes.js";

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function fieldVarint(field: number, value: number): Buffer {
  return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(value)]);
}

function fieldBytes(field: number, data: Buffer): Buffer {
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(data.length), data]);
}

function fieldString(field: number, text: string): Buffer {
  return fieldBytes(field, Buffer.from(text, "utf8"));
}

test("decodeAppleNoteData extracts text and attribute runs from gzip protobuf", () => {
  // AttributeRun: length=5, fontWeight=1 (bold)
  const boldRun = Buffer.concat([fieldVarint(1, 5), fieldVarint(5, 1)]);
  // AttributeRun: length=6, paragraph style title
  const titlePara = fieldBytes(2, fieldVarint(1, 0));
  const titleRun = Buffer.concat([fieldVarint(1, 11), titlePara]);
  // Note: text + runs  (title "Hello\nWorld" — first run covers whole for simplicity)
  const noteText = "Hello world";
  const note = Buffer.concat([
    fieldString(2, noteText),
    fieldBytes(5, Buffer.concat([fieldVarint(1, noteText.length), fieldVarint(5, 1)])),
  ]);
  // Document { note = 3 }
  const document = Buffer.concat([fieldVarint(2, 0), fieldBytes(3, note)]);
  // Root { document = 2 }
  const root = Buffer.concat([fieldVarint(1, 0), fieldBytes(2, document)]);
  const blob = zlib.gzipSync(root);

  const decoded = decodeAppleNoteData(blob);
  assert.ok(decoded);
  assert.equal(decoded!.text, noteText);
  assert.equal(decoded!.runs.length, 1);
  assert.equal(decoded!.runs[0]!.fontWeight, 1);

  const html = appleNoteToHtml(decoded!);
  assert.match(html, /<strong>Hello world<\/strong>/);
  assert.ok(boldRun && titleRun); // keep helpers used for construction clarity
});

test("decodeAppleNoteData supports Version.data wrapper", () => {
  const note = fieldString(2, "Wrapped note");
  const version = fieldBytes(3, note);
  const document = fieldBytes(2, version);
  const blob = zlib.gzipSync(document);
  const decoded = decodeAppleNoteData(blob);
  assert.ok(decoded);
  assert.equal(decoded!.text, "Wrapped note");
});

test("appleNoteToHtml renders headings lists and checklists", () => {
  const text = "Title\nBullet\nTodo\n";
  // UTF-16 code unit lengths match ASCII here
  const runs = [
    { length: 6, styleType: 0 }, // Title\n
    { length: 7, styleType: 100 }, // Bullet\n
    { length: 5, styleType: 103, checklistDone: true }, // Todo\n
  ];
  const html = appleNoteToHtml({ text, runs });
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<ul>/);
  assert.match(html, /<li>Bullet<\/li>/);
  assert.match(html, /checkbox[^>]*checked/);
});

test("plainOrMarkdownToHtml renders markdown and sanitizes html", () => {
  const md = plainOrMarkdownToHtml("# Hello\n- item\n**bold**");
  assert.match(md, /<h1>Hello<\/h1>/);
  assert.match(md, /<li>item<\/li>/);
  assert.match(md, /<strong>bold<\/strong>/);

  const dirty = plainOrMarkdownToHtml(`<p onclick="alert(1)">Hi</p><script>x()</script>`);
  assert.match(dirty, /<p\s*>Hi<\/p>/);
  assert.doesNotMatch(dirty, /script/i);
  assert.doesNotMatch(dirty, /onclick/i);
});
