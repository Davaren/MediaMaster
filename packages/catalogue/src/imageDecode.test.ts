import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, cacheDir } from "./db/catalog.js";
import { enrichPending } from "./enrich.js";
import { ffmpegBinaryPath } from "./ffmpeg.js";
import { needsExternalImageDecode, writePhotoThumbnail } from "./imageDecode.js";
import { discoverFolder } from "./scan.js";

const hooks = {
  onProgress: () => undefined,
  shouldCancel: () => false,
  isPaused: () => false,
};

function writeTestBmp(dest: string, w = 32, h = 24): void {
  const rowSize = (w * 3 + 3) & ~3;
  const pixels = Buffer.alloc(rowSize * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * rowSize + x * 3;
      pixels[i] = x % 256;
      pixels[i + 1] = y % 256;
      pixels[i + 2] = 128;
    }
  }
  const header = Buffer.alloc(54);
  header.write("BM");
  header.writeUInt32LE(54 + pixels.length, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(w, 18);
  header.writeInt32LE(h, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(24, 28);
  header.writeUInt32LE(pixels.length, 34);
  fs.writeFileSync(dest, Buffer.concat([header, pixels]));
}

test("needsExternalImageDecode covers bmp and heic", () => {
  assert.equal(needsExternalImageDecode(".bmp"), true);
  assert.equal(needsExternalImageDecode(".HEIC"), true);
  assert.equal(needsExternalImageDecode(".jpg"), false);
});

test("writePhotoThumbnail decodes BMP via ffmpeg", async (t) => {
  if (!ffmpegBinaryPath()) {
    t.skip("ffmpeg binary missing");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-bmp-"));
  const bmp = path.join(dir, "sample.bmp");
  const thumb = path.join(dir, "thumb.jpg");
  writeTestBmp(bmp, 40, 30);
  const dims = await writePhotoThumbnail(bmp, ".bmp", thumb);
  assert.equal(dims.width, 40);
  assert.equal(dims.height, 30);
  const bytes = fs.readFileSync(thumb);
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
});

test("enrichPending stores a jpeg thumb for BMP", async (t) => {
  if (!ffmpegBinaryPath()) {
    t.skip("ffmpeg binary missing");
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-bmp-root-"));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-bmp-data-"));
  writeTestBmp(path.join(root, "photo.bmp"), 48, 36);
  const db = openCatalogDb(data, "catb");
  await discoverFolder(db, root, undefined, hooks);
  await enrichPending(db, data, "catb", root, hooks);
  const row = db
    .prepare(`SELECT id, has_thumb, thumb_failed, width, height FROM file WHERE extension = '.bmp'`)
    .get() as {
    id: string;
    has_thumb: number;
    thumb_failed: number;
    width: number | null;
    height: number | null;
  };
  assert.equal(row.has_thumb, 1);
  assert.equal(row.thumb_failed, 0);
  assert.equal(row.width, 48);
  assert.equal(row.height, 36);
  const thumb = path.join(cacheDir(data, "catb"), `${row.id}.jpg`);
  assert.ok(fs.existsSync(thumb));
  db.close();
});

test("writePhotoThumbnail decodes HEIC via heic-convert", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-heic-"));
  const heic = path.join(dir, "sample.heic");
  try {
    const res = await fetch("https://loremfile.dev/heic/sample.heic");
    if (!res.ok) {
      t.skip(`sample HEIC download failed: ${res.status}`);
      return;
    }
    fs.writeFileSync(heic, Buffer.from(await res.arrayBuffer()));
  } catch (e) {
    t.skip(`sample HEIC unavailable: ${e instanceof Error ? e.message : e}`);
    return;
  }
  const thumb = path.join(dir, "thumb.jpg");
  const dims = await writePhotoThumbnail(heic, ".heic", thumb);
  assert.equal(dims.width, 640);
  assert.equal(dims.height, 480);
  const bytes = fs.readFileSync(thumb);
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
});
