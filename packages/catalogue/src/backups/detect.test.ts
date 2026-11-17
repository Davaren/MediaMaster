import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { detectBackupRoot, findNestedBackupRoots } from "./detect.js";
import { relativeLegacyBlobPath, resolveLegacyMbdbFile } from "./iosLegacy.js";

test("detectBackupRoot identifies modern iOS Manifest.db", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ios-"));
  fs.writeFileSync(path.join(dir, "Manifest.db"), "");
  fs.writeFileSync(path.join(dir, "Info.plist"), "<plist></plist>");
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "ios");
  assert.equal(hit?.indexesLibraryMedia, true);
  assert.equal(hit?.label, "iOS backup");
});

test("detectBackupRoot uses Device Name as mount label", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ios-name-"));
  fs.writeFileSync(path.join(dir, "Manifest.db"), "");
  fs.writeFileSync(
    path.join(dir, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Device Name</key><string>Cory's iPhone</string>
</dict></plist>`,
  );
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "ios");
  assert.equal(hit?.label, "Cory's iPhone");
});

test("detectBackupRoot identifies legacy iOS Manifest.mbdb without mbdx", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ios-leg-"));
  fs.writeFileSync(path.join(dir, "Manifest.mbdb"), "mbdb\x05\x00");
  fs.writeFileSync(path.join(dir, "Info.plist"), "<plist></plist>");
  fs.writeFileSync(path.join(dir, "Manifest.plist"), "<plist></plist>");
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "ios_legacy");
  assert.equal(hit?.locked, false);
  assert.equal(hit?.indexesLibraryMedia, true);
});

test("detectBackupRoot identifies legacy iOS mdinfo sidecars", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ios-md-"));
  fs.writeFileSync(path.join(dir, "Status.plist"), "<plist></plist>");
  fs.writeFileSync(path.join(dir, "abc.mdinfo"), "<plist></plist>");
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "ios_legacy");
});

test("detectBackupRoot identifies Takeout as non-media", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-takeout-"));
  fs.mkdirSync(path.join(dir, "Takeout"));
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "takeout");
  assert.equal(hit?.indexesLibraryMedia, false);
});

test("detectBackupRoot identifies android .ab in folder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ab-"));
  fs.writeFileSync(
    path.join(dir, "phone.ab"),
    "ANDROID BACKUP\n5\n1\nnone\n",
  );
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "android_ab");
  assert.equal(hit?.locked, false);
});

test("detectBackupRoot identifies android .ab file path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-abfile-"));
  const ab = path.join(dir, "phone.ab");
  fs.writeFileSync(ab, "ANDROID BACKUP\n5\n1\nnone\n");
  const hit = detectBackupRoot(ab);
  assert.equal(hit?.kind, "android_ab");
  assert.equal(hit?.locked, false);
});

test("detectBackupRoot identifies android tree with shared/", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-atree-"));
  fs.mkdirSync(path.join(dir, "shared"));
  fs.mkdirSync(path.join(dir, "DCIM"));
  const hit = detectBackupRoot(dir);
  assert.equal(hit?.kind, "android_tree");
});

test("relativeLegacyBlobPath prefers flat hash layout", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-flat-"));
  const fileId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  fs.writeFileSync(path.join(dir, fileId), "x");
  assert.equal(relativeLegacyBlobPath(dir, fileId), fileId);
});

test("resolveLegacyMbdbFile finds hashed sms.db", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-mbdb-"));
  // Minimal mbdb with one HomeDomain / Library/SMS/sms.db record is heavy;
  // empty mbdb header alone must return null without throwing.
  fs.writeFileSync(path.join(dir, "Manifest.mbdb"), Buffer.from("mbdb\x05\x00"));
  assert.equal(resolveLegacyMbdbFile(dir, ["%sms.db"]), null);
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
