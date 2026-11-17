import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  detectWhatsAppCryptFiles,
  parseWhatsAppKeyInput,
} from "./whatsappCrypt.js";

test("parseWhatsAppKeyInput accepts 64-char hex", () => {
  const hex = "a".repeat(64);
  const key = parseWhatsAppKeyInput(hex);
  assert.ok(key);
  assert.equal(key!.length, 32);
});

test("detectWhatsAppCryptFiles finds crypt15 by name", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-crypt-"));
  try {
    const dir = path.join(root, "WhatsApp", "Databases");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "msgstore.db.crypt15"), Buffer.alloc(300));
    const hits = detectWhatsAppCryptFiles(root);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.version, 15);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
