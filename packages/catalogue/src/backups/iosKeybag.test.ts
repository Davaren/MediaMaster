import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  aesUnwrap,
  aesWrap,
  decryptIosBlobToCache,
  parseEncryptionKeyBlob,
} from "./iosKeybag.js";

test("aesUnwrap reverses aesWrap for a 32-byte file key", () => {
  const kek = crypto.randomBytes(32);
  const fileKey = crypto.randomBytes(32);
  const wrapped = aesWrap(kek, fileKey);
  const unwrapped = aesUnwrap(kek, wrapped);
  assert.equal(unwrapped.toString("hex"), fileKey.toString("hex"));
});

test("parseEncryptionKeyBlob reads class id and wrapped key", () => {
  const wrapped = Buffer.alloc(40, 7);
  const blob = Buffer.alloc(44);
  blob.writeUInt32BE(3, 0);
  wrapped.copy(blob, 4);
  const parsed = parseEncryptionKeyBlob(blob);
  assert.ok(parsed);
  assert.equal(parsed!.classId, 3);
  assert.equal(parsed!.wrappedKey.length, 40);
});

test("decryptIosBlobToCache decrypts AES-CBC with unwrapped file key", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ios-dec-"));
  const classKey = crypto.randomBytes(32);
  const fileKey = crypto.randomBytes(32);
  const wrappedKey = aesWrap(classKey, fileKey);

  const plain = Buffer.from("SQLite format 3\0hello-phone-db-bytes!!");
  const iv = Buffer.alloc(16, 0);
  const cipher = crypto.createCipheriv("aes-256-cbc", fileKey, iv);
  cipher.setAutoPadding(true);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);

  const src = path.join(dir, "blob");
  const dest = path.join(dir, "out");
  fs.writeFileSync(src, encrypted);

  const ok = decryptIosBlobToCache({
    sourcePath: src,
    destPath: dest,
    classKey,
    wrappedKey,
  });
  assert.equal(ok, true);
  const out = fs.readFileSync(dest);
  assert.equal(out.subarray(0, 15).toString("utf8"), "SQLite format 3");
  fs.rmSync(dir, { recursive: true, force: true });
});
