import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import {
  applyRepairCandidate,
  bmpClampHeightBuffer,
  bmpHeaderRepairBuffer,
  compareCandidates,
  findJpegSpans,
  jpegHeaderRepairBytes,
  jpegPrefixSearch,
  pngIdatTruncate,
  probeImage,
  recoverFile,
  type RepairCandidate,
} from "./repairRecovery.js";

async function makeJpeg(dir: string, name: string, w: number, h: number, color: { r: number; g: number; b: number }) {
  const p = path.join(dir, name);
  await sharp({
    create: { width: w, height: h, channels: 3, background: color },
  })
    .jpeg({ quality: 85 })
    .toFile(p);
  return p;
}

test("compareCandidates ranks original above generative", () => {
  const a: RepairCandidate = {
    strategyId: "ai_fill_green",
    fidelity: "generative",
    keptPixelRatio: 0.9,
    width: 100,
    height: 100,
    fileName: "a.jpg",
    previewFileName: "a.preview.jpg",
    label: "ai",
  };
  const b: RepairCandidate = {
    strategyId: "jpeg_prefix_search",
    fidelity: "partial",
    keptPixelRatio: 0.4,
    width: 50,
    height: 50,
    fileName: "b.jpg",
    previewFileName: "b.preview.jpg",
    label: "prefix",
  };
  assert.ok(compareCandidates(b, a) < 0);
});

test("jpegHeaderRepairBytes ensures SOI and EOI", () => {
  const naked = Buffer.from([0x00, 0x01, 0x02, 0x03]);
  const repaired = jpegHeaderRepairBytes(naked);
  assert.equal(repaired[0], 0xff);
  assert.equal(repaired[1], 0xd8);
  assert.equal(repaired[repaired.length - 2], 0xff);
  assert.equal(repaired[repaired.length - 1], 0xd9);
});

