import { newId } from "@mediamaster/shared";
import type { DeploymentDb } from "./db/deployment.js";
import { decryptString, encryptString } from "./secrets.js";

export interface KnownPasswordPublic {
  id: string;
  masked: string;
}

interface StoredRow {
  id: string;
  ciphertext: string;
}

export function maskPassword(password: string): string {
  if (password.length <= 2) return "*".repeat(password.length);
  return `${password[0]}${"*".repeat(Math.min(password.length - 2, 6))}${password[password.length - 1]}`;
}

function rows(db: DeploymentDb): StoredRow[] {
  return db
    .prepare(`SELECT id, ciphertext FROM known_password ORDER BY created_at, id`)
    .all() as StoredRow[];
}

function decryptOwn(dataDir: string, payload: string): string | null {
  try {
    return decryptString(dataDir, payload);
  } catch {
    return null;
  }
}

/** Drop rows this install can no longer decrypt, then return plaintext in stored order. */
function plaintextList(db: DeploymentDb, dataDir: string): { id: string; password: string }[] {
  const out: { id: string; password: string }[] = [];
  const drop: string[] = [];
  for (const row of rows(db)) {
    const plain = decryptOwn(dataDir, row.ciphertext);
    if (plain === null) drop.push(row.id);
    else out.push({ id: row.id, password: plain });
  }
  if (drop.length) {
    const stmt = db.prepare(`DELETE FROM known_password WHERE id = ?`);
    for (const id of drop) stmt.run(id);
  }
  return out;
}

export function listKnownPasswords(db: DeploymentDb, dataDir: string): KnownPasswordPublic[] {
  return plaintextList(db, dataDir).map((row) => ({ id: row.id, masked: maskPassword(row.password) }));
}

export function addKnownPassword(
  db: DeploymentDb,
  dataDir: string,
  password: string,
): { added: boolean; passwords: KnownPasswordPublic[] } {
  const trimmed = password.trim();
  if (!trimmed) return { added: false, passwords: listKnownPasswords(db, dataDir) };
  const existing = plaintextList(db, dataDir);
  if (existing.some((row) => row.password === trimmed)) {
    return { added: false, passwords: listKnownPasswords(db, dataDir) };
  }
  db.prepare(`INSERT INTO known_password(id, ciphertext, created_at) VALUES (?, ?, ?)`).run(
    newId(),
    encryptString(dataDir, trimmed),
    Date.now(),
  );
  return { added: true, passwords: listKnownPasswords(db, dataDir) };
}

export function removeKnownPassword(
  db: DeploymentDb,
  dataDir: string,
  id: string,
): KnownPasswordPublic[] {
  db.prepare(`DELETE FROM known_password WHERE id = ?`).run(id);
  return listKnownPasswords(db, dataDir);
}

/** Plaintext seeds for backup brute-force (gateway-local only). */
export function knownPasswordSeeds(db: DeploymentDb, dataDir: string): string[] {
  return plaintextList(db, dataDir).map((row) => row.password);
}
