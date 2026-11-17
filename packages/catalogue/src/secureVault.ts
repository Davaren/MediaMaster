import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SECURE_VAULT_MAGIC = Buffer.from("MME1");
export const SECURE_VAULT_FILE_EXT = ".mmenc";

/** scrypt params: interactive-ish but still slow enough for passphrase wrapping. */
export const DEFAULT_KDF = { n: 16384, r: 8, p: 1 } as const;

export type SecureVaultRow = {
  catalog_id: string;
  salt: Buffer;
  wrapped_dek: string;
  kdf_n: number;
  kdf_r: number;
  kdf_p: number;
  created_at: number;
};

export function secureVaultRoot(dataDir: string, profileId: string): string {
  return path.join(dataDir, "profiles", profileId, "secure-vault");
}

export function secureVaultFilesDir(dataDir: string, profileId: string): string {
  const dir = path.join(secureVaultRoot(dataDir, profileId), "files");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function secureVaultThumbsDir(dataDir: string, profileId: string): string {
  const dir = path.join(secureVaultRoot(dataDir, profileId), "thumbs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function secureVaultOpenDir(dataDir: string, profileId: string): string {
  const dir = path.join(secureVaultRoot(dataDir, profileId), ".open");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function secureVaultFilePath(dataDir: string, profileId: string, fileId: string): string {
  return path.join(secureVaultFilesDir(dataDir, profileId), `${fileId}${SECURE_VAULT_FILE_EXT}`);
}

export function secureVaultThumbPath(dataDir: string, profileId: string, fileId: string): string {
  return path.join(secureVaultThumbsDir(dataDir, profileId), `${fileId}${SECURE_VAULT_FILE_EXT}`);
}

export function ensureSecureVaultDirs(dataDir: string, profileId: string): string {
  const root = secureVaultRoot(dataDir, profileId);
  fs.mkdirSync(root, { recursive: true });
  secureVaultFilesDir(dataDir, profileId);
  secureVaultThumbsDir(dataDir, profileId);
  return root;
}

export function generateDek(): Buffer {
  return crypto.randomBytes(32);
}

export async function deriveWrapKey(
  passphrase: string,
  salt: Buffer,
  kdf: { n: number; r: number; p: number } = DEFAULT_KDF,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      passphrase,
      salt,
      32,
      { N: kdf.n, r: kdf.r, p: kdf.p, maxmem: 64 * 1024 * 1024 },
      (err, derived) => {
        if (err) reject(err);
        else resolve(derived as Buffer);
      },
    );
  });
}

/** AES-256-GCM wrap: base64(iv12 | tag16 | ciphertext). */
export function wrapDek(wrapKey: Buffer, dek: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", wrapKey, iv);
  const enc = Buffer.concat([cipher.update(dek), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

export function unwrapDek(wrapKey: Buffer, wrappedDek: string): Buffer {
  const buf = Buffer.from(wrappedDek, "base64");
  if (buf.length < 28) throw Object.assign(new Error("Invalid wrapped DEK"), { code: "vault_corrupt" });
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", wrapKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

/** File blob: MME1 | iv(12) | tag(16) | ciphertext */
export function encryptFileBytes(dek: Buffer, plaintext: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", dek, iv);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([SECURE_VAULT_MAGIC, iv, tag, enc]);
}

export function decryptFileBytes(dek: Buffer, blob: Buffer): Buffer {
  if (blob.length < 4 + 12 + 16) {
    throw Object.assign(new Error("Invalid encrypted file"), { code: "vault_corrupt" });
  }
  if (!blob.subarray(0, 4).equals(SECURE_VAULT_MAGIC)) {
    throw Object.assign(new Error("Not a secure vault file"), { code: "vault_corrupt" });
  }
  const iv = blob.subarray(4, 16);
  const tag = blob.subarray(16, 32);
  const enc = blob.subarray(32);
  const decipher = crypto.createDecipheriv("aes-256-gcm", dek, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

export function wipeOpenCache(dataDir: string, profileId: string): void {
  const open = path.join(secureVaultRoot(dataDir, profileId), ".open");
  if (!fs.existsSync(open)) return;
  fs.rmSync(open, { recursive: true, force: true });
}

export async function setupVaultCrypto(passphrase: string): Promise<{
  dek: Buffer;
  salt: Buffer;
  wrappedDek: string;
  kdf: typeof DEFAULT_KDF;
}> {
  if (!passphrase || passphrase.length < 4) {
    throw Object.assign(new Error("Passphrase too short"), { code: "invalid" });
  }
  const salt = crypto.randomBytes(16);
  const dek = generateDek();
  const wrapKey = await deriveWrapKey(passphrase, salt, DEFAULT_KDF);
  const wrappedDek = wrapDek(wrapKey, dek);
  return { dek, salt, wrappedDek, kdf: DEFAULT_KDF };
}

export async function unlockVaultCrypto(
  passphrase: string,
  row: SecureVaultRow,
): Promise<Buffer> {
  const wrapKey = await deriveWrapKey(passphrase, row.salt, {
    n: row.kdf_n,
    r: row.kdf_r,
    p: row.kdf_p,
  });
  try {
    return unwrapDek(wrapKey, row.wrapped_dek);
  } catch {
    throw Object.assign(new Error("Wrong passphrase"), { code: "vault_wrong_passphrase" });
  }
}

export async function rewrapVaultCrypto(
  oldPassphrase: string,
  newPassphrase: string,
  row: SecureVaultRow,
): Promise<{ salt: Buffer; wrappedDek: string; kdf: typeof DEFAULT_KDF; dek: Buffer }> {
  const dek = await unlockVaultCrypto(oldPassphrase, row);
  if (!newPassphrase || newPassphrase.length < 4) {
    throw Object.assign(new Error("Passphrase too short"), { code: "invalid" });
  }
  const salt = crypto.randomBytes(16);
  const wrapKey = await deriveWrapKey(newPassphrase, salt, DEFAULT_KDF);
  return { salt, wrappedDek: wrapDek(wrapKey, dek), kdf: DEFAULT_KDF, dek };
}