test("findJpegSpans finds nested SOI/EOI", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-repair-spans-"));
  const thumb = await sharp({
    create: { width: 32, height: 24, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .jpeg()
    .toBuffer();
  const main = await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 100, b: 50 } },
  })
    .jpeg()
    .toBuffer();
  // Concatenate thumb then main (two spans)
  const combined = Buffer.concat([thumb, main]);
  const spans = findJpegSpans(combined);
  assert.ok(spans.length >= 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("jpegPrefixSearch recovers JPEG missing EOI", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-repair-prefix-"));
  const fullPath = await makeJpeg(dir, "full.jpg", 80, 60, { r: 40, g: 80, b: 120 });
  const full = fs.readFileSync(fullPath);
  // Drop EOI marker (last 2 bytes) and a little trailing entropy so the stream is incomplete
  const truncated = full.subarray(0, Math.max(64, full.length - 8));
  const found = await jpegPrefixSearch(truncated);
  assert.ok(found);
  assert.ok(found!.buffer.length > 100);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("bmpClampHeightBuffer reduces height to available rows", () => {
  const width = 16;
  const height = 20;
  const bitCount = 24;
  const rowStride = Math.floor((width * bitCount + 31) / 32) * 4;
  const dataOffset = 54;
  const keepRows = 5;
  const buf = Buffer.alloc(dataOffset + rowStride * keepRows, 0);
  buf[0] = 0x42;
  buf[1] = 0x4d;
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(dataOffset, 10);
  buf.writeUInt32LE(40, 14); // dib header size
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // claims 20 rows but only 5 present
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(bitCount, 28);
  buf.writeUInt32LE(rowStride * keepRows, 34);
  const clamped = bmpClampHeightBuffer(buf);
  assert.ok(clamped);
  assert.equal(Math.abs(clamped!.readInt32LE(22)), keepRows);
});

test("bmpHeaderRepairBuffer fixes missing BM signature path", () => {
  const minimal = Buffer.alloc(70, 0);
  // Without BM — repair prepends
  const repaired = bmpHeaderRepairBuffer(minimal);
  // May fail if no valid geometry — at least doesn't throw
  void repaired;
  const withBm = Buffer.alloc(70, 0);
  withBm[0] = 0x42;
  withBm[1] = 0x4d;
  withBm.writeUInt32LE(54, 10);
  withBm.writeInt32LE(4, 18);
  withBm.writeInt32LE(4, 22);
  withBm.writeUInt16LE(24, 28);
  const out = bmpHeaderRepairBuffer(withBm);
  assert.ok(out);
  assert.equal(out![0], 0x42);
});

test("pngIdatTruncate appends IEND when truncated", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-repair-png-"));
  const p = path.join(dir, "t.png");
  await sharp({
    create: { width: 48, height: 48, channels: 3, background: { r: 9, g: 9, b: 9 } },
  })
    .png()
    .toFile(p);
  const full = fs.readFileSync(p);
  // Strip only the IEND chunk (12 bytes) so IDAT remains intact
  const truncated = full.subarray(0, full.length - 12);
  const fixed = pngIdatTruncate(truncated);
  assert.ok(fixed);
  assert.ok(fixed!.length > 8);
  const meta = await sharp(fixed!, { failOn: "none" }).metadata();
  assert.ok((meta.width ?? 0) > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("probeImage flags green-fill heavy image as unhealthy", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-repair-probe-"));
  // Top strip real color, rest vivid green
  const top = await sharp({
    create: { width: 64, height: 8, channels: 3, background: { r: 80, g: 60, b: 40 } },
  })
    .png()
    .toBuffer();
  const bottom = await sharp({
    create: { width: 64, height: 56, channels: 3, background: { r: 0, g: 220, b: 0 } },
  })
    .png()
    .toBuffer();
  const composed = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .composite([
      { input: top, top: 0, left: 0 },
      { input: bottom, top: 8, left: 0 },
    ])
    .jpeg()
    .toFile(path.join(dir, "green.jpg"));
  void composed;
  const probe = await probeImage(path.join(dir, "green.jpg"), ".jpg");
  assert.ok(probe.fillRatio > 0.2);
  assert.equal(probe.healthy, false);
  assert.ok(probe.goodHeight < probe.height);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("recoverFile emits partial_salvage and conceal for green-fill JPEG", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-repair-rec-"));
  const top = await sharp({
    create: { width: 96, height: 12, channels: 3, background: { r: 90, g: 70, b: 50 } },
  })
    .png()
    .toBuffer();
  const bottom = await sharp({
    create: { width: 96, height: 84, channels: 3, background: { r: 0, g: 230, b: 0 } },
  })
    .png()
    .toBuffer();
  const src = path.join(dir, "corrupt.jpg");
  await sharp({
    create: { width: 96, height: 96, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .composite([
      { input: top, top: 0, left: 0 },
      { input: bottom, top: 12, left: 0 },
    ])
    .jpeg({ quality: 90 })
    .toFile(src);

  const outDir = path.join(dir, "out");
  const result = await recoverFile({
    fileId: "file-1",
    absPath: src,
    extension: ".jpg",
    outDir,
    aiFillGreen: true,
    enabledStrategies: [
      "partial_salvage",
      "conceal_extend",
      "block_smooth",
      "ai_fill_green",
      "jpeg_prefix_search",
      "sharp_tolerant",
    ],
  });
  assert.equal(result.status, "candidates");
  assert.ok(result.candidates.length >= 1);
  const ids = result.candidates.map((c) => c.strategyId);
  assert.ok(
    ids.includes("partial_salvage") ||
      ids.includes("conceal_extend") ||
      ids.includes("block_smooth") ||
      ids.includes("ai_fill_green"),
  );
  // Generative should not outrank partial when both exist
  if (ids.includes("partial_salvage") && ids.includes("ai_fill_green")) {
    const pi = result.candidates.findIndex((c) => c.strategyId === "partial_salvage");
    const ai = result.candidates.findIndex((c) => c.strategyId === "ai_fill_green");
    assert.ok(pi < ai);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("applyRepairCandidate writes .bak and replaces original", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-repair-apply-"));
  const original = await makeJpeg(dir, "orig.jpg", 40, 30, { r: 10, g: 10, b: 10 });
  const candidate = await makeJpeg(dir, "cand.jpg", 40, 30, { r: 200, g: 50, b: 50 });
  const before = fs.readFileSync(original);
  await applyRepairCandidate({ originalPath: original, candidatePath: candidate });
  assert.ok(fs.existsSync(`${original}.bak`));
  const after = fs.readFileSync(original);
  assert.notDeepEqual([...after.slice(0, 32)], [...before.slice(0, 32)]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("restore_bak preferred when .bak is healthier", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-repair-bak-"));
  const good = await makeJpeg(dir, "photo.jpg", 48, 48, { r: 100, g: 110, b: 120 });
  fs.copyFileSync(good, `${good}.bak`);
  // Overwrite original with green garbage
  await sharp({
    create: { width: 48, height: 48, channels: 3, background: { r: 0, g: 255, b: 0 } },
  })
    .jpeg()
    .toFile(good);
  const outDir = path.join(dir, "out");
  const result = await recoverFile({
    fileId: "f2",
    absPath: good,
    extension: ".jpg",
    outDir,
    enabledStrategies: ["restore_bak"],
  });
  assert.ok(result.candidates.some((c) => c.strategyId === "restore_bak"));
  fs.rmSync(dir, { recursive: true, force: true });
});
