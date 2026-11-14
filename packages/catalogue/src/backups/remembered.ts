import type { CatalogDb } from "../db/catalog.js";
import { decryptString, encryptString } from "../secrets.js";
import type { UnlockCheckpoint } from "./unlock.js";

export function getRememberedPassword(
  overlay: CatalogDb,
  dataDir: string,
  locationId: string,
): string | null {
  const row = overlay
    .prepare(`SELECT ciphertext FROM remembered_backup_password WHERE location_id = ?`)
    .get(locationId) as { ciphertext: string } | undefined;
  if (!row) return null;
  try {
    return decryptString(dataDir, row.ciphertext);
  } catch {
    overlay.prepare(`DELETE FROM remembered_backup_password WHERE location_id = ?`).run(locationId);
    return null;
  }
}

export function setRememberedPassword(
  overlay: CatalogDb,
  dataDir: string,
  locationId: string,
  password: string,
): void {
  overlay
    .prepare(
      `INSERT INTO remembered_backup_password(location_id, ciphertext, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(location_id) DO UPDATE SET ciphertext = excluded.ciphertext, created_at = excluded.created_at`,
    )
    .run(locationId, encryptString(dataDir, password), Date.now());
}

export function clearRememberedPassword(overlay: CatalogDb, locationId: string): void {
  overlay.prepare(`DELETE FROM remembered_backup_password WHERE location_id = ?`).run(locationId);
}

export function getUnlockCheckpoint(
  overlay: CatalogDb,
  locationId: string,
): UnlockCheckpoint | null {
  const row = overlay
    .prepare(`SELECT payload_json FROM unlock_checkpoint WHERE location_id = ?`)
    .get(locationId) as { payload_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.payload_json) as UnlockCheckpoint;
  } catch {
    return null;
  }
}

export function setUnlockCheckpoint(
  overlay: CatalogDb,
  locationId: string,
  checkpoint: UnlockCheckpoint | null,
): void {
  if (!checkpoint) {
    overlay.prepare(`DELETE FROM unlock_checkpoint WHERE location_id = ?`).run(locationId);
    return;
  }
  overlay
    .prepare(
      `INSERT INTO unlock_checkpoint(location_id, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(location_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
    )
    .run(locationId, JSON.stringify(checkpoint), Date.now());
}