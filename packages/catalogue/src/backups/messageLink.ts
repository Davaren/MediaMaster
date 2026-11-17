import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { CatalogDb } from "../db/catalog.js";
import { findAndroidAb } from "./detect.js";
import {
  resolveIosDbDecrypted,
  type IosDecryptContext,
} from "./iosDecrypt.js";
import { resolveLegacyMbdbFile } from "./iosLegacy.js";
import { resolveCatalogMediaRoot } from "./materialize.js";

/**
 * Attach message_chat_id / message_id to backup message media when sms.db / mmssms.db is readable.
 * Overwrites prior values when a real chat/thread id is known (stale handle_id=0 must not stick).
 */
export function linkMessageAttachments(
  db: CatalogDb,
  backupRoot: string,
  dataDir: string,
  catalogId: string,
  decrypt?: IosDecryptContext | null,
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
  updated += linkIosSms(db, backupRoot, decrypt);
  updated += linkAndroidMms(db, mediaRoot);
  updated += linkWhatsAppMedia(db, mediaRoot);
  return { updated };
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^~\//, "").toLowerCase();
}

function linkIosSms(
  db: CatalogDb,
  backupRoot: string,
  decrypt?: IosDecryptContext | null,
): number {
  const smsPath =
    (decrypt
      ? resolveIosDbDecrypted(
          backupRoot,
          ["%/sms.db", "%Library/SMS/sms.db", "%/chat.db", "%Library/SMS/chat.db"],
          decrypt,
        )
      : findManifestDbFile(backupRoot, [
          "%sms.db",
          "%chat.db",
          "%Library/SMS/sms.db",
          "%Library/SMS/chat.db",
        ])) || null;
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
    const hasTransferName = columnExists(sms, "attachment", "transfer_name");
    const useChat = tableExists(sms, "chat") && tableExists(sms, "chat_message_join");

    const rows = hasMessageAttachment
      ? useChat
        ? (sms
            .prepare(
              `SELECT a.filename AS filename
                      ${hasTransferName ? ", a.transfer_name AS transfer_name" : ""}
                      , maj.message_id AS message_id, m.ROWID AS mid,
                        cmj.chat_id AS chat_id
               FROM attachment a
               LEFT JOIN message_attachment_join maj ON maj.attachment_id = a.ROWID
               LEFT JOIN message m ON m.ROWID = maj.message_id
               LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID`,
            )
            .all() as Array<{
            filename?: string;
            transfer_name?: string;
            message_id?: number;
            mid?: number;
            chat_id?: number;
          }>)
        : (sms
            .prepare(
              `SELECT a.filename AS filename
                      ${hasTransferName ? ", a.transfer_name AS transfer_name" : ""}
                      , maj.message_id AS message_id, m.ROWID AS mid, m.handle_id AS handle_id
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
          .prepare(
            `SELECT filename${hasTransferName ? ", transfer_name" : ""} FROM attachment`,
          )
          .all() as Array<{ filename?: string; transfer_name?: string }>);

    // Prefer full origin_path matches; fall back to basename for older rows.
    const updateByPath = db.prepare(`
      UPDATE file SET
        message_chat_id = @chat,
        message_id = @mid,
        name = CASE WHEN @display IS NOT NULL AND (name GLOB '??' OR length(name) = 40) THEN @display ELSE name END
      WHERE backup_source = 'messages'
        AND (
          lower(replace(COALESCE(origin_path, ''), '\\', '/')) = lower(@full)
          OR lower(replace(COALESCE(origin_path, ''), '\\', '/')) LIKE '%/' || lower(@full)
          OR lower(replace(COALESCE(origin_path, ''), '\\', '/')) LIKE '%/' || lower(@needle)
        )
        AND (@prefer_full = 0 OR lower(name) NOT LIKE '%-preview-%')
    `);
    const updateByBase = db.prepare(`
      UPDATE file SET
        message_chat_id = @chat,
        message_id = @mid,
        name = CASE WHEN @display IS NOT NULL AND (name GLOB '??' OR length(name) = 40) THEN @display ELSE name END
      WHERE backup_source = 'messages'
        AND (
          lower(name) = lower(@needle)
          OR origin_path LIKE '%/' || @needle
          OR origin_path LIKE '%\\' || @needle
        )
        AND (@prefer_full = 0 OR lower(name) NOT LIKE '%-preview-%')
    `);
    let updated = 0;
    for (const row of rows) {
      const filename = row.filename || row.transfer_name;
      if (!filename) continue;
      const base = path.basename(filename);
      const full = normalizePath(filename);
      const chat =
        "chat_id" in row && row.chat_id != null
          ? String(row.chat_id)
          : "handle_id" in row && row.handle_id != null
            ? String(row.handle_id)
            : null;
      if (chat == null) continue;
      // When chat table exists, never store handle_id (including 0 for sent mail).
      if (useChat && !("chat_id" in row && row.chat_id != null)) continue;
      const mid =
        "message_id" in row && row.message_id != null
          ? String(row.message_id)
          : "mid" in row && row.mid != null
            ? String(row.mid)
            : null;
      if (!mid) continue;
      const params = {
        chat,
        mid,
        display: row.transfer_name || base,
        needle: base,
        full,
        prefer_full: 1,
      };
      let info = updateByPath.run(params);
      if (!info.changes) {
        info = updateByPath.run({ ...params, prefer_full: 0 });
      }
      if (!info.changes) {
        info = updateByBase.run(params);
      }
      if (!info.changes) {
        info = updateByBase.run({ ...params, prefer_full: 0 });
      }
      updated += info.changes;
    }
    return updated;
  } catch {
    return 0;
  } finally {
    sms.close();
  }
}

function columnExists(db: Database.Database, table: string, column: string): boolean {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === column);
  } catch {
    return false;
  }
}

function linkAndroidMms(db: CatalogDb, mediaRoot: string): number {
  const candidates = [
    path.join(mediaRoot, "data", "com.android.providers.telephony", "databases", "mmssms.db"),
    path.join(mediaRoot, "apps", "com.android.providers.telephony", "db", "mmssms.db"),
    path.join(mediaRoot, "mmssms.db"),
  ];
  let smsPath: string | undefined = candidates.find((p) => fs.existsSync(p));
  if (!smsPath) {
    smsPath = findFileNamed(mediaRoot, "mmssms.db") || undefined;
  }
  if (!smsPath) return 0;
  let sms: Database.Database;
  try {
    sms = new Database(smsPath, { readonly: true, fileMustExist: true });
  } catch {
    return 0;
  }
  try {
    if (!tableExists(sms, "part")) return 0;
    const hasPdu = tableExists(sms, "pdu");
    const hasCt = columnExists(sms, "part", "ct");
    const rows = hasPdu
      ? (sms
          .prepare(
            `SELECT p._id AS id, p.mid AS message_id, p._data AS data_path, p.name AS part_name,
                    d.thread_id AS thread_id
                    ${hasCt ? ", p.ct AS ct" : ""}
             FROM part p
             LEFT JOIN pdu d ON d._id = p.mid
             WHERE p._data IS NOT NULL
               ${hasCt ? "AND (p.ct IS NULL OR p.ct NOT LIKE 'text/%')" : ""}`,
          )
          .all() as Array<{
          id: number;
          message_id: number;
          data_path: string;
          part_name?: string;
          thread_id?: number | null;
          ct?: string | null;
        }>)
      : (sms
          .prepare(
            `SELECT _id AS id, mid AS message_id, _data AS data_path, name AS part_name
                    ${hasCt ? ", ct AS ct" : ""}
             FROM part WHERE _data IS NOT NULL
               ${hasCt ? "AND (ct IS NULL OR ct NOT LIKE 'text/%')" : ""}`,
          )
          .all() as Array<{
          id: number;
          message_id: number;
          data_path: string;
          part_name?: string;
          thread_id?: number | null;
          ct?: string | null;
        }>);
    const update = db.prepare(`
      UPDATE file SET
        message_chat_id = @chat,
        message_id = @mid,
        name = CASE WHEN @display IS NOT NULL AND name != @display THEN @display ELSE name END
      WHERE backup_source = 'messages'
        AND (
          (@path IS NOT NULL AND (
            lower(replace(COALESCE(origin_path, ''), '\\', '/')) LIKE '%' || lower(@path)
            OR lower(replace(COALESCE(relative_path, ''), '\\', '/')) LIKE '%' || lower(@path)
          ))
          OR origin_path LIKE '%' || @needle
          OR relative_path LIKE '%' || @needle
        )
    `);
    let updated = 0;
    for (const row of rows) {
      const dataPath = row.data_path || "";
      const base = path.basename(dataPath || row.part_name || "");
      if (!base) continue;
      if (row.thread_id == null) continue;
      const chat = String(row.thread_id);
      const mid = `mms:${row.message_id}`;
      const full = normalizePath(dataPath);
      const info = update.run({
        chat,
        mid,
        display: row.part_name || base,
        needle: base,
        path: full || null,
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

/** Best-effort link WhatsApp media files already classified as messages. */
function linkWhatsAppMedia(db: CatalogDb, mediaRoot: string): number {
  const candidates = [
    path.join(mediaRoot, "data", "com.whatsapp", "databases", "msgstore.db"),
    path.join(mediaRoot, "apps", "com.whatsapp", "db", "msgstore.db"),
    path.join(mediaRoot, "msgstore.db"),
  ];
  let dbPath = candidates.find((p) => fs.existsSync(p));
  if (!dbPath) dbPath = findFileNamed(mediaRoot, "msgstore.db") || undefined;
  if (!dbPath) return 0;
  let wa: Database.Database;
  try {
    wa = new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    return 0;
  }
  try {
    let updated = 0;
    const update = db.prepare(`
      UPDATE file SET message_chat_id = @chat, message_id = @mid
      WHERE backup_source = 'messages'
        AND (
          lower(name) = lower(@needle)
          OR lower(replace(COALESCE(origin_path,''), '\\', '/')) LIKE '%' || lower(@needle)
        )
        AND (message_chat_id IS NULL OR message_chat_id = '' OR message_chat_id LIKE 'wa:%')
    `);
    if (tableExists(wa, "message_media") && tableExists(wa, "message")) {
      const rows = wa
        .prepare(
          `SELECT mm.message_row_id AS mid, mm.file_path AS file_path, mm.media_name AS media_name,
                  m.chat_row_id AS chat
           FROM message_media mm
           JOIN message m ON m._id = mm.message_row_id
           WHERE m.chat_row_id IS NOT NULL`,
        )
        .all() as Array<{
        mid: number;
        file_path: string | null;
        media_name: string | null;
        chat: number;
      }>;
      for (const row of rows) {
        const needle = row.media_name || (row.file_path ? path.basename(row.file_path) : "");
        if (!needle) continue;
        updated += update.run({
          chat: `wa:${row.chat}`,
          mid: `wa:msg:${row.mid}`,
          needle,
        }).changes;
      }
    } else if (tableExists(wa, "messages")) {
      const rows = wa
        .prepare(
          `SELECT _id AS mid, key_remote_jid AS jid, media_name AS media_name
           FROM messages WHERE media_name IS NOT NULL AND media_name != ''`,
        )
        .all() as Array<{ mid: number; jid: string; media_name: string }>;
      for (const row of rows) {
        updated += update.run({
          chat: `wa:${encodeURIComponent(row.jid)}`,
          mid: `wa:msg:${row.mid}`,
          needle: row.media_name,
        }).changes;
      }
    }
    return updated;
  } catch {
    return 0;
  } finally {
    wa.close();
  }
}

function findFileNamed(root: string, name: string): string | null {
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  const lower = name.toLowerCase();
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > 6) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isFile() && ent.name.toLowerCase() === lower) return path.join(dir, ent.name);
      if (ent.isDirectory() && depth < 6) queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
    }
  }
  return null;
}

function findManifestDbFile(backupRoot: string, likePaths: string[]): string | null {
  const manifest = path.join(backupRoot, "Manifest.db");
  if (fs.existsSync(manifest)) {
    try {
      const db = new Database(manifest, { readonly: true, fileMustExist: true });
      try {
        for (const likePath of likePaths) {
          const row = db
            .prepare(`SELECT fileID FROM Files WHERE relativePath LIKE ? LIMIT 1`)
            .get(likePath) as { fileID: string } | undefined;
          if (row?.fileID) {
            const sharded = path.join(backupRoot, row.fileID.slice(0, 2), row.fileID);
            if (fs.existsSync(sharded)) return sharded;
            const flat = path.join(backupRoot, row.fileID);
            if (fs.existsSync(flat)) return flat;
          }
        }
      } finally {
        db.close();
      }
    } catch {
      /* fall through to legacy */
    }
  }
  return resolveLegacyMbdbFile(backupRoot, likePaths);
}

function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?`).get(name);
}

void findAndroidAb;
