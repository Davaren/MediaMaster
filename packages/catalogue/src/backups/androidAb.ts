import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

export type AbHeaderInfo = {
  version: number;
  compressed: boolean;
  encryption: "none" | "AES-256" | string;
  /** Byte offset where the payload begins. */
  payloadOffset: number;
};

/**
 * Parse the textual Android backup header (AOSP / ABE).
 * Reads only enough of the file to locate the payload.
 */
export function readAbHeader(abPath: string): AbHeaderInfo {
  const fd = fs.openSync(abPath, "r");
  try {
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, n).toString("utf8");
    const lines = text.split("\n");
    if ((lines[0] || "").trim() !== "ANDROID BACKUP") {
      throw new Error("Not an Android backup file");
    }
    const version = Number.parseInt((lines[1] || "1").trim(), 10) || 1;
    const compressed = (lines[2] || "1").trim() === "1";
    const encryptionRaw = (lines[3] || "none").trim() || "none";
    let offset = 0;
    for (let i = 0; i < 4; i++) {
      const line = lines[i] ?? "";
      offset += Buffer.byteLength(line, "utf8") + 1;
    }
    if (encryptionRaw.toUpperCase().startsWith("AES")) {
      for (let i = 4; i < Math.min(lines.length, 10); i++) {
        const line = lines[i] ?? "";
        if (!line.length) break;
        if (!/^[0-9a-fA-F]+$/.test(line.trim()) && !/^\d+$/.test(line.trim())) break;
        offset += Buffer.byteLength(line, "utf8") + 1;
      }
    }
    return {
      version,
      compressed,
      encryption: encryptionRaw.toUpperCase().startsWith("AES")
        ? "AES-256"
        : encryptionRaw === "none"
          ? "none"
          : encryptionRaw,
      payloadOffset: offset,
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function isAbEncrypted(abPath: string): boolean {
  try {
    return readAbHeader(abPath).encryption !== "none";
  } catch {
    return true;
  }
}

/** Cheap password probe for AES-256 backups using salt+check prefix when present. */
export function checkAbPassword(abPath: string, password: string): boolean {
  if (!password) return false;
  const header = readAbHeader(abPath);
  if (header.encryption === "none") return true;
  const fd = fs.openSync(abPath, "r");
  try {
    const prefix = Buffer.alloc(16 + 512);
    const n = fs.readSync(fd, prefix, 0, prefix.length, header.payloadOffset);
    if (n < 16) return false;
    const salt = prefix.subarray(0, 14);
    const check = prefix.subarray(14, 16);
    const cipherPrefix = prefix.subarray(16, Math.min(n, 16 + 512));
    const key = crypto.pbkdf2Sync(password, salt, 1000, 32, "sha1");
    const iv = Buffer.alloc(16, 0);
    const decipher = crypto.createDecipheriv("aes-256-ctr", key, iv);
    const decrypted = Buffer.concat([decipher.update(cipherPrefix), decipher.final()]);
    const expected = crypto
      .createHash("sha1")
      .update(decrypted.subarray(0, Math.min(512, decrypted.length)))
      .digest();
    return expected.subarray(0, 2).equals(check);
  } catch {
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

export type ExtractAbOpts = {
  abPath: string;
  outDir: string;
  password?: string;
  onProgress?: (message: string) => void;
};

/**
 * Stream-extract an .ab into outDir as a tar tree without loading the whole archive.
 */
export async function extractAbToDirectory(opts: ExtractAbOpts): Promise<{ extractRoot: string }> {
  const header = readAbHeader(opts.abPath);
  if (header.encryption !== "none") {
    if (!opts.password || !checkAbPassword(opts.abPath, opts.password)) {
      throw new Error("Android backup is encrypted — unlock with the correct password first");
    }
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  const markerPath = path.join(opts.outDir, ".ab-extract.json");
  const st = fs.statSync(opts.abPath);
  if (fs.existsSync(markerPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(markerPath, "utf8")) as {
        size: number;
        mtime: number;
        abPath: string;
      };
      if (
        prev.size === st.size &&
        prev.mtime === Math.trunc(st.mtimeMs) &&
        prev.abPath === path.resolve(opts.abPath)
      ) {
        opts.onProgress?.("Reusing previous Android backup extract");
        return { extractRoot: opts.outDir };
      }
    } catch {
      /* re-extract */
    }
  }

  fs.rmSync(opts.outDir, { recursive: true, force: true });
  fs.mkdirSync(opts.outDir, { recursive: true });
  opts.onProgress?.("Extracting Android backup");

  const tar = await import("tar");
  const payloadStart =
    header.encryption !== "none" ? header.payloadOffset + 16 : header.payloadOffset;

  let stream: Readable = createReadStream(opts.abPath, { start: payloadStart });
  if (header.encryption !== "none" && opts.password) {
    const fd = fs.openSync(opts.abPath, "r");
    const salt = Buffer.alloc(14);
    fs.readSync(fd, salt, 0, 14, header.payloadOffset);
    fs.closeSync(fd);
    const key = crypto.pbkdf2Sync(opts.password, salt, 1000, 32, "sha1");
    const iv = Buffer.alloc(16, 0);
    const decipher = crypto.createDecipheriv("aes-256-ctr", key, iv);
    stream = stream.pipe(decipher);
  }

  if (header.compressed) {
    // Probe the first bytes to choose inflate vs inflateRaw, then re-open for the real pipe.
    const probe = Buffer.alloc(64);
    const pfd = fs.openSync(opts.abPath, "r");
    let probeOff = payloadStart;
    if (header.encryption !== "none" && opts.password) {
      const salt = Buffer.alloc(14);
      fs.readSync(pfd, salt, 0, 14, header.payloadOffset);
      const cipher = Buffer.alloc(64);
      fs.readSync(pfd, cipher, 0, 64, payloadStart);
      const key = crypto.pbkdf2Sync(opts.password, salt, 1000, 32, "sha1");
      const iv = Buffer.alloc(16, 0);
      const decipher = crypto.createDecipheriv("aes-256-ctr", key, iv);
      const plain = Buffer.concat([decipher.update(cipher), decipher.final()]);
      plain.copy(probe);
    } else {
      fs.readSync(pfd, probe, 0, 64, probeOff);
    }
    fs.closeSync(pfd);

    let useRaw = true;
    try {
      zlib.inflateRawSync(probe);
    } catch {
      try {
        zlib.inflateSync(probe);
        useRaw = false;
      } catch {
        useRaw = true;
      }
    }
    stream = stream.pipe(useRaw ? zlib.createInflateRaw() : zlib.createInflate());
  }

  await pipeline(
    stream,
    tar.x({
      cwd: opts.outDir,
      onwarn: () => undefined,
    }),
  );

  fs.writeFileSync(
    markerPath,
    JSON.stringify({
      size: st.size,
      mtime: Math.trunc(st.mtimeMs),
      abPath: path.resolve(opts.abPath),
      extractedAt: Date.now(),
    }),
    "utf8",
  );
  return { extractRoot: opts.outDir };
}

/** Build a minimal unencrypted compressed .ab for tests. */
export async function buildTestAbFile(
  abPath: string,
  files: Array<{ name: string; content: Buffer | string }>,
): Promise<void> {
  const tar = await import("tar");
  const tmp = fs.mkdtempSync(path.join(path.dirname(abPath) || ".", "ab-src-"));
  try {
    for (const f of files) {
      const dest = path.join(tmp, f.name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.content);
    }
    const tarPath = `${abPath}.tar`;
    await tar.c({ file: tarPath, cwd: tmp, portable: true }, files.map((f) => f.name));
    const tarBuf = fs.readFileSync(tarPath);
    const compressed = zlib.deflateRawSync(tarBuf);
    const header = Buffer.from("ANDROID BACKUP\n1\n1\nnone\n", "utf8");
    fs.mkdirSync(path.dirname(abPath), { recursive: true });
    fs.writeFileSync(abPath, Buffer.concat([header, compressed]));
    fs.unlinkSync(tarPath);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function backupCacheDir(dataDir: string, catalogId: string): string {
  return path.join(dataDir, "backup-cache", catalogId);
}
