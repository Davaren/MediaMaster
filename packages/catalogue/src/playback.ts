import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { ffmpegBinaryPath } from "./ffmpeg.js";

export type PlayableOpen =
  | { kind: "file"; path: string }
  | { kind: "stream"; stream: Readable; done: Promise<string> }
  | { kind: "pending"; done: Promise<string> };

type Job = {
  done: Promise<string>;
  stream: PassThrough | null;
};

const jobs = new Map<string, Job>();

function assertSafeId(id: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw Object.assign(new Error("invalid id"), { code: "invalid" });
  }
}

function playbackPath(dataDir: string, catalogId: string, fileId: string): string {
  return path.join(dataDir, "caches", catalogId, "video", `${fileId}.mp4`);
}

function isFresh(dest: string, sourcePath: string): boolean {
  const metaPath = `${dest}.meta.json`;
  if (!fs.existsSync(dest) || !fs.existsSync(metaPath)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as { size?: number; mtimeMs?: number };
    const source = fs.statSync(sourcePath);
    const out = fs.statSync(dest);
    return (
      out.size > 32 &&
      meta.size === source.size &&
      typeof meta.mtimeMs === "number" &&
      Math.abs(meta.mtimeMs - source.mtimeMs) < 2
    );
  } catch {
    return false;
  }
}

function ffmpegBin(): string {
  const bin = ffmpegBinaryPath();
  if (!bin) throw new Error("ffmpeg binary is not available");
  return bin;
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin(), args, { windowsHide: process.platform === "win32" });
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `ffmpeg exited ${code}`));
    });
  });
}

function attachTee(stdout: Readable, file: fs.WriteStream, client: PassThrough): void {
  stdout.on("data", (chunk: Buffer) => {
    const fileOk = file.write(chunk);
    const clientOk = client.destroyed || client.write(chunk);
    if (!fileOk || !clientOk) stdout.pause();
  });
  const resume = () => {
    if (file.writableNeedDrain) return;
    if (!client.destroyed && client.writableNeedDrain) return;
    stdout.resume();
  };
  file.on("drain", resume);
  client.on("drain", resume);
  client.on("close", resume);
}

/**
 * Browser playback for AVI, QuickTime `.mov`, HEVC, and other non-native media.
 * - `transcode` (default): first viewer gets a fragmented H.264 MP4 stream; the
 *   finished file is remuxed to faststart MP4 for later seeks.
 * - `remux`: H.264-in-.mov (etc.) is copied into a browser-safe MP4 without re-encode.
 */
export function openPlayableVideo(opts: {
  dataDir: string;
  catalogId: string;
  fileId: string;
  sourcePath: string;
  mode?: "transcode" | "remux";
}): PlayableOpen {
  assertSafeId(opts.catalogId);
  assertSafeId(opts.fileId);
  const mode = opts.mode ?? "transcode";
  const dest = playbackPath(opts.dataDir, opts.catalogId, opts.fileId);
  if (isFresh(dest, opts.sourcePath)) return { kind: "file", path: dest };

  const key = `${opts.catalogId}:${opts.fileId}:${mode}`;
  let job = jobs.get(key);
  if (!job) {
    job = mode === "remux" ? startRemuxJob(opts.sourcePath, dest) : startJob(opts.sourcePath, dest);
    jobs.set(key, job);
    void job.done.finally(() => {
      if (jobs.get(key) === job) jobs.delete(key);
    });
  }
  if (job.stream) {
    const stream = job.stream;
    job.stream = null;
    return { kind: "stream", stream, done: job.done };
  }
  return { kind: "pending", done: job.done };
}

function startRemuxJob(sourcePath: string, dest: string): Job {
  const sourceStat = fs.statSync(sourcePath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  fs.rmSync(part, { force: true });
  fs.rmSync(dest, { force: true });
  fs.rmSync(`${dest}.meta.json`, { force: true });

  const done = runFfmpeg([
    "-nostdin",
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    sourcePath,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    part,
  ]).then(() => {
    if (!fs.existsSync(part) || fs.statSync(part).size < 32) {
      throw new Error("ffmpeg remux produced no video");
    }
    fs.renameSync(part, dest);
    fs.writeFileSync(
      `${dest}.meta.json`,
      JSON.stringify({ size: sourceStat.size, mtimeMs: sourceStat.mtimeMs, mode: "remux" }),
    );
    return dest;
  }).catch((err: unknown) => {
    fs.rmSync(part, { force: true });
    fs.rmSync(dest, { force: true });
    throw err instanceof Error ? err : new Error(String(err));
  });

  return { done, stream: null };
}

function startJob(sourcePath: string, dest: string): Job {
  const sourceStat = fs.statSync(sourcePath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  fs.rmSync(part, { force: true });
  fs.rmSync(dest, { force: true });
  fs.rmSync(`${dest}.meta.json`, { force: true });

  const client = new PassThrough();
  const file = fs.createWriteStream(part);
  const proc = spawn(
    ffmpegBin(),
    [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-fflags",
      "+genpts",
      "-i",
      sourcePath,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "23",
      "-pix_fmt",
      "yuv420p",
      "-vf",
      "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-movflags",
      "frag_keyframe+empty_moov+default_base_moof",
      "-f",
      "mp4",
      "pipe:1",
    ],
    { windowsHide: process.platform === "win32" },
  );
  const stdout = proc.stdout;
  const errStream = proc.stderr;
  if (!stdout || !errStream) throw new Error("ffmpeg produced no output stream");
  attachTee(stdout, file, client);

  let stderr = "";
  errStream.on("data", (chunk: Buffer) => {
    if (stderr.length < 4000) stderr += chunk.toString();
  });

  const done = new Promise<string>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      proc.kill();
      file.destroy();
      if (!client.destroyed) client.destroy(err);
      fs.rmSync(part, { force: true });
      fs.rmSync(dest, { force: true });
      reject(err);
    };
    proc.on("error", fail);
    file.on("error", fail);
    stdout.on("error", fail);
    proc.on("close", (code) => {
      file.end(() => {
        void finishEncode(code ?? 1).catch((err: unknown) => {
          fail(err instanceof Error ? err : new Error(String(err)));
        });
      });
    });

    async function finishEncode(code: number): Promise<void> {
      if (settled) return;
      if (code !== 0) throw new Error(stderr.trim() || `ffmpeg exited ${code}`);
      if (!client.destroyed) client.end();
      if (!fs.existsSync(part) || fs.statSync(part).size < 32) {
        throw new Error("ffmpeg produced no video");
      }
      try {
        await runFfmpeg(["-nostdin", "-y", "-i", part, "-c", "copy", "-movflags", "+faststart", dest]);
        fs.rmSync(part, { force: true });
      } catch {
        fs.rmSync(dest, { force: true });
        fs.renameSync(part, dest);
      }
      if (!fs.existsSync(dest) || fs.statSync(dest).size < 32) {
        throw new Error("playback proxy was empty");
      }
      fs.writeFileSync(
        `${dest}.meta.json`,
        JSON.stringify({ size: sourceStat.size, mtimeMs: sourceStat.mtimeMs }),
      );
      settled = true;
      resolve(dest);
    }
  });

  return { done, stream: client };
}
