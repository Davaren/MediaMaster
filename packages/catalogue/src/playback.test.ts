import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { extractFfmpegFrame, ffmpegBinaryPath } from "./ffmpeg.js";
import { openPlayableVideo } from "./playback.js";

test("mov remux proxy is a browser MP4", { timeout: 60_000 }, async (t) => {
  const ffmpegPath = ffmpegBinaryPath();
  if (!ffmpegPath) {
    t.skip("ffmpeg binary missing");
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-mov-"));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-mov-data-"));
  const src = path.join(root, "clip.mov");
  await run(ffmpegPath, [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=green:s=160x120:d=1",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=1",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    src,
  ]);

  const opened = openPlayableVideo({
    dataDir: data,
    catalogId: "cat1",
    fileId: "mov1",
    sourcePath: src,
    mode: "remux",
  });
  assert.equal(opened.kind, "pending");
  const dest = await opened.done;
  assert.equal(fs.readFileSync(dest).subarray(4, 8).toString("ascii"), "ftyp");
  const cached = openPlayableVideo({
    dataDir: data,
    catalogId: "cat1",
    fileId: "mov1",
    sourcePath: src,
    mode: "remux",
  });
  assert.equal(cached.kind, "file");
});

test("avi playback proxy is an H.264 MP4", { timeout: 60_000 }, async (t) => {
  const ffmpegPath = ffmpegBinaryPath();
  if (!ffmpegPath) {
    t.skip("ffmpeg binary missing");
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-avi-"));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-avi-data-"));
  const src = path.join(root, "clip.avi");
  await run(ffmpegPath, [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=160x120:d=1",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=1",
    "-c:v",
    "mpeg4",
    "-c:a",
    "mp3",
    "-shortest",
    src,
  ]);

  const opened = openPlayableVideo({
    dataDir: data,
    catalogId: "cat1",
    fileId: "clip1",
    sourcePath: src,
  });
  assert.equal(opened.kind, "stream");
  if (opened.kind !== "stream") return;
  const again = openPlayableVideo({
    dataDir: data,
    catalogId: "cat1",
    fileId: "clip1",
    sourcePath: src,
  });
  assert.equal(again.kind, "pending");

  const bytes = await readAll(opened.stream);
  assert.equal(bytes.subarray(4, 8).toString("ascii"), "ftyp");
  const dest = await opened.done;
  const frame = await extractFfmpegFrame(dest);
  assert.equal(frame.buffer[0], 0xff);
  assert.equal(frame.buffer[1], 0xd8);

  const cached = openPlayableVideo({
    dataDir: data,
    catalogId: "cat1",
    fileId: "clip1",
    sourcePath: src,
  });
  assert.equal(cached.kind, "file");
  if (cached.kind === "file") {
    const saved = fs.readFileSync(cached.path);
    assert.equal(saved.subarray(4, 8).toString("ascii"), "ftyp");
  }
});

function run(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true });
    let err = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err || `ffmpeg exited ${code}`))));
  });
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
