import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { newId } from "@mediamaster/shared";
import type { DeploymentDb } from "./db/deployment.js";

/** Headless authenticated encryption with a user-only key file (Assumption Q8). */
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

/** AES-256-GCM payload: 12-byte IV, 16-byte tag, ciphertext, base64. */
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
  const data = buf.subarray(28);
  const key = loadKey(dataDir);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function storeSecret(db: DeploymentDb, dataDir: string, plaintext: string): string {
  const id = newId();
  db.prepare(`INSERT INTO secret_store(id, ciphertext, created_at) VALUES (?, ?, ?)`).run(
    id,
    encryptString(dataDir, plaintext),
    Date.now(),
  );
  return id;
}

export function readSecret(db: DeploymentDb, dataDir: string, ptr: string | null): string | null {
  if (!ptr) return null;
  const row = db.prepare(`SELECT ciphertext FROM secret_store WHERE id = ?`).get(ptr) as
    | { ciphertext: string }
    | undefined;
  if (!row) return null;
  return decryptString(dataDir, row.ciphertext);
}

export function deleteSecret(db: DeploymentDb, ptr: string | null): void {
  if (!ptr) return;
  db.prepare(`DELETE FROM secret_store WHERE id = ?`).run(ptr);
}
