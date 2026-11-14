import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { detectBackupRoot, findNestedBackupRoots } from "./detect.js";

test("detectBackupRoot identifies modern iOS Manifest.db", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ios-"));
  fs.writeFileSync(path.join(dir, "Manifest.db"), "");
  fs.writeFileSync(path.join(dir, "Info.plist"), "<plist></plist>");
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "ios");
  assert.equal(hit?.indexesLibraryMedia, true);
});

test("detectBackupRoot identifies Takeout as non-media", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-takeout-"));
  fs.mkdirSync(path.join(dir, "Takeout"));
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "takeout");
  assert.equal(hit?.indexesLibraryMedia, false);
});

test("detectBackupRoot identifies android .ab", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ab-"));
  fs.writeFileSync(
    path.join(dir, "phone.ab"),
    "ANDROID BACKUP\n5\n1\nnone\n",
  );
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "android_ab");
  assert.equal(hit?.locked, false);
});

test("findNestedBackupRoots discovers iOS backups under MobileSync/Backup", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-nest-"));
  const backup = path.join(root, "Apple", "MobileSync", "Backup", "udid-1");
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(path.join(backup, "Manifest.db"), "");
  fs.writeFileSync(path.join(backup, "Info.plist"), "<plist></plist>");
  const hits = await findNestedBackupRoots(root, { includeRoot: false });
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.detection.kind, "ios");
  assert.ok(hits[0]!.path.endsWith(path.join("Backup", "udid-1")));
});
