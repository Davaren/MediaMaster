/**
 * Extract JPEG frames from videos for analyze (poster / multi-sample).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ffmpegPath = (() => {
  try {
    return require("ffmpeg-static") as string | null;
  } catch {
    return null;
  }
})();

export type VideoFaceMode = "off" | "poster" | "multi-sample";

const FRAME_TIMEOUT_MS = 90_000;
const MULTI_SAMPLE_FRACS = [0.1, 0.3, 0.5, 0.7, 0.9] as const;
const MULTI_SAMPLE_FALLBACK_SEEKS = ["0", "1", "3", "5", "10"] as const;

export function ffmpegBinaryPath(): string | null {
  return ffmpegPath;
}

export function parseVideoDurationSec(stderr: string): number | null {
  const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * Seek timestamps (seconds as strings) for the given mode.
 * `off` → []; poster → ["0"] (extract tries fallbacks internally);
 * multi-sample → 5 evenly spaced or fixed fallbacks.
 */
export function planVideoSampleSeeks(
  mode: VideoFaceMode,
  durationSec: number | null | undefined,
): string[] {
  if (mode === "off") return [];
  if (mode === "poster") return ["0"];
  const d = durationSec != null && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : null;
  if (d == null) return [...MULTI_SAMPLE_FALLBACK_SEEKS];
  return MULTI_SAMPLE_FRACS.map((f) => {
    const t = Math.max(0, d * f);
    return Number.isInteger(t) ? String(t) : t.toFixed(3);
  });
}

function ffmpegBin(): string {
  if (!ffmpegPath) throw new Error("ffmpeg binary is not available");
  return ffmpegPath;
}

export function extractFfmpegFrame(
  sourcePath: string,
  seekSeconds?: string,
): Promise<{ buffer: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const args = ["-nostdin", "-threads", "1"];
    if (seekSeconds !== undefined) args.push("-ss", seekSeconds);
    args.push(
      "-i",
      sourcePath,
      "-an",
      "-sn",
      "-dn",
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "pipe:1",
    );
    const proc = spawn(ffmpegBin(), args, {
      windowsHide: process.platform === "win32",
    });
    const chunks: Buffer[] = [];
    let stderr = "";
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        reject(err);
        return;
      }
      const buffer = Buffer.concat(chunks);
      if (buffer.length > 0) {
        resolve({ buffer, stderr });
        return;
      }
      reject(new Error(`ffmpeg produced no frame for ${sourcePath}`));
    };
    const timer = setTimeout(() => {
      proc.kill();
      finish(new Error(`ffmpeg timed out extracting a frame from ${sourcePath}`));
    }, FRAME_TIMEOUT_MS);
    proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on("error", (err) => finish(err));
    proc.on("close", () => finish());
  });
}

async function extractPosterBuffer(
  sourcePath: string,
): Promise<{ buffer: Buffer; duration: number | null }> {
  const seeks: (string | undefined)[] = ["0", "1", undefined];
  let lastErr: Error | undefined;
  for (const seek of seeks) {
    try {
      const { buffer, stderr } =
        seek !== undefined
          ? await extractFfmpegFrame(sourcePath, seek)
          : await extractFfmpegFrame(sourcePath);
      return { buffer, duration: parseVideoDurationSec(stderr) };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr ?? new Error(`ffmpeg could not extract a frame from ${sourcePath}`);
}

function writeTempJpeg(dir: string, index: number, buffer: Buffer): string {
  const dest = path.join(dir, `frame-${index}.jpg`);
  fs.writeFileSync(dest, buffer);
  return dest;
}

export type ExtractedVideoFrames = {
  jpegPaths: string[];
  /** Middle frame for vision caption/tags (or the only poster frame). */
  visionJpegPath: string | null;
  cleanup: () => void;
};

/**
 * Extract temp JPEG frames for analyze. Caller must invoke cleanup().
 */
export async function extractVideoAnalyzeFrames(
  absPath: string,
  mode: VideoFaceMode,
  durationSec: number | null | undefined,
): Promise<ExtractedVideoFrames> {
  const empty = (): ExtractedVideoFrames => ({
    jpegPaths: [],
    visionJpegPath: null,
    cleanup: () => undefined,
  });
  if (mode === "off") return empty();
  if (!absPath || !fs.existsSync(absPath)) {
    console.warn(`[ai] video analyze: missing file ${absPath}`);
    return empty();
  }
  if (!ffmpegPath) {
    console.warn("[ai] video analyze: ffmpeg-static binary not available");
    return empty();
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mediamaster-analyze-"));
  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };

  try {
    if (mode === "poster") {
      const { buffer } = await extractPosterBuffer(absPath);
      const jpegPath = writeTempJpeg(dir, 0, buffer);
      return { jpegPaths: [jpegPath], visionJpegPath: jpegPath, cleanup };
    }

    const seeks = planVideoSampleSeeks("multi-sample", durationSec);
    const jpegPaths: string[] = [];
    for (let i = 0; i < seeks.length; i++) {
      try {
        const { buffer } = await extractFfmpegFrame(absPath, seeks[i]);
        jpegPaths.push(writeTempJpeg(dir, i, buffer));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[ai] video sample seek ${seeks[i]} failed: ${msg}`);
      }
    }
    if (!jpegPaths.length) {
      // Fall back to poster if multi-sample seeks all fail.
      const { buffer } = await extractPosterBuffer(absPath);
      const jpegPath = writeTempJpeg(dir, 0, buffer);
      return { jpegPaths: [jpegPath], visionJpegPath: jpegPath, cleanup };
    }
    const mid = jpegPaths[Math.floor(jpegPaths.length / 2)] ?? jpegPaths[0]!;
    return { jpegPaths, visionJpegPath: mid, cleanup };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[ai] video frame extract failed: ${msg}`);
    cleanup();
    return empty();
  }
}
