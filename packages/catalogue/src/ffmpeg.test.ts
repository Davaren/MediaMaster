import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb } from "./db/catalog.js";
import { cacheDir } from "./db/catalog.js";
import { enrichPending } from "./enrich.js";
import { extractVideoPosterBuffer, ffmpegBinaryPath, parseVideoDurationSec } from "./ffmpeg.js";
import { discoverFolder } from "./scan.js";

const hooks = {
  onProgress: () => undefined,
  shouldCancel: () => false,
  isPaused: () => false,
};

test("parseVideoDurationSec reads ffmpeg stderr", () => {
  assert.equal(parseVideoDurationSec("Duration: 00:01:30.50, start: 0.000000"), 90.5);
  assert.equal(parseVideoDurationSec("no duration here"), null);
});

test("enrichPending stores a jpeg poster for video", async (t) => {
  const ffmpegPath = ffmpegBinaryPath();
  if (!ffmpegPath) {
    t.skip("ffmpeg binary missing");
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-vid-"));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-data-"));
  const src = path.join(root, "clip.mp4");
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      ffmpegPath,
      ["-y", "-f", "lavfi", "-i", "color=c=red:s=160x120:d=1", "-frames:v", "5", src],
      { windowsHide: true },
    );
    let err = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err || `ffmpeg exited ${code}`))));
  });

  const db = openCatalogDb(data, "catv");
  await discoverFolder(db, root, undefined, hooks);
  await enrichPending(db, data, "catv", root, hooks);
  const row = db
    .prepare(
      `SELECT id, has_thumb, thumb_failed, width, height, duration FROM file WHERE kind = 'video'`,
    )
    .get() as {
    id: string;
    has_thumb: number;
    thumb_failed: number;
    width: number | null;
    height: number | null;
    duration: number | null;
  };
  assert.equal(row.has_thumb, 1);
  assert.equal(row.thumb_failed, 0);
  assert.equal(row.width, 160);
  assert.equal(row.height, 120);
  assert.ok(row.duration !== null && row.duration > 0);
  const thumb = path.join(cacheDir(data, "catv"), `${row.id}.jpg`);
  const bytes = fs.readFileSync(thumb);
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
  const poster = await extractVideoPosterBuffer(src);
  assert.ok(poster.buffer.length > 2);
  db.close();
});
