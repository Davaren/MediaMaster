import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function keyPath(dataDir: string): string {
  return path.join(dataDir, "diagnostics", ".master.key");
}

function loadKey(dataDir: string): Buffer {
  const p = keyPath(dataDir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (!fs.existsSync(p)) {
    const key = crypto.randomBytes(32);
    fs.writeFileSync(p, key);
    try {
      fs.chmodSync(p, 0o600);
    } catch {
      /* windows */
    }
    return key;
  }
  return fs.readFileSync(p);
}

export function encryptString(dataDir: string, plaintext: string): string {
  const key = loadKey(dataDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

export function decryptString(dataDir: string, payload: string): string {
  const buf = Buffer.from(payload, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const key = loadKey(dataDir);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}