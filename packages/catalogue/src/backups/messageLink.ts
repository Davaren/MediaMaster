import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { CatalogDb } from "../db/catalog.js";
import { findAndroidAb } from "./detect.js";
import { resolveCatalogMediaRoot } from "./materialize.js";

/**
 * Attach message_chat_id / message_id to backup message media when sms.db / mmssms.db is readable.
 */
export function linkMessageAttachments(
  db: CatalogDb,
  backupRoot: string,
  dataDir: string,
  catalogId: string,
): { updated: number } {
  const mediaRoot = resolveCatalogMediaRoot(
    dataDir,
    catalogId,
    backupRoot,
    (
      db.prepare(`SELECT value FROM meta WHERE key = 'media_root'`).get() as
        | { value: string }
        | undefined
    )?.value ?? null,
  );
  let updated = 0;
  updated += linkIosSms(db, backupRoot);
  updated += linkAndroidMms(db, mediaRoot);
  return { updated };
}

function linkIosSms(db: CatalogDb, backupRoot: string): number {
  const smsPath = findManifestDbFile(backupRoot, "%sms.db");
  if (!smsPath || !fs.existsSync(smsPath)) return 0;
  let sms: Database.Database;
  try {
    sms = new Database(smsPath, { readonly: true, fileMustExist: true });
  } catch {
    return 0;
  }
  try {
    const hasAttachment = tableExists(sms, "attachment");
    const hasMessageAttachment = tableExists(sms, "message_attachment_join");
    if (!hasAttachment) return 0;
    const rows = hasMessageAttachment
      ? (sms
          .prepare(
            `SELECT a.filename AS filename, a.transfer_name AS transfer_name,
                    maj.message_id AS message_id, m.ROWID AS mid, m.handle_id AS handle_id
             FROM attachment a
             LEFT JOIN message_attachment_join maj ON maj.attachment_id = a.ROWID
             LEFT JOIN message m ON m.ROWID = maj.message_id`,
          )
          .all() as Array<{
          filename?: string;
          transfer_name?: string;
          message_id?: number;
          mid?: number;
          handle_id?: number;
        }>)
      : (sms
          .prepare(`SELECT filename, transfer_name FROM attachment`)
          .all() as Array<{ filename?: string; transfer_name?: string }>);

    const update = db.prepare(`
      UPDATE file SET
        message_chat_id = COALESCE(message_chat_id, @chat),
        message_id = COALESCE(message_id, @mid),
        name = CASE WHEN @display IS NOT NULL AND (name GLOB '??' OR length(name) = 40) THEN @display ELSE name END
      WHERE backup_source = 'messages'
        AND (origin_path LIKE '%' || @needle || '%' OR name = @needle)
    `);
    let updated = 0;
    for (const row of rows) {
      const filename = row.filename || row.transfer_name;
      if (!filename) continue;
      const base = path.basename(filename);
      const chat =
        "handle_id" in row && row.handle_id != null ? String(row.handle_id) : null;
      const mid =
        "message_id" in row && row.message_id != null
          ? String(row.message_id)
          : "mid" in row && row.mid != null
            ? String(row.mid)
            : null;
      const info = update.run({
        chat,
        mid,
        display: row.transfer_name || base,
        needle: base,
      });
      updated += info.changes;
    }
    return updated;
  } catch {
    return 0;
  } finally {
    sms.close();
  }
}

function linkAndroidMms(db: CatalogDb, mediaRoot: string): number {
  const candidates = [
    path.join(mediaRoot, "data", "com.android.providers.telephony", "databases", "mmssms.db"),
    path.join(mediaRoot, "apps", "com.android.providers.telephony", "db", "mmssms.db"),
    path.join(mediaRoot, "mmssms.db"),
  ];
  const smsPath = candidates.find((p) => fs.existsSync(p));
  if (!smsPath) return 0;
  let sms: Database.Database;
  try {
    sms = new Database(smsPath, { readonly: true, fileMustExist: true });
  } catch {
    return 0;
  }
  try {
    if (!tableExists(sms, "part")) return 0;
    const rows = sms
      .prepare(
        `SELECT _id AS id, mid AS message_id, _data AS data_path, name AS part_name
         FROM part WHERE _data IS NOT NULL`,
      )
      .all() as Array<{ id: number; message_id: number; data_path: string; part_name?: string }>;
    const update = db.prepare(`
      UPDATE file SET
        message_chat_id = COALESCE(message_chat_id, @chat),
        message_id = COALESCE(message_id, @mid),
        name = CASE WHEN @display IS NOT NULL AND name != @display THEN @display ELSE name END
      WHERE backup_source = 'messages'
        AND (origin_path LIKE '%' || @needle OR relative_path LIKE '%' || @needle)
    `);
    let updated = 0;
    for (const row of rows) {
      const base = path.basename(row.data_path || row.part_name || "");
      if (!base) continue;
      const info = update.run({
        chat: String(row.message_id),
        mid: String(row.id),
        display: row.part_name || base,
        needle: base,
      });
      updated += info.changes;
    }
    return updated;
  } catch {
    return 0;
  } finally {
    sms.close();
  }
}

function findManifestDbFile(backupRoot: string, likePath: string): string | null {
  const manifest = path.join(backupRoot, "Manifest.db");
  if (!fs.existsSync(manifest)) return null;
  try {
    const db = new Database(manifest, { readonly: true, fileMustExist: true });
    try {
      const row = db
        .prepare(`SELECT fileID FROM Files WHERE relativePath LIKE ? LIMIT 1`)
        .get(likePath) as { fileID: string } | undefined;
      if (!row?.fileID) return null;
      const disk = path.join(backupRoot, row.fileID.slice(0, 2), row.fileID);
      return fs.existsSync(disk) ? disk : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?`).get(name);
}

void findAndroidAb;
