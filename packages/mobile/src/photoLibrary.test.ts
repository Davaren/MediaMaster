import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FixturePhotoLibrary } from "./photoLibrary.js";
import {
  readMobileUploadFlags,
  STORAGE_AUTO_UPLOAD,
  writeMobileUploadFlags,
} from "./mobileSettings.js";

test("fixture adapter lists images from MEDIAMASTER_DEVICE_LIBRARY folder", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-mobile-lib-"));
  fs.writeFileSync(path.join(dir, "a.jpg"), "fake-jpeg");
  fs.writeFileSync(path.join(dir, "note.txt"), "skip");
  const lib = new FixturePhotoLibrary(dir);
  assert.equal(lib.permissionState(), "granted");
  const items = await lib.list();
  assert.equal(items.length, 1);
  assert.equal(items[0]?.name, "a.jpg");
  const thumb = await lib.getThumbnail("a.jpg");
  assert.match(thumb, /^data:image\/jpeg;base64,/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("mobile upload flags round-trip in storage", () => {
  const bag = new Map<string, string>();
  const storage = {
    getItem: (k: string) => bag.get(k) ?? null,
    setItem: (k: string, v: string) => {
      bag.set(k, v);
    },
  };
  writeMobileUploadFlags({ autoUpload: true, unmeteredOnly: false }, storage);
  assert.equal(bag.get(STORAGE_AUTO_UPLOAD), "1");
  const read = readMobileUploadFlags(storage);
  assert.equal(read.autoUpload, true);
  assert.equal(read.unmeteredOnly, false);
});