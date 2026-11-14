import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ffmpegPath = require("ffmpeg-static") as string | null;

export function ffmpegBinaryPath(): string | null {
  return ffmpegPath;
}

export interface FfmpegFrameResult {
  buffer: Buffer;
  stderr: string;
}

const FRAME_TIMEOUT_MS = 90_000;

function ffmpegBin(): string {
  if (!ffmpegPath) throw new Error("ffmpeg binary is not available");
  return ffmpegPath;
}

/** Seconds from an ffmpeg stderr `Duration:` line, or null when it is absent. */
export function parseVideoDurationSec(stderr: string): number | null {
  const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * Extract one video frame as an in-memory JPEG.
 * Same ffmpeg invocation MediaManager uses for poster frames: optional fast seek,
 * then a single mjpeg frame on stdout.
 */
export function extractFfmpegFrame(
  sourcePath: string,
  seekSeconds?: string,
): Promise<FfmpegFrameResult> {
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

/** Poster frame: keyframe at 0s, then ~1s, then a full decode. Matches MediaManager. */
export async function extractVideoPosterBuffer(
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
