import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { CatalogDb } from "../db/catalog.js";
import type { BackupKind } from "./detect.js";
import {
  encryptedIosNeedsUnlock,
  resolveIosDbDecrypted,
  type IosDecryptContext,
} from "./iosDecrypt.js";
import { resolveLegacyMbdbFile } from "./iosLegacy.js";
import { resolveCatalogMediaRoot } from "./materialize.js";
import { textFromAttributedBody } from "./attributedBody.js";
import {
  appleNoteToHtml,
  decodeAppleNoteData,
  plainOrMarkdownToHtml,
} from "./appleNotes.js";
import type { PhoneBrowserCategory } from "./ios.js";
import {
  detectRegisteredApps,
  isAppNamespacedChatId,
  listRegisteredAppChats,
  listRegisteredAppFiles,
  listRegisteredAppMedia,
  listRegisteredAppMessages,
  resolveRegisteredAppOrigin,
  type AppMessengerId,
} from "./appMessaging.js";
import { takeoutVcardContacts } from "./takeout.js";

export type PhoneListItem = {
  id: string;
  title: string;
  subtitle?: string;
  dateMs?: number | null;
  extra?: Record<string, string | number | null>;
};

export type PhoneMessageAttachment = {
  id: string;
  fileName?: string;
  mimeType?: string | null;
  /** Catalogue file id when the attachment was indexed under backup_source=messages. */
  fileId?: string | null;
  kind?: "image" | "video" | "audio" | "other";
};

export type PhoneMessage = {
  id: string;
  text?: string | null;
  dateMs?: number | null;
  isFromMe: boolean;
  handle?: string | null;
  /** Contact display name when the handle matches Address Book. */
  partyName?: string | null;
  /** iMessage vs SMS / RCS — drives bubble color. */
  service?: string | null;
  attachments: PhoneMessageAttachment[];
};

export type PhoneChatMessagesResult = {
  messages: PhoneMessage[];
  /** Older messages exist above this page. */
  hasMore: boolean;
  /** Newer messages exist below this page (after a mid-thread jump). */
  hasMoreAfter: boolean;
  /** Flat list shape kept for older callers. */
  items: PhoneListItem[];
};

/** Flat attachment from one conversation (for the media gallery). */
export type PhoneChatMediaItem = PhoneMessageAttachment & {
  messageId: string;
  dateMs?: number | null;
};

export type PhoneChatMediaResult = {
  items: PhoneChatMediaItem[];
};

/** Chat + message that a catalogue media file was attached to. */
export type MessageOrigin = {
  chatId: string;
  messageId: string;
};

type CatalogMessageFile = {
  id: string;
  name: string | null;
  origin_path: string | null;
  relative_path: string | null;
  message_chat_id: string | null;
  message_id: string | null;
};

export type PhoneContactField = {
  label: string;
  value: string;
};

export type PhoneContactMediaItem = PhoneChatMediaItem & {
  chatId: string;
};

export type PhoneContactDetail = {
  id: string;
  displayName: string;
  fields: PhoneContactField[];
  phones: PhoneContactField[];
  emails: PhoneContactField[];
  chats: PhoneListItem[];
  media: PhoneContactMediaItem[];
};

export type PhoneNoteDetail = {
  id: string;
  title: string;
  /** Plain text body (markup stripped where possible). */
  text: string;
  /** Safe HTML with Apple Notes / markdown formatting applied. */
  html: string;
  /** Source format hint for the client. */
  format: "apple-notes" | "html" | "markdown" | "plain";
  createdMs?: number | null;
  modifiedMs?: number | null;
  folder?: string | null;
};

export type PhoneCalendarDetail = {
  id: string;
  title: string;
  startMs?: number | null;
  endMs?: number | null;
  allDay?: boolean;
  location?: string | null;
  notes?: string | null;
  /** Notes field rendered as HTML when it contains markup. */
  notesHtml?: string | null;
  calendarName?: string | null;
  fields: PhoneContactField[];
};

const CONTACT_MEDIA_CAP = 500;

const MESSAGE_PAGE_DEFAULT = 40;
const MESSAGE_PAGE_MAX = 100;

type ContactIndexCache = { at: number; index: Map<string, string> };
const contactIndexCache = new Map<string, ContactIndexCache>();
const CONTACT_INDEX_TTL_MS = 60_000;

const IOS_SMS_PATTERNS = [
  "%/sms.db",
  "%Library/SMS/sms.db",
  "%/chat.db",
  "%Library/SMS/chat.db",
];

export type PhoneDataOpts = {
  backupRoot: string;
  mediaRoot: string;
  kind?: BackupKind | null;
  search?: string;
  catalogDb?: CatalogDb;
  decrypt?: IosDecryptContext | null;
};

function openReadonly(dbPath: string): Database.Database | null {
  try {
    return new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
}

function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?`).get(name);
}

/** Resolve iOS DB via Manifest (with optional decrypt) or legacy mbdb. */
export function resolveIosDb(
  backupRoot: string,
  likePatterns: string[],
  decrypt?: IosDecryptContext | null,
): string | null {
  if (decrypt) {
    return resolveIosDbDecrypted(backupRoot, likePatterns, decrypt);
  }
  const manifest = path.join(backupRoot, "Manifest.db");
  if (fs.existsSync(manifest)) {
    const mdb = openReadonly(manifest);
    if (mdb) {
      try {
        for (const like of likePatterns) {
          const row = mdb
            .prepare(`SELECT fileID FROM Files WHERE relativePath LIKE ? LIMIT 1`)
            .get(like) as { fileID: string } | undefined;
          if (!row) continue;
          const sharded = path.join(backupRoot, row.fileID.slice(0, 2), row.fileID);
          if (fs.existsSync(sharded)) return sharded;
          const flat = path.join(backupRoot, row.fileID);
          if (fs.existsSync(flat)) return flat;
        }
      } finally {
        mdb.close();
      }
    }
  }
  return resolveLegacyMbdbFile(backupRoot, likePatterns);
}

function findUnder(root: string, names: string[]): string | null {
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  const lowerNames = names.map((n) => n.toLowerCase());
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
      if (ent.isFile() && lowerNames.includes(ent.name.toLowerCase())) {
        return path.join(dir, ent.name);
      }
      if (ent.isDirectory() && depth < 6) queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
    }
  }
  return null;
}

function findUnderMatching(root: string, pattern: RegExp, depthMax = 6): string | null {
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > depthMax) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isFile() && pattern.test(ent.name)) return path.join(dir, ent.name);
      if (ent.isDirectory() && depth < depthMax) {
        queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
      }
    }
  }
  return null;
}

function classifyMessagingDb(
  dbPath: string,
): "ios" | "android" | "bugle" | null {
  const db = openReadonly(dbPath);
  if (!db) return null;
  try {
    if (tableExists(db, "conversations") && tableExists(db, "messages")) return "bugle";
    if (isIosMessagingSchema(db)) return "ios";
    if (tableExists(db, "sms") || tableExists(db, "threads") || tableExists(db, "pdu")) {
      return "android";
    }
  } finally {
    db.close();
  }
  return null;
}

/** Modern chat/handle schema or older Madrid / msg_group SMS.db. */
function isIosMessagingSchema(db: Database.Database): boolean {
  if (!tableExists(db, "message")) return false;
  if (tableExists(db, "handle")) return true;
  return iosUsesMadridSchema(db);
}

/**
 * Pre-iOS 6 SMS.db: no handle/chat tables; SMS threads in msg_group,
 * iMessage in madrid_chat + madrid_* message columns.
 */
function iosUsesMadridSchema(db: Database.Database): boolean {
  if (!tableExists(db, "message") || tableExists(db, "handle")) return false;
  return (
    tableExists(db, "msg_group") ||
    tableExists(db, "madrid_chat") ||
    (columnExists(db, "message", "address") && columnExists(db, "message", "flags"))
  );
}

type MadridChatRef =
  | { kind: "group"; id: number }
  | { kind: "madrid"; id: number };

function parseMadridChatId(chatId: string): MadridChatRef | null {
  // Prefer hyphen ids (URL-safe). Colon form kept for older links / encoded paths.
  const raw = (() => {
    try {
      return decodeURIComponent(chatId.trim());
    } catch {
      return chatId.trim();
    }
  })();
  const m = /^(g|madrid|m)[:_-](\d+)$/i.exec(raw);
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isFinite(id)) return null;
  const prefix = m[1]!.toLowerCase();
  if (prefix === "g") return { kind: "group", id };
  return { kind: "madrid", id };
}

function formatMadridChatId(ref: MadridChatRef): string {
  // Hyphen avoids encodeURIComponent turning "m:41" into "m%3A41" in path segments.
  return ref.kind === "group" ? `g-${ref.id}` : `m-${ref.id}`;
}

/** SMS flags bit0 = sent; Madrid uses bit2 for from-me. */
function madridIsFromMe(row: {
  is_madrid?: number | null;
  flags?: number | null;
  madrid_flags?: number | null;
}): boolean {
  if (row.is_madrid) return ((row.madrid_flags ?? 0) & 4) !== 0;
  return ((row.flags ?? 0) & 1) !== 0;
}

function resolveMessagingDb(opts: {
  backupRoot: string;
  mediaRoot: string;
  decrypt?: IosDecryptContext | null;
}): { path: string; kind: "ios" | "android" | "bugle" } | null {
  const candidates: string[] = [];
  const fromManifest = resolveIosDb(opts.backupRoot, IOS_SMS_PATTERNS, opts.decrypt);
  if (fromManifest) candidates.push(fromManifest);
  for (const name of ["mmssms.db", "sms.db", "chat.db", "bugle_db", "bugle.db"]) {
    const hit = findUnder(opts.mediaRoot, [name]);
    if (hit && !candidates.includes(hit)) candidates.push(hit);
  }
  const bugleMatch = findUnderMatching(opts.mediaRoot, /^bugle.*\.db$/i);
  if (bugleMatch && !candidates.includes(bugleMatch)) candidates.push(bugleMatch);

  let androidHit: { path: string; kind: "android" } | null = null;
  let bugleHit: { path: string; kind: "bugle" } | null = null;
  for (const candidate of candidates) {
    const kind = classifyMessagingDb(candidate);
    if (kind === "ios") return { path: candidate, kind };
    if (kind === "android" && !androidHit) androidHit = { path: candidate, kind };
    if (kind === "bugle" && !bugleHit) bugleHit = { path: candidate, kind };
  }
  return androidHit || bugleHit;
}

export function mediaRootFor(
  catalogDb: CatalogDb,
  dataDir: string,
  catalogId: string,
  backupRoot: string,
): string {
  const meta =
    (
      catalogDb.prepare(`SELECT value FROM meta WHERE key = 'media_root'`).get() as
        | { value: string }
        | undefined
    )?.value ?? null;
  return resolveCatalogMediaRoot(dataDir, catalogId, backupRoot, meta);
}

export function listPhoneCategory(
  category: PhoneBrowserCategory,
  opts: PhoneDataOpts,
): PhoneListItem[] {
  if (encryptedIosNeedsUnlock(opts.backupRoot, opts.decrypt?.password)) {
    return [];
  }
  switch (category) {
    case "messages":
      return listMessagesCategory(opts);
    case "contacts":
      return listContacts(opts);
    case "calendar":
      return listCalendar(opts);
    case "notes":
      return listNotes(opts);
    case "email":
      return listMail(opts);
    case "calls":
      return listCalls(opts);
    case "voicemail":
      return listVoicemail(opts);
    case "web":
      return listWebHistory(opts);
    case "apps":
      return listApps(opts);
    case "camera":
    case "music":
      return [];
    default:
      return [];
  }
}

/**
 * Resolve the conversation + message a media file was attached to.
 * When found, overwrites stale message_chat_id / message_id on the catalogue row.
 */
export function resolveMessageOrigin(
  fileId: string,
  opts: {
    backupRoot: string;
    mediaRoot: string;
    catalogDb: CatalogDb;
    decrypt?: IosDecryptContext | null;
    persist?: boolean;
  },
): MessageOrigin | null {
  const file = loadCatalogMessageFile(opts.catalogDb, fileId);
  if (!file) return null;
  if (encryptedIosNeedsUnlock(opts.backupRoot, opts.decrypt?.password)) {
    return storedOriginFallback(file);
  }

  const appOrigin = resolveRegisteredAppOrigin(file, {
    backupRoot: opts.backupRoot,
    mediaRoot: opts.mediaRoot,
    decrypt: opts.decrypt,
    catalogDb: opts.catalogDb,
  });
  if (appOrigin) {
    if (opts.persist !== false) persistMessageOrigin(opts.catalogDb, fileId, appOrigin);
    return appOrigin;
  }

  const resolved = resolveMessagingDb(opts);
  if (!resolved) return storedOriginFallback(file);
  const db = openReadonly(resolved.path);
  if (!db) return storedOriginFallback(file);
  try {
    let origin: MessageOrigin | null = null;
    if (resolved.kind === "bugle" || (tableExists(db, "conversations") && tableExists(db, "messages"))) {
      origin = resolveBugleMessageOrigin(db, file);
    } else if (isIosMessagingSchema(db)) {
      origin = iosUsesMadridSchema(db)
        ? resolveMadridMessageOrigin(db, file)
        : resolveIosMessageOrigin(db, file);
    } else if (tableExists(db, "sms") || tableExists(db, "pdu")) {
      origin = resolveAndroidMessageOrigin(db, file);
    }
    if (origin && opts.persist !== false) {
      persistMessageOrigin(opts.catalogDb, fileId, origin);
    }
    return origin ?? storedOriginFallback(file);
  } catch (err) {
    console.warn(
      "[phoneData] resolveMessageOrigin failed:",
      err instanceof Error ? err.message : err,
    );
    return storedOriginFallback(file);
  } finally {
    db.close();
  }
}

export function listChatMessages(
  chatId: string,
  opts: {
    backupRoot: string;
    mediaRoot: string;
    beforeId?: string;
    afterId?: string;
    aroundId?: string;
    aroundFileId?: string;
    limit?: number;
    catalogDb?: CatalogDb;
    decrypt?: IosDecryptContext | null;
    dataDir?: string;
    catalogId?: string;
    appKey?: string | null;
  },
): PhoneChatMessagesResult {
  const empty: PhoneChatMessagesResult = {
    messages: [],
    hasMore: false,
    hasMoreAfter: false,
    items: [],
  };
  if (encryptedIosNeedsUnlock(opts.backupRoot, opts.decrypt?.password)) return empty;

  let effectiveChatId = chatId;
  let effectiveOpts = opts;
  if (opts.aroundFileId && opts.catalogDb) {
    const origin = resolveMessageOrigin(opts.aroundFileId, {
      backupRoot: opts.backupRoot,
      mediaRoot: opts.mediaRoot,
      catalogDb: opts.catalogDb,
      decrypt: opts.decrypt,
      persist: true,
    });
    if (origin) {
      effectiveChatId = origin.chatId;
      effectiveOpts = {
        ...opts,
        aroundId: origin.messageId,
      };
    }
  }

  // Namespaced app chats (wa:, tg:, skype:, …)
  if (isAppNamespacedChatId(effectiveChatId)) {
    return listRegisteredAppMessages(effectiveChatId, {
      backupRoot: opts.backupRoot,
      mediaRoot: opts.mediaRoot,
      decrypt: opts.decrypt,
      catalogDb: opts.catalogDb,
      dataDir: opts.dataDir,
      catalogId: opts.catalogId,
      appKey: opts.appKey,
      beforeId: effectiveOpts.beforeId,
      afterId: effectiveOpts.afterId,
      aroundId: effectiveOpts.aroundId,
      limit: effectiveOpts.limit,
    });
  }

  const resolved = resolveMessagingDb(effectiveOpts);
  if (!resolved) return empty;
  const db = openReadonly(resolved.path);
  if (!db) return empty;
  try {
    if (resolved.kind === "bugle" || (tableExists(db, "conversations") && tableExists(db, "messages"))) {
      return listBugleChatMessages(db, effectiveChatId, effectiveOpts);
    }
    if (isIosMessagingSchema(db)) {
      return iosUsesMadridSchema(db)
        ? listMadridChatMessages(db, effectiveChatId, effectiveOpts)
        : listIosChatMessages(db, effectiveChatId, effectiveOpts);
    }
    if (tableExists(db, "sms") || tableExists(db, "pdu")) {
      return listAndroidChatMessages(db, effectiveChatId, effectiveOpts);
    }
  } catch (err) {
    console.warn("[phoneData] listChatMessages failed:", err instanceof Error ? err.message : err);
    return empty;
  } finally {
    db.close();
  }
  return empty;
}

function loadCatalogMessageFile(catalogDb: CatalogDb, fileId: string): CatalogMessageFile | null {
  const row = catalogDb
    .prepare(
      `SELECT id, name, origin_path, relative_path, message_chat_id, message_id
       FROM file WHERE id = ? AND backup_source = 'messages' LIMIT 1`,
    )
    .get(fileId) as CatalogMessageFile | undefined;
  return row ?? null;
}

function storedOriginFallback(file: CatalogMessageFile): MessageOrigin | null {
  if (!file.message_chat_id || !file.message_id) return null;
  return { chatId: file.message_chat_id, messageId: file.message_id };
}

function persistMessageOrigin(catalogDb: CatalogDb, fileId: string, origin: MessageOrigin): void {
  catalogDb
    .prepare(
      `UPDATE file SET message_chat_id = ?, message_id = ?
       WHERE id = ? AND backup_source = 'messages'`,
    )
    .run(origin.chatId, origin.messageId, fileId);
}

function normalizeMediaPath(value: string | null | undefined): string {
  return (value || "").replace(/\\/g, "/").replace(/^~\//, "").toLowerCase();
}

function pathMatchScore(candidate: string, file: CatalogMessageFile): number {
  const cand = normalizeMediaPath(candidate);
  if (!cand) return 0;
  const origin = normalizeMediaPath(file.origin_path);
  const relative = normalizeMediaPath(file.relative_path);
  const name = (file.name || "").toLowerCase();
  const candBase = path.posix.basename(cand);
  if (origin && (origin === cand || origin.endsWith("/" + cand) || origin.endsWith(cand))) return 100;
  if (relative && (relative === cand || relative.endsWith("/" + cand) || relative.endsWith(cand))) {
    return 90;
  }
  if (origin && candBase && origin.endsWith("/" + candBase)) return 50;
  if (relative && candBase && relative.endsWith("/" + candBase)) return 45;
  if (name && candBase && name === candBase) return 20;
  return 0;
}

function resolveIosMessageOrigin(db: Database.Database, file: CatalogMessageFile): MessageOrigin | null {
  if (!tableExists(db, "attachment") || !tableExists(db, "message_attachment_join")) {
    return resolveIosOriginFromStoredMessage(db, file);
  }
  const hasTransferName = columnExists(db, "attachment", "transfer_name");
  const useChat = iosUsesChatTable(db);
  const rows = useChat
    ? (db
        .prepare(
          `SELECT a.filename AS filename
                  ${hasTransferName ? ", a.transfer_name AS transfer_name" : ""}
                  , maj.message_id AS message_id, cmj.chat_id AS chat_id
           FROM attachment a
           JOIN message_attachment_join maj ON maj.attachment_id = a.ROWID
           JOIN chat_message_join cmj ON cmj.message_id = maj.message_id`,
        )
        .all() as Array<{
        filename?: string | null;
        transfer_name?: string | null;
        message_id: number;
        chat_id: number;
      }>)
    : (db
        .prepare(
          `SELECT a.filename AS filename
                  ${hasTransferName ? ", a.transfer_name AS transfer_name" : ""}
                  , maj.message_id AS message_id, m.handle_id AS handle_id
           FROM attachment a
           JOIN message_attachment_join maj ON maj.attachment_id = a.ROWID
           JOIN message m ON m.ROWID = maj.message_id`,
        )
        .all() as Array<{
        filename?: string | null;
        transfer_name?: string | null;
        message_id: number;
        handle_id?: number | null;
      }>);

  let best: { score: number; chatId: string; messageId: string } | null = null;
  for (const row of rows) {
    const score = Math.max(
      pathMatchScore(row.filename || "", file),
      pathMatchScore(row.transfer_name || "", file),
    );
    if (score <= 0) continue;
    const chatId =
      "chat_id" in row && row.chat_id != null
        ? String(row.chat_id)
        : "handle_id" in row && row.handle_id != null
          ? String(row.handle_id)
          : null;
    if (!chatId) continue;
    // Prefer chat_message_join over handle_id=0 (sent messages).
    if (!useChat && "handle_id" in row && row.handle_id === 0 && score < 90) continue;
    if (!best || score > best.score) {
      best = { score, chatId, messageId: String(row.message_id) };
    }
  }
  if (best) return { chatId: best.chatId, messageId: best.messageId };
  return resolveIosOriginFromStoredMessage(db, file);
}

function resolveIosOriginFromStoredMessage(
  db: Database.Database,
  file: CatalogMessageFile,
): MessageOrigin | null {
  if (!file.message_id || !/^\d+$/.test(file.message_id)) return null;
  const mid = Number(file.message_id);
  if (!Number.isFinite(mid)) return null;
  if (iosUsesChatTable(db)) {
    const row = db
      .prepare(`SELECT chat_id AS chat_id FROM chat_message_join WHERE message_id = ? LIMIT 1`)
      .get(mid) as { chat_id: number } | undefined;
    if (row?.chat_id != null) return { chatId: String(row.chat_id), messageId: String(mid) };
    return null;
  }
  const row = db
    .prepare(`SELECT handle_id AS handle_id FROM message WHERE ROWID = ? LIMIT 1`)
    .get(mid) as { handle_id: number | null } | undefined;
  if (row?.handle_id == null) return null;
  return { chatId: String(row.handle_id), messageId: String(mid) };
}

function resolveAndroidMessageOrigin(
  db: Database.Database,
  file: CatalogMessageFile,
): MessageOrigin | null {
  if (!tableExists(db, "part")) return null;
  const hasPdu = tableExists(db, "pdu");
  const rows = hasPdu
    ? (db
        .prepare(
          `SELECT p._id AS id, p.mid AS message_id, p._data AS data_path, p.name AS part_name,
                  p.ct AS ct, d.thread_id AS thread_id
           FROM part p
           LEFT JOIN pdu d ON d._id = p.mid
           WHERE p._data IS NOT NULL
             AND (p.ct IS NULL OR p.ct NOT LIKE 'text/%')`,
        )
        .all() as Array<{
        id: number;
        message_id: number;
        data_path: string | null;
        part_name?: string | null;
        ct?: string | null;
        thread_id?: number | null;
      }>)
    : (db
        .prepare(
          `SELECT _id AS id, mid AS message_id, _data AS data_path, name AS part_name, ct AS ct
           FROM part
           WHERE _data IS NOT NULL AND (ct IS NULL OR ct NOT LIKE 'text/%')`,
        )
        .all() as Array<{
        id: number;
        message_id: number;
        data_path: string | null;
        part_name?: string | null;
        ct?: string | null;
        thread_id?: number | null;
      }>);

  let best: { score: number; chatId: string; messageId: string } | null = null;
  for (const row of rows) {
    const score = Math.max(
      pathMatchScore(row.data_path || "", file),
      pathMatchScore(row.part_name || "", file),
    );
    if (score <= 0) continue;
    const chatId =
      row.thread_id != null ? String(row.thread_id) : null;
    if (!chatId) continue;
    if (!best || score > best.score) {
      best = {
        score,
        chatId,
        messageId: androidTimelineId("mms", row.message_id),
      };
    }
  }
  if (best) return { chatId: best.chatId, messageId: best.messageId };

  const parsed = parseAndroidTimelineId(file.message_id);
  if (parsed && hasPdu) {
    const row = db
      .prepare(`SELECT thread_id AS thread_id FROM pdu WHERE _id = ? LIMIT 1`)
      .get(parsed.id) as { thread_id: number | null } | undefined;
    if (row?.thread_id != null) {
      return {
        chatId: String(row.thread_id),
        messageId: androidTimelineId("mms", parsed.id),
      };
    }
  }
  return null;
}

function resolveBugleMessageOrigin(
  db: Database.Database,
  file: CatalogMessageFile,
): MessageOrigin | null {
  // Google Messages: parts table links to messages → conversations
  if (tableExists(db, "parts") && tableExists(db, "messages")) {
    try {
      const hasUri = columnExists(db, "parts", "content_uri") || columnExists(db, "parts", "uri");
      const uriCol = columnExists(db, "parts", "content_uri")
        ? "content_uri"
        : columnExists(db, "parts", "uri")
          ? "uri"
          : null;
      const textCol = columnExists(db, "parts", "text") ? "text" : null;
      if (!uriCol && !columnExists(db, "parts", "content_type")) {
        /* still try */
      }
      const rows = db
        .prepare(
          `SELECT p.message_id AS message_id,
                  p.${uriCol || "message_id"} AS uri,
                  m.conversation_id AS conversation_id
           FROM parts p
           JOIN messages m ON m._id = p.message_id
           WHERE m.conversation_id IS NOT NULL`,
        )
        .all() as Array<{
        message_id: number;
        uri: string | number | null;
        conversation_id: number;
      }>;
      let best: { score: number; chatId: string; messageId: string } | null = null;
      for (const row of rows) {
        const score = pathMatchScore(String(row.uri || ""), file);
        if (score <= 0) continue;
        if (!best || score > best.score) {
          best = {
            score,
            chatId: String(row.conversation_id),
            messageId: String(row.message_id),
          };
        }
      }
      if (best) return { chatId: best.chatId, messageId: best.messageId };
      void hasUri;
      void textCol;
    } catch {
      /* fall through */
    }
  }
  // Fallback: stored message_id on file → look up conversation
  if (file.message_id && tableExists(db, "messages")) {
    const mid = Number(String(file.message_id).replace(/^bugle:/i, ""));
    if (Number.isFinite(mid)) {
      try {
        const row = db
          .prepare(`SELECT conversation_id AS cid FROM messages WHERE _id = ? LIMIT 1`)
          .get(mid) as { cid: number | null } | undefined;
        if (row?.cid != null) {
          return { chatId: String(row.cid), messageId: String(mid) };
        }
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

function androidTimelineId(source: "sms" | "mms", id: number): string {
  return `${source}:${id}`;
}

function parseAndroidTimelineId(
  raw?: string | null,
): { source: "sms" | "mms" | null; id: number } | null {
  if (!raw) return null;
  const prefixed = /^(sms|mms):(\d+)$/i.exec(raw.trim());
  if (prefixed) {
    return {
      source: prefixed[1]!.toLowerCase() as "sms" | "mms",
      id: Number(prefixed[2]),
    };
  }
  const n = Number(raw);
  if (Number.isFinite(n)) return { source: null, id: n };
  return null;
}

/**
 * All attachments in one conversation, newest first (not paged by message window).
 */
export function listChatMedia(
  chatId: string,
  opts: {
    backupRoot: string;
    mediaRoot: string;
    catalogDb?: CatalogDb;
    decrypt?: IosDecryptContext | null;
    dataDir?: string;
    catalogId?: string;
    appKey?: string | null;
  },
): PhoneChatMediaResult {
  const empty: PhoneChatMediaResult = { items: [] };
  if (encryptedIosNeedsUnlock(opts.backupRoot, opts.decrypt?.password)) return empty;

  if (isAppNamespacedChatId(chatId)) {
    return listRegisteredAppMedia(chatId, {
      backupRoot: opts.backupRoot,
      mediaRoot: opts.mediaRoot,
      decrypt: opts.decrypt,
      catalogDb: opts.catalogDb,
      dataDir: opts.dataDir,
      catalogId: opts.catalogId,
      appKey: opts.appKey,
    });
  }

  const resolved = resolveMessagingDb(opts);
  if (!resolved) return empty;
  const db = openReadonly(resolved.path);
  if (!db) return empty;
  try {
    let items: PhoneChatMediaItem[] = [];
    if (resolved.kind === "bugle" || (tableExists(db, "conversations") && tableExists(db, "messages"))) {
      items = listBugleChatMedia(db, chatId);
    } else if (isIosMessagingSchema(db)) {
      items = iosUsesMadridSchema(db)
        ? listMadridChatMedia(db, chatId)
        : listIosChatMedia(db, chatId);
    } else if (tableExists(db, "sms") || tableExists(db, "pdu")) {
      items = listAndroidChatMedia(db, chatId);
    }
    if (opts.catalogDb && items.length) {
      items = resolveChatMediaFileIds(opts.catalogDb, items);
    }
    return { items };
  } catch (err) {
    console.warn("[phoneData] listChatMedia failed:", err instanceof Error ? err.message : err);
    return empty;
  } finally {
    db.close();
  }
}

function listIosChatMedia(db: Database.Database, chatId: string): PhoneChatMediaItem[] {
  if (!tableExists(db, "attachment") || !tableExists(db, "message_attachment_join")) return [];
  const chatKey = Number(chatId) || chatId;
  const hasTransferName = columnExists(db, "attachment", "transfer_name");
  const hasMime = columnExists(db, "attachment", "mime_type");
  const hasUti = columnExists(db, "attachment", "uti");
  const useChat = iosUsesChatTable(db);

  const select = `SELECT a.ROWID AS attachment_id, a.filename AS filename
                  ${hasTransferName ? ", a.transfer_name AS transfer_name" : ""}
                  ${hasMime ? ", a.mime_type AS mime_type" : ""}
                  ${hasUti ? ", a.uti AS uti" : ""}
                  , m.ROWID AS message_id, m.date AS date
           FROM attachment a
           JOIN message_attachment_join maj ON maj.attachment_id = a.ROWID
           JOIN message m ON m.ROWID = maj.message_id`;

  let rows: Array<{
    attachment_id: number;
    filename: string | null;
    transfer_name?: string | null;
    mime_type?: string | null;
    uti?: string | null;
    message_id: number;
    date: number;
  }> = [];
  try {
    if (useChat) {
      rows = db
        .prepare(
          `${select}
           JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
           WHERE cmj.chat_id = ?
           ORDER BY m.date DESC, m.ROWID DESC, a.ROWID DESC`,
        )
        .all(chatKey) as typeof rows;
    } else {
      rows = db
        .prepare(
          `${select}
           WHERE m.handle_id = ?
           ORDER BY m.date DESC, m.ROWID DESC, a.ROWID DESC`,
        )
        .all(chatKey) as typeof rows;
    }
  } catch (err) {
    console.warn(
      "[phoneData] listIosChatMedia failed:",
      err instanceof Error ? err.message : err,
    );
    return [];
  }

  return rows.map((row) => {
    const fileName =
      row.transfer_name || (row.filename ? path.basename(row.filename) : undefined);
    const mimeType = row.mime_type || utiToMime(row.uti) || null;
    return {
      id: String(row.attachment_id),
      fileName,
      mimeType,
      kind: inferAttachmentKind(mimeType, fileName),
      messageId: String(row.message_id),
      dateMs: iosDate(row.date),
    };
  });
}

function listAndroidChatMedia(db: Database.Database, chatId: string): PhoneChatMediaItem[] {
  if (!tableExists(db, "part") || !tableExists(db, "pdu")) return [];
  const chatKey = Number(chatId) || chatId;
  try {
    const rows = db
      .prepare(
        `SELECT p._id AS id, p.mid AS message_id, p.ct AS ct, p.name AS name, p.cl AS cl,
                d.date AS date
         FROM part p
         JOIN pdu d ON d._id = p.mid
         WHERE d.thread_id = ?
           AND (p.ct IS NULL OR p.ct NOT LIKE 'text/%')
         ORDER BY d.date DESC, p._id DESC`,
      )
      .all(chatKey) as Array<{
      id: number;
      message_id: number;
      ct: string | null;
      name: string | null;
      cl: string | null;
      date: number;
    }>;
    return rows.map((row) => {
      const fileName = row.name || row.cl || undefined;
      return {
        id: String(row.id),
        fileName,
        mimeType: row.ct,
        kind: inferAttachmentKind(row.ct, fileName),
        messageId: androidTimelineId("mms", row.message_id),
        dateMs: row.date < 1e12 ? row.date * 1000 : row.date,
      };
    });
  } catch (err) {
    console.warn(
      "[phoneData] listAndroidChatMedia failed:",
      err instanceof Error ? err.message : err,
    );
    return [];
  }
}

function listBugleChatMedia(db: Database.Database, chatId: string): PhoneChatMediaItem[] {
  if (!tableExists(db, "messages") || !tableExists(db, "conversations") || !tableExists(db, "parts")) {
    return [];
  }
  const chatKey = Number(chatId) || chatId;
  const msgCols = tableColumns(db, "messages");
  const dateCol = ["received_timestamp", "sent_timestamp", "timestamp", "date"].find((c) =>
    msgCols.has(c),
  );
  const convCol =
    ["conversation_id", "conversation_id_fk"].find((c) => msgCols.has(c)) || "conversation_id";
  const idCol = msgCols.has("_id") ? "_id" : msgCols.has("message_id") ? "message_id" : null;
  if (!idCol || !dateCol) return [];

  try {
    const messages = db
      .prepare(
        `SELECT m.${idCol} AS id, m.${dateCol} AS date
         FROM messages m
         WHERE m.${convCol} = ?
         ORDER BY m.${dateCol} DESC, m.${idCol} DESC`,
      )
      .all(chatKey) as Array<{ id: number; date: number }>;

    const items: PhoneChatMediaItem[] = [];
    for (const msg of messages) {
      const attachments = loadBuglePartsAttachments(db, msg.id);
      const dateMs = msg.date < 1e12 ? msg.date * 1000 : msg.date;
      for (const att of attachments) {
        items.push({
          ...att,
          messageId: String(msg.id),
          dateMs,
        });
      }
    }
    return items;
  } catch (err) {
    console.warn(
      "[phoneData] listBugleChatMedia failed:",
      err instanceof Error ? err.message : err,
    );
    return [];
  }
}

function resolveChatMediaFileIds(
  catalogDb: CatalogDb,
  items: PhoneChatMediaItem[],
): PhoneChatMediaItem[] {
  const byMessage = loadCatalogueAttachments(
    catalogDb,
    [...new Set(items.map((i) => i.messageId))],
  );
  return items.map((item) => {
    if (item.fileId) return item;
    const fromCatalog = byMessage.get(item.messageId) || [];
    const nameKey = (item.fileName || "").toLowerCase();
    const match = nameKey
      ? fromCatalog.find((a) => (a.fileName || "").toLowerCase() === nameKey && a.fileId)
      : fromCatalog.find((a) => a.fileId);
    let next: PhoneChatMediaItem = match?.fileId
      ? {
          ...item,
          fileId: match.fileId,
          kind: item.kind === "other" ? match.kind : item.kind,
        }
      : item;
    if (!next.fileId && next.fileName) {
      const resolved = attachCatalogueFileIds(catalogDb, [next])[0];
      if (resolved) next = { ...next, ...resolved, messageId: item.messageId, dateMs: item.dateMs };
    }
    return next;
  });
}

type IosMessageRow = {
  id: number;
  text: string | null;
  date: number;
  is_from_me: number;
  handle: string | null;
  service?: string | null;
  attributedBody?: Buffer | null;
};

type AndroidMessageRow = {
  id: number;
  text: string | null;
  date: number;
  type: number;
  address: string | null;
  source: "sms" | "mms";
};

type ChatPageOpts = {
  beforeId?: string;
  afterId?: string;
  aroundId?: string;
  aroundFileId?: string;
  limit?: number;
  catalogDb?: CatalogDb;
  backupRoot?: string;
  mediaRoot?: string;
  decrypt?: IosDecryptContext | null;
};

function pageLimit(raw?: number): number {
  return Math.min(Math.max(raw ?? MESSAGE_PAGE_DEFAULT, 1), MESSAGE_PAGE_MAX);
}

function iosUsesChatTable(db: Database.Database): boolean {
  return tableExists(db, "chat") && tableExists(db, "chat_message_join");
}

function listMadridChats(
  db: Database.Database,
  names: Map<string, string>,
  search?: string,
): PhoneListItem[] {
  type Row = {
    id: string;
    address: string | null;
    preview: string | null;
    lastDate: number | null;
  };
  const rows: Row[] = [];

  if (tableExists(db, "msg_group")) {
    const hasIsMadrid = columnExists(db, "message", "is_madrid");
    const smsFilter = hasIsMadrid
      ? "(m.is_madrid = 0 OR m.is_madrid IS NULL)"
      : "1=1";
    const groupRows = db
      .prepare(
        `SELECT g.ROWID AS id,
                (SELECT group_concat(gm.address, ', ')
                   FROM group_member gm WHERE gm.group_id = g.ROWID) AS address,
                (SELECT m.text FROM message m
                  WHERE m.group_id = g.ROWID AND ${smsFilter}
                  ORDER BY m.date DESC, m.ROWID DESC LIMIT 1) AS preview,
                (SELECT m.date FROM message m
                  WHERE m.group_id = g.ROWID AND ${smsFilter}
                  ORDER BY m.date DESC, m.ROWID DESC LIMIT 1) AS lastDate
         FROM msg_group g
         WHERE EXISTS (
           SELECT 1 FROM message m WHERE m.group_id = g.ROWID AND ${smsFilter}
         )`,
      )
      .all() as Array<{
      id: number;
      address: string | null;
      preview: string | null;
      lastDate: number | null;
    }>;
    for (const r of groupRows) {
      rows.push({
        id: formatMadridChatId({ kind: "group", id: r.id }),
        address: r.address,
        preview: r.preview,
        lastDate: r.lastDate,
      });
    }
  }

  if (tableExists(db, "madrid_chat") && columnExists(db, "message", "is_madrid")) {
    const hasRoom = columnExists(db, "message", "madrid_roomname");
    const hasHandle = columnExists(db, "message", "madrid_handle");
    const matchExpr = [
      hasRoom
        ? `(mc.room_name IS NOT NULL AND mc.room_name != '' AND m.madrid_roomname = mc.room_name)`
        : null,
      hasHandle
        ? `((mc.room_name IS NULL OR mc.room_name = '') AND m.madrid_handle = mc.chat_identifier)`
        : null,
      hasHandle && !hasRoom ? `m.madrid_handle = mc.chat_identifier` : null,
    ]
      .filter(Boolean)
      .join(" OR ");
    if (matchExpr) {
      const madridRows = db
        .prepare(
          `SELECT mc.ROWID AS id,
                  COALESCE(NULLIF(mc.room_name, ''), NULLIF(mc.chat_identifier, '')) AS address,
                  (SELECT m.text FROM message m
                    WHERE m.is_madrid = 1 AND (${matchExpr})
                    ORDER BY m.date DESC, m.ROWID DESC LIMIT 1) AS preview,
                  (SELECT m.date FROM message m
                    WHERE m.is_madrid = 1 AND (${matchExpr})
                    ORDER BY m.date DESC, m.ROWID DESC LIMIT 1) AS lastDate
           FROM madrid_chat mc
           WHERE EXISTS (
             SELECT 1 FROM message m WHERE m.is_madrid = 1 AND (${matchExpr})
           )`,
        )
        .all() as Array<{
        id: number;
        address: string | null;
        preview: string | null;
        lastDate: number | null;
      }>;
      for (const r of madridRows) {
        rows.push({
          id: formatMadridChatId({ kind: "madrid", id: r.id }),
          address: r.address,
          preview: r.preview,
          lastDate: r.lastDate,
        });
      }
    }
  }

  rows.sort((a, b) => iosDate(b.lastDate ?? 0) - iosDate(a.lastDate ?? 0));
  return filterSearch(
    rows.slice(0, 500).map((r) => {
      const address = r.address || "";
      const contactName = resolveHandleToContactName(address, names);
      return {
        id: r.id,
        title: contactName || address || r.id,
        subtitle: contactName
          ? [address, r.preview].filter(Boolean).join(" · ") || undefined
          : r.preview || undefined,
        extra: { address: address || null },
      };
    }),
    search,
  );
}

function madridMessageMatchSql(
  db: Database.Database,
  ref: MadridChatRef,
): { sql: string; params: unknown[] } | null {
  if (ref.kind === "group") {
    const hasIsMadrid = columnExists(db, "message", "is_madrid");
    return {
      sql: hasIsMadrid
        ? `m.group_id = ? AND (m.is_madrid = 0 OR m.is_madrid IS NULL)`
        : `m.group_id = ?`,
      params: [ref.id],
    };
  }
  const chat = db
    .prepare(
      `SELECT chat_identifier AS ident, room_name AS room FROM madrid_chat WHERE ROWID = ?`,
    )
    .get(ref.id) as { ident: string | null; room: string | null } | undefined;
  if (!chat) return null;
  if (chat.room && columnExists(db, "message", "madrid_roomname")) {
    return { sql: `m.is_madrid = 1 AND m.madrid_roomname = ?`, params: [chat.room] };
  }
  if (chat.ident && columnExists(db, "message", "madrid_handle")) {
    return { sql: `m.is_madrid = 1 AND m.madrid_handle = ?`, params: [chat.ident] };
  }
  return null;
}

function listMadridChatMessages(
  db: Database.Database,
  chatId: string,
  opts: ChatPageOpts,
): PhoneChatMessagesResult {
  const empty: PhoneChatMessagesResult = {
    messages: [],
    hasMore: false,
    hasMoreAfter: false,
    items: [],
  };
  let ref = parseMadridChatId(chatId);
  if (!ref) return empty;

  const hasAttr = columnExists(db, "message", "madrid_attributedBody");
  const hasService = columnExists(db, "message", "madrid_service");
  const hasIsMadrid = columnExists(db, "message", "is_madrid");
  const hasFlags = columnExists(db, "message", "flags");
  const hasMadridFlags = columnExists(db, "message", "madrid_flags");
  const hasAddress = columnExists(db, "message", "address");
  const hasMadridHandle = columnExists(db, "message", "madrid_handle");

  const select = `SELECT m.ROWID AS id, m.text AS text, m.date AS date,
    ${hasIsMadrid ? "m.is_madrid AS is_madrid" : "0 AS is_madrid"},
    ${hasFlags ? "m.flags AS flags" : "0 AS flags"},
    ${hasMadridFlags ? "m.madrid_flags AS madrid_flags" : "0 AS madrid_flags"},
    ${
      hasMadridHandle && hasAddress
        ? "COALESCE(NULLIF(m.madrid_handle,''), NULLIF(m.address,'')) AS handle"
        : hasMadridHandle
          ? "m.madrid_handle AS handle"
          : hasAddress
            ? "m.address AS handle"
            : "NULL AS handle"
    }
    ${hasService ? ", m.madrid_service AS service" : ", NULL AS service"}
    ${hasAttr ? ", m.madrid_attributedBody AS attributedBody" : ""}
    FROM message m`;

  type RawRow = IosMessageRow & {
    is_madrid?: number | null;
    flags?: number | null;
    madrid_flags?: number | null;
  };

  let aroundId = opts.aroundId && /^\d+$/.test(opts.aroundId) ? Number(opts.aroundId) : null;
  if (
    (aroundId == null || !Number.isFinite(aroundId)) &&
    opts.aroundFileId &&
    opts.catalogDb
  ) {
    const linked = opts.catalogDb
      .prepare(
        `SELECT message_id FROM file WHERE id = ? AND backup_source = 'messages' AND message_id IS NOT NULL LIMIT 1`,
      )
      .get(opts.aroundFileId) as { message_id: string } | undefined;
    if (linked?.message_id && /^\d+$/.test(linked.message_id)) {
      aroundId = Number(linked.message_id);
    }
  }

  if (aroundId != null && Number.isFinite(aroundId)) {
    const owned = madridMessageMatchSql(db, ref);
    if (owned) {
      const ok = db
        .prepare(`SELECT 1 AS ok FROM message m WHERE m.ROWID = ? AND ${owned.sql} LIMIT 1`)
        .get(aroundId, ...owned.params) as { ok: number } | undefined;
      if (!ok) {
        const rebound = resolveMadridChatRefForMessage(db, aroundId);
        if (rebound) ref = rebound;
        else aroundId = null;
      }
    }
  }

  const match = madridMessageMatchSql(db, ref);
  if (!match) return empty;

  const limit = pageLimit(opts.limit);
  let page: RawRow[] = [];
  let hasMore = false;
  let hasMoreAfter = false;

  if (aroundId != null && Number.isFinite(aroundId)) {
    const beforeLimit = Math.ceil(limit / 2);
    const afterLimit = Math.max(limit - beforeLimit, 1);
    const older = db
      .prepare(
        `${select}
         WHERE ${match.sql} AND m.ROWID < ?
         ORDER BY m.date DESC, m.ROWID DESC
         LIMIT ?`,
      )
      .all(...match.params, aroundId, beforeLimit + 1) as RawRow[];
    hasMore = older.length > beforeLimit;
    const olderPage = (hasMore ? older.slice(0, beforeLimit) : older).reverse();
    const newer = db
      .prepare(
        `${select}
         WHERE ${match.sql} AND m.ROWID >= ?
         ORDER BY m.date ASC, m.ROWID ASC
         LIMIT ?`,
      )
      .all(...match.params, aroundId, afterLimit + 1) as RawRow[];
    hasMoreAfter = newer.length > afterLimit;
    page = [...olderPage, ...(hasMoreAfter ? newer.slice(0, afterLimit) : newer)];
  } else if (opts.afterId) {
    const after = Number(opts.afterId);
    const rows = db
      .prepare(
        `${select}
         WHERE ${match.sql}
           ${Number.isFinite(after) ? "AND m.ROWID > ?" : ""}
         ORDER BY m.date ASC, m.ROWID ASC
         LIMIT ?`,
      )
      .all(
        ...(Number.isFinite(after)
          ? [...match.params, after, limit + 1]
          : [...match.params, limit + 1]),
      ) as RawRow[];
    hasMoreAfter = rows.length > limit;
    page = hasMoreAfter ? rows.slice(0, limit) : rows;
    hasMore = true;
  } else {
    const before = opts.beforeId ? Number(opts.beforeId) : null;
    const rows = db
      .prepare(
        `${select}
         WHERE ${match.sql}
           ${before != null && Number.isFinite(before) ? "AND m.ROWID < ?" : ""}
         ORDER BY m.date DESC, m.ROWID DESC
         LIMIT ?`,
      )
      .all(
        ...(before != null && Number.isFinite(before)
          ? [...match.params, before, limit + 1]
          : [...match.params, limit + 1]),
      ) as RawRow[];
    hasMore = rows.length > limit;
    page = (hasMore ? rows.slice(0, limit) : rows).reverse();
  }

  const normalized: IosMessageRow[] = page.map((r) => ({
    id: r.id,
    text: r.text,
    date: r.date,
    is_from_me: madridIsFromMe(r) ? 1 : 0,
    handle: r.handle,
    service: r.service || (r.is_madrid ? "iMessage" : "SMS"),
    attributedBody: r.attributedBody,
  }));

  const contactNames =
    opts.backupRoot && opts.mediaRoot
      ? loadContactNameIndex(opts.backupRoot, opts.mediaRoot, opts.decrypt)
      : new Map<string, string>();
  const messages = hydrateIosMessages(db, normalized, opts.catalogDb, contactNames);
  return {
    messages,
    hasMore,
    hasMoreAfter,
    items: messagesToListItems(messages),
  };
}

function resolveMadridChatRefForMessage(
  db: Database.Database,
  messageId: number,
): MadridChatRef | null {
  const row = db
    .prepare(
      `SELECT group_id AS group_id,
              ${columnExists(db, "message", "is_madrid") ? "is_madrid" : "0"} AS is_madrid,
              ${columnExists(db, "message", "madrid_handle") ? "madrid_handle" : "NULL"} AS madrid_handle,
              ${columnExists(db, "message", "madrid_roomname") ? "madrid_roomname" : "NULL"} AS madrid_roomname
       FROM message WHERE ROWID = ?`,
    )
    .get(messageId) as
    | {
        group_id: number | null;
        is_madrid: number | null;
        madrid_handle: string | null;
        madrid_roomname: string | null;
      }
    | undefined;
  if (!row) return null;
  if (row.is_madrid && tableExists(db, "madrid_chat")) {
    if (row.madrid_roomname) {
      const hit = db
        .prepare(`SELECT ROWID AS id FROM madrid_chat WHERE room_name = ? LIMIT 1`)
        .get(row.madrid_roomname) as { id: number } | undefined;
      if (hit) return { kind: "madrid", id: hit.id };
    }
    if (row.madrid_handle) {
      const hit = db
        .prepare(
          `SELECT ROWID AS id FROM madrid_chat
           WHERE chat_identifier = ? AND (room_name IS NULL OR room_name = '')
           LIMIT 1`,
        )
        .get(row.madrid_handle) as { id: number } | undefined;
      if (hit) return { kind: "madrid", id: hit.id };
    }
  }
  if (row.group_id != null && row.group_id !== 0) {
    return { kind: "group", id: row.group_id };
  }
  return null;
}

function resolveMadridMessageOrigin(
  db: Database.Database,
  file: CatalogMessageFile,
): MessageOrigin | null {
  if (!file.message_id || !/^\d+$/.test(file.message_id)) return null;
  const mid = Number(file.message_id);
  if (!Number.isFinite(mid)) return null;
  const ref = resolveMadridChatRefForMessage(db, mid);
  if (!ref) return null;
  return { chatId: formatMadridChatId(ref), messageId: String(mid) };
}

function listMadridChatMedia(db: Database.Database, chatId: string): PhoneChatMediaItem[] {
  const ref = parseMadridChatId(chatId);
  if (!ref) return [];
  const match = madridMessageMatchSql(db, ref);
  if (!match) return [];
  const items: PhoneChatMediaItem[] = [];

  if (tableExists(db, "madrid_attachment") && columnExists(db, "madrid_attachment", "message_id")) {
    try {
      const rows = db
        .prepare(
          `SELECT a.ROWID AS id, a.filename AS filename, a.mime_type AS mime_type,
                  a.message_id AS message_id, m.date AS date
           FROM madrid_attachment a
           JOIN message m ON m.ROWID = a.message_id
           WHERE ${match.sql} AND a.message_id > 0
           ORDER BY m.date DESC, a.ROWID DESC`,
        )
        .all(...match.params) as Array<{
        id: number;
        filename: string | null;
        mime_type: string | null;
        message_id: number;
        date: number;
      }>;
      for (const row of rows) {
        const fileName = row.filename ? path.basename(row.filename) : undefined;
        items.push({
          id: `madrid:${row.id}`,
          fileName,
          mimeType: row.mime_type,
          kind: inferAttachmentKind(row.mime_type, fileName),
          messageId: String(row.message_id),
          dateMs: iosDate(row.date),
        });
      }
    } catch (err) {
      console.warn(
        "[phoneData] madrid_attachment media skipped:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  if (tableExists(db, "msg_pieces")) {
    try {
      const rows = db
        .prepare(
          `SELECT p.ROWID AS id, p.message_id AS message_id, p.content_type AS content_type,
                  p.content_loc AS content_loc, m.date AS date
           FROM msg_pieces p
           JOIN message m ON m.ROWID = p.message_id
           WHERE ${match.sql}
             AND p.content_type IS NOT NULL
             AND p.content_type NOT LIKE 'text/%'
           ORDER BY m.date DESC, p.ROWID DESC`,
        )
        .all(...match.params) as Array<{
        id: number;
        message_id: number;
        content_type: string | null;
        content_loc: string | null;
        date: number;
      }>;
      for (const row of rows) {
        const fileName = row.content_loc || undefined;
        items.push({
          id: `piece:${row.id}`,
          fileName,
          mimeType: row.content_type,
          kind: inferAttachmentKind(row.content_type, fileName),
          messageId: String(row.message_id),
          dateMs: iosDate(row.date),
        });
      }
    } catch (err) {
      console.warn(
        "[phoneData] msg_pieces media skipped:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  return items;
}

function loadMadridChatHandleMap(db: Database.Database): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (tableExists(db, "group_member") && tableExists(db, "msg_group")) {
    const rows = db
      .prepare(
        `SELECT group_id AS chatId, address AS handle FROM group_member WHERE address IS NOT NULL`,
      )
      .all() as Array<{ chatId: number; handle: string | null }>;
    for (const row of rows) {
      if (!row.handle) continue;
      const id = formatMadridChatId({ kind: "group", id: row.chatId });
      const list = out.get(id) || [];
      list.push(row.handle);
      out.set(id, list);
    }
  }
  if (tableExists(db, "madrid_chat")) {
    const rows = db
      .prepare(
        `SELECT ROWID AS id, chat_identifier AS ident, room_name AS room FROM madrid_chat`,
      )
      .all() as Array<{ id: number; ident: string | null; room: string | null }>;
    for (const row of rows) {
      const id = formatMadridChatId({ kind: "madrid", id: row.id });
      const list = out.get(id) || [];
      if (row.ident) list.push(row.ident);
      if (row.room) list.push(row.room);
      if (list.length) out.set(id, list);
    }
  }
  return out;
}

function listIosChatMessages(
  db: Database.Database,
  chatId: string,
  opts: ChatPageOpts,
): PhoneChatMessagesResult {
  const limit = pageLimit(opts.limit);
  const chatKey = Number(chatId) || chatId;
  const hasService = columnExists(db, "message", "service");
  const hasAttributed = columnExists(db, "message", "attributedBody");
  const useChat = iosUsesChatTable(db);

  const select = useChat
    ? `SELECT m.ROWID AS id, m.text AS text, m.date AS date, m.is_from_me AS is_from_me,
              h.id AS handle${hasService ? ", m.service AS service" : ""}${
                hasAttributed ? ", m.attributedBody AS attributedBody" : ""
              }
       FROM message m
       JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
       LEFT JOIN handle h ON h.ROWID = m.handle_id`
    : `SELECT m.ROWID AS id, m.text AS text, m.date AS date, m.is_from_me AS is_from_me,
              h.id AS handle${hasService ? ", m.service AS service" : ""}${
                hasAttributed ? ", m.attributedBody AS attributedBody" : ""
              }
       FROM message m
       LEFT JOIN handle h ON h.ROWID = m.handle_id`;

  const chatFilter = useChat ? "cmj.chat_id = ?" : "m.handle_id = ?";

  let effectiveChatKey: string | number = chatKey;
  let aroundId = opts.aroundId && /^\d+$/.test(opts.aroundId) ? Number(opts.aroundId) : null;
  if (
    (aroundId == null || !Number.isFinite(aroundId)) &&
    opts.aroundFileId &&
    opts.catalogDb
  ) {
    const linked = opts.catalogDb
      .prepare(
        `SELECT message_id FROM file WHERE id = ? AND backup_source = 'messages' AND message_id IS NOT NULL LIMIT 1`,
      )
      .get(opts.aroundFileId) as { message_id: string } | undefined;
    if (linked?.message_id && /^\d+$/.test(linked.message_id)) {
      aroundId = Number(linked.message_id);
    }
  }
  if (aroundId != null && Number.isFinite(aroundId)) {
    const owned = useChat
      ? (db
          .prepare(
            `SELECT 1 AS ok FROM chat_message_join WHERE message_id = ? AND chat_id = ? LIMIT 1`,
          )
          .get(aroundId, effectiveChatKey) as { ok: number } | undefined)
      : (db
          .prepare(`SELECT 1 AS ok FROM message WHERE ROWID = ? AND handle_id = ? LIMIT 1`)
          .get(aroundId, effectiveChatKey) as { ok: number } | undefined);
    if (!owned) {
      // Message belongs to a different chat — jump to the owning conversation.
      if (useChat) {
        const row = db
          .prepare(`SELECT chat_id AS chat_id FROM chat_message_join WHERE message_id = ? LIMIT 1`)
          .get(aroundId) as { chat_id: number } | undefined;
        if (row?.chat_id != null) effectiveChatKey = row.chat_id;
        else aroundId = null;
      } else {
        const row = db
          .prepare(`SELECT handle_id AS handle_id FROM message WHERE ROWID = ? LIMIT 1`)
          .get(aroundId) as { handle_id: number | null } | undefined;
        if (row?.handle_id != null) effectiveChatKey = row.handle_id;
        else aroundId = null;
      }
    }
  }

  let page: IosMessageRow[] = [];
  let hasMore = false;
  let hasMoreAfter = false;

  if (aroundId != null && Number.isFinite(aroundId)) {
    const beforeLimit = Math.ceil(limit / 2);
    const afterLimit = Math.max(limit - beforeLimit, 1);
    const older = db
      .prepare(
        `${select}
         WHERE ${chatFilter} AND m.ROWID < ?
         ORDER BY m.date DESC, m.ROWID DESC
         LIMIT ?`,
      )
      .all(effectiveChatKey, aroundId, beforeLimit + 1) as IosMessageRow[];
    hasMore = older.length > beforeLimit;
    const olderPage = (hasMore ? older.slice(0, beforeLimit) : older).reverse();

    const newer = db
      .prepare(
        `${select}
         WHERE ${chatFilter} AND m.ROWID >= ?
         ORDER BY m.date ASC, m.ROWID ASC
         LIMIT ?`,
      )
      .all(effectiveChatKey, aroundId, afterLimit + 1) as IosMessageRow[];
    hasMoreAfter = newer.length > afterLimit;
    const newerPage = hasMoreAfter ? newer.slice(0, afterLimit) : newer;
    page = [...olderPage, ...newerPage];
  } else if (opts.afterId) {
    const after = Number(opts.afterId);
    const rows = db
      .prepare(
        `${select}
         WHERE ${chatFilter}
           ${Number.isFinite(after) ? "AND m.ROWID > ?" : ""}
         ORDER BY m.date ASC, m.ROWID ASC
         LIMIT ?`,
      )
      .all(
        ...(Number.isFinite(after)
          ? [effectiveChatKey, after, limit + 1]
          : [effectiveChatKey, limit + 1]),
      ) as IosMessageRow[];
    hasMoreAfter = rows.length > limit;
    page = hasMoreAfter ? rows.slice(0, limit) : rows;
    hasMore = true;
  } else {
    const before = opts.beforeId ? Number(opts.beforeId) : null;
    const rows = db
      .prepare(
        `${select}
         WHERE ${chatFilter}
           ${before != null && Number.isFinite(before) ? "AND m.ROWID < ?" : ""}
         ORDER BY m.date DESC, m.ROWID DESC
         LIMIT ?`,
      )
      .all(
        ...(before != null && Number.isFinite(before)
          ? [effectiveChatKey, before, limit + 1]
          : [effectiveChatKey, limit + 1]),
      ) as IosMessageRow[];
    hasMore = rows.length > limit;
    page = (hasMore ? rows.slice(0, limit) : rows).reverse();
    hasMoreAfter = false;
  }

  const contactNames =
    opts.backupRoot && opts.mediaRoot
      ? loadContactNameIndex(opts.backupRoot, opts.mediaRoot, opts.decrypt)
      : new Map<string, string>();
  const messages = hydrateIosMessages(db, page, opts.catalogDb, contactNames);
  return {
    messages,
    hasMore,
    hasMoreAfter,
    items: messagesToListItems(messages),
  };
}

function hydrateIosMessages(
  db: Database.Database,
  page: IosMessageRow[],
  catalogDb: CatalogDb | undefined,
  contactNames: Map<string, string>,
): PhoneMessage[] {
  const messageIds = page.map((r) => r.id);
  let attachmentsByMessage = new Map<number, PhoneMessageAttachment[]>();
  let catalogueByMessage = new Map<string, PhoneMessageAttachment[]>();
  try {
    attachmentsByMessage = loadIosAttachments(db, messageIds);
  } catch (err) {
    console.warn(
      "[phoneData] iOS attachments skipped:",
      err instanceof Error ? err.message : err,
    );
  }
  try {
    if (catalogDb) {
      catalogueByMessage = loadCatalogueAttachments(catalogDb, messageIds.map(String));
    }
  } catch (err) {
    console.warn(
      "[phoneData] catalogue attachments skipped:",
      err instanceof Error ? err.message : err,
    );
  }

  return page.map((r) => {
    const mid = String(r.id);
    const fromSms = attachmentsByMessage.get(r.id) || [];
    const fromCatalog = catalogueByMessage.get(mid) || [];
    let attachments = mergeAttachments(fromSms, fromCatalog);
    if (catalogDb) attachments = attachCatalogueFileIds(catalogDb, attachments);
    const handle = r.handle || null;
    const plain = (r.text || "").trim();
    const fromAttr =
      !plain && r.attributedBody ? textFromAttributedBody(r.attributedBody) : null;
    return {
      id: mid,
      text: plain || fromAttr || null,
      dateMs: iosDate(r.date),
      isFromMe: !!r.is_from_me,
      handle,
      partyName: handle ? resolveHandleToContactName(handle, contactNames) || null : null,
      service: r.service || null,
      attachments,
    };
  });
}

function findAndroidTimelineIndex(
  merged: AndroidMessageRow[],
  rawId?: string | null,
): number {
  const parsed = parseAndroidTimelineId(rawId);
  if (!parsed) return -1;
  if (parsed.source) {
    return merged.findIndex((m) => m.id === parsed.id && m.source === parsed.source);
  }
  // Prefer MMS when SMS and MMS share a numeric id (separate sequences).
  const mmsIdx = merged.findIndex((m) => m.id === parsed.id && m.source === "mms");
  if (mmsIdx >= 0) return mmsIdx;
  return merged.findIndex((m) => m.id === parsed.id && m.source === "sms");
}

function listAndroidChatMessages(
  db: Database.Database,
  chatId: string,
  opts: ChatPageOpts,
): PhoneChatMessagesResult {
  const limit = pageLimit(opts.limit);
  let chatKey: string | number = Number(chatId) || chatId;
  const contactNames =
    opts.backupRoot && opts.mediaRoot
      ? loadContactNameIndex(opts.backupRoot, opts.mediaRoot, opts.decrypt)
      : new Map<string, string>();

  let aroundRaw = opts.aroundId || null;
  if (!aroundRaw && opts.aroundFileId && opts.catalogDb) {
    const linked = opts.catalogDb
      .prepare(
        `SELECT message_id FROM file WHERE id = ? AND backup_source = 'messages' AND message_id IS NOT NULL LIMIT 1`,
      )
      .get(opts.aroundFileId) as { message_id: string } | undefined;
    if (linked?.message_id) aroundRaw = linked.message_id;
  }

  // If the target message lives in another thread, switch threads.
  const aroundParsed = parseAndroidTimelineId(aroundRaw);
  if (aroundParsed && tableExists(db, "pdu")) {
    const preferMms = aroundParsed.source === "mms" || aroundParsed.source == null;
    if (preferMms) {
      const row = db
        .prepare(`SELECT thread_id AS thread_id FROM pdu WHERE _id = ? LIMIT 1`)
        .get(aroundParsed.id) as { thread_id: number | null } | undefined;
      if (row?.thread_id != null) {
        chatKey = row.thread_id;
        aroundRaw = androidTimelineId("mms", aroundParsed.id);
      }
    }
  }
  if (aroundParsed?.source === "sms" && tableExists(db, "sms")) {
    const row = db
      .prepare(`SELECT thread_id AS thread_id FROM sms WHERE _id = ? LIMIT 1`)
      .get(aroundParsed.id) as { thread_id: number | null } | undefined;
    if (row?.thread_id != null) chatKey = row.thread_id;
  }

  // Merge SMS + MMS into one timeline for the thread.
  const merged = loadAndroidThreadMessages(db, chatKey);
  if (!merged.length) {
    return { messages: [], hasMore: false, hasMoreAfter: false, items: [] };
  }

  let start = 0;
  let end = merged.length;
  let hasMore = false;
  let hasMoreAfter = false;

  const aroundIdx = findAndroidTimelineIndex(merged, aroundRaw);
  if (aroundIdx >= 0) {
    const beforeLimit = Math.ceil(limit / 2);
    const afterLimit = Math.max(limit - beforeLimit, 1);
    start = Math.max(0, aroundIdx - beforeLimit);
    end = Math.min(merged.length, aroundIdx + afterLimit);
    hasMore = start > 0;
    hasMoreAfter = end < merged.length;
  } else if (opts.afterId) {
    const idx = findAndroidTimelineIndex(merged, opts.afterId);
    start = idx >= 0 ? idx + 1 : 0;
    end = Math.min(merged.length, start + limit);
    hasMoreAfter = end < merged.length;
    hasMore = true;
  } else {
    const beforeIdx = findAndroidTimelineIndex(merged, opts.beforeId);
    if (beforeIdx >= 0) {
      end = beforeIdx;
      start = Math.max(0, end - limit);
      hasMore = start > 0;
    } else {
      start = Math.max(0, merged.length - limit);
      end = merged.length;
      hasMore = start > 0;
    }
  }

  const page = merged.slice(start, end);
  const mmsIds = page.filter((p) => p.source === "mms").map((p) => p.id);
  const partsByMessage = new Map<number, PhoneMessageAttachment[]>();
  for (const [mid, parts] of loadAndroidParts(db, mmsIds)) {
    partsByMessage.set(mid, parts);
  }
  const timelineKeys = page.flatMap((p) => [
    androidTimelineId(p.source, p.id),
    String(p.id),
  ]);
  const catalogueByMessage = opts.catalogDb
    ? loadCatalogueAttachments(opts.catalogDb, [...new Set(timelineKeys)])
    : new Map<string, PhoneMessageAttachment[]>();

  const messages: PhoneMessage[] = page.map((r) => {
    const mid = androidTimelineId(r.source, r.id);
    let attachments = mergeAttachments(
      partsByMessage.get(r.id) || [],
      catalogueByMessage.get(mid) || catalogueByMessage.get(String(r.id)) || [],
    );
    if (opts.catalogDb) attachments = attachCatalogueFileIds(opts.catalogDb, attachments);
    const handle = r.address || null;
    return {
      id: mid,
      text: (r.text || "").trim() || null,
      dateMs: r.date < 1e12 ? r.date * 1000 : r.date,
      isFromMe: r.type === 2 || r.type === 134, // SMS SENT or MMS MESSAGE_BOX_SENT
      handle,
      partyName: handle ? resolveHandleToContactName(handle, contactNames) || null : null,
      service: r.source === "mms" ? "MMS" : "SMS",
      attachments,
    };
  });

  return {
    messages,
    hasMore,
    hasMoreAfter,
    items: messagesToListItems(messages),
  };
}

function loadAndroidThreadMessages(
  db: Database.Database,
  threadId: number | string,
): AndroidMessageRow[] {
  const rows: AndroidMessageRow[] = [];
  if (tableExists(db, "sms")) {
    try {
      const sms = db
        .prepare(
          `SELECT _id AS id, body AS text, date AS date, type AS type, address AS address
           FROM sms WHERE thread_id = ?`,
        )
        .all(threadId) as Array<{
        id: number;
        text: string | null;
        date: number;
        type: number;
        address: string | null;
      }>;
      for (const r of sms) {
        rows.push({ ...r, source: "sms" });
      }
    } catch {
      /* ignore */
    }
  }
  if (tableExists(db, "pdu")) {
    try {
      const hasAddr = tableExists(db, "addr");
      const pdus = db
        .prepare(
          `SELECT _id AS id, date AS date, msg_box AS type
           FROM pdu WHERE thread_id = ?`,
        )
        .all(threadId) as Array<{ id: number; date: number; type: number }>;
      for (const p of pdus) {
        let address: string | null = null;
        if (hasAddr) {
          const a = db
            .prepare(
              `SELECT address FROM addr WHERE msg_id = ? AND type = 151 LIMIT 1`,
            )
            .get(p.id) as { address?: string } | undefined;
          address = a?.address ?? null;
        }
        const text = loadMmsText(db, p.id);
        rows.push({
          id: p.id,
          text,
          date: p.date < 1e12 ? p.date * 1000 : p.date,
          type: p.type,
          address,
          source: "mms",
        });
      }
    } catch {
      /* ignore */
    }
  }
  rows.sort((a, b) => a.date - b.date || a.id - b.id);
  return rows;
}

function loadMmsText(db: Database.Database, mid: number): string | null {
  if (!tableExists(db, "part")) return null;
  try {
    const parts = db
      .prepare(
        `SELECT text, ct FROM part WHERE mid = ? AND ct LIKE 'text/%' AND text IS NOT NULL`,
      )
      .all(mid) as Array<{ text: string | null; ct: string | null }>;
    const joined = parts
      .map((p) => (p.text || "").trim())
      .filter(Boolean)
      .join("\n");
    return joined || null;
  } catch {
    return null;
  }
}

function listBugleChatMessages(
  db: Database.Database,
  chatId: string,
  opts: ChatPageOpts,
): PhoneChatMessagesResult {
  const limit = pageLimit(opts.limit);
  const chatKey = Number(chatId) || chatId;
  if (!tableExists(db, "messages") || !tableExists(db, "conversations")) {
    return { messages: [], hasMore: false, hasMoreAfter: false, items: [] };
  }

  const hasParts = tableExists(db, "parts");
  const msgCols = tableColumns(db, "messages");
  const textCol = ["text", "message_text", "snippet_text"].find((c) => msgCols.has(c));
  const dateCol = ["received_timestamp", "sent_timestamp", "timestamp", "date"].find((c) =>
    msgCols.has(c),
  );
  const convCol = ["conversation_id", "conversation_id_fk"].find((c) => msgCols.has(c)) || "conversation_id";
  const idCol = msgCols.has("_id") ? "_id" : msgCols.has("message_id") ? "message_id" : null;
  if (!idCol || !dateCol) {
    return { messages: [], hasMore: false, hasMoreAfter: false, items: [] };
  }

  const selfParticipantIds = loadBugleSelfParticipantIds(db);

  const select = `SELECT m.${idCol} AS id,
          ${textCol ? `m.${textCol} AS text` : "NULL AS text"},
          m.${dateCol} AS date,
          m.${convCol} AS conversation_id
          ${msgCols.has("sender_id") ? ", m.sender_id AS sender_id" : ""}
       FROM messages m`;

  let aroundId = opts.aroundId ? Number(opts.aroundId) : null;
  let page: Array<{
    id: number;
    text: string | null;
    date: number;
    conversation_id: number;
    sender_id?: number | null;
  }> = [];
  let hasMore = false;
  let hasMoreAfter = false;

  if (aroundId != null && Number.isFinite(aroundId)) {
    const beforeLimit = Math.ceil(limit / 2);
    const afterLimit = Math.max(limit - beforeLimit, 1);
    const older = db
      .prepare(
        `${select}
         WHERE m.${convCol} = ? AND m.${idCol} < ?
         ORDER BY m.${dateCol} DESC, m.${idCol} DESC LIMIT ?`,
      )
      .all(chatKey, aroundId, beforeLimit + 1) as typeof page;
    hasMore = older.length > beforeLimit;
    const olderPage = (hasMore ? older.slice(0, beforeLimit) : older).reverse();
    const newer = db
      .prepare(
        `${select}
         WHERE m.${convCol} = ? AND m.${idCol} >= ?
         ORDER BY m.${dateCol} ASC, m.${idCol} ASC LIMIT ?`,
      )
      .all(chatKey, aroundId, afterLimit + 1) as typeof page;
    hasMoreAfter = newer.length > afterLimit;
    page = [...olderPage, ...(hasMoreAfter ? newer.slice(0, afterLimit) : newer)];
  } else if (opts.afterId) {
    const after = Number(opts.afterId);
    const rows = db
      .prepare(
        `${select}
         WHERE m.${convCol} = ?
           ${Number.isFinite(after) ? `AND m.${idCol} > ?` : ""}
         ORDER BY m.${dateCol} ASC, m.${idCol} ASC LIMIT ?`,
      )
      .all(
        ...(Number.isFinite(after) ? [chatKey, after, limit + 1] : [chatKey, limit + 1]),
      ) as typeof page;
    hasMoreAfter = rows.length > limit;
    page = hasMoreAfter ? rows.slice(0, limit) : rows;
    hasMore = true;
  } else {
    const before = opts.beforeId ? Number(opts.beforeId) : null;
    const rows = db
      .prepare(
        `${select}
         WHERE m.${convCol} = ?
           ${before != null && Number.isFinite(before) ? `AND m.${idCol} < ?` : ""}
         ORDER BY m.${dateCol} DESC, m.${idCol} DESC LIMIT ?`,
      )
      .all(
        ...(before != null && Number.isFinite(before)
          ? [chatKey, before, limit + 1]
          : [chatKey, limit + 1]),
      ) as typeof page;
    hasMore = rows.length > limit;
    page = (hasMore ? rows.slice(0, limit) : rows).reverse();
  }

  const contactNames =
    opts.backupRoot && opts.mediaRoot
      ? loadContactNameIndex(opts.backupRoot, opts.mediaRoot, opts.decrypt)
      : new Map<string, string>();

  const messages: PhoneMessage[] = page.map((r) => {
    let text = (r.text || "").trim() || null;
    if (!text && hasParts) {
      text = loadBuglePartsText(db, r.id);
    }
    const isFromMe =
      r.sender_id != null ? selfParticipantIds.has(Number(r.sender_id)) : false;
    return {
      id: String(r.id),
      text,
      dateMs: r.date < 1e12 ? r.date * 1000 : r.date,
      isFromMe,
      handle: null,
      partyName: null,
      service: "RCS",
      attachments: hasParts ? loadBuglePartsAttachments(db, r.id) : [],
    };
  });

  void contactNames;
  return {
    messages,
    hasMore,
    hasMoreAfter,
    items: messagesToListItems(messages),
  };
}

function loadBugleSelfParticipantIds(db: Database.Database): Set<number> {
  const out = new Set<number>();
  if (!tableExists(db, "participants")) return out;
  const cols = tableColumns(db, "participants");
  const idCol = cols.has("_id") ? "_id" : cols.has("participant_id") ? "participant_id" : null;
  if (!idCol) return out;
  const selfCol = ["is_self", "self"].find((c) => cols.has(c));
  if (!selfCol) return out;
  try {
    const rows = db
      .prepare(`SELECT ${idCol} AS id FROM participants WHERE ${selfCol} = 1`)
      .all() as Array<{ id: number }>;
    for (const r of rows) out.add(r.id);
  } catch {
    /* ignore */
  }
  return out;
}

function loadBuglePartsText(db: Database.Database, messageId: number): string | null {
  const cols = tableColumns(db, "parts");
  if (!cols.has("text")) return null;
  const msgFk = ["message_id", "messages_id"].find((c) => cols.has(c)) || "message_id";
  const ctCol = ["content_type", "ct"].find((c) => cols.has(c));
  try {
    const rows = db
      .prepare(
        `SELECT text FROM parts WHERE ${msgFk} = ? AND text IS NOT NULL
         ${ctCol ? `AND (${ctCol} IS NULL OR ${ctCol} LIKE 'text/%')` : ""}`,
      )
      .all(messageId) as Array<{ text: string | null }>;
    const joined = rows
      .map((r) => (r.text || "").trim())
      .filter(Boolean)
      .join("\n");
    return joined || null;
  } catch {
    return null;
  }
}

function loadBuglePartsAttachments(
  db: Database.Database,
  messageId: number,
): PhoneMessageAttachment[] {
  const cols = tableColumns(db, "parts");
  const msgFk = ["message_id", "messages_id"].find((c) => cols.has(c)) || "message_id";
  const idCol = cols.has("_id") ? "_id" : null;
  const ctCol = ["content_type", "ct"].find((c) => cols.has(c));
  const nameCol = ["name", "file_name", "content_uri"].find((c) => cols.has(c));
  if (!idCol) return [];
  try {
    const rows = db
      .prepare(
        `SELECT ${idCol} AS id
                ${ctCol ? `, ${ctCol} AS ct` : ""}
                ${nameCol ? `, ${nameCol} AS name` : ""}
         FROM parts WHERE ${msgFk} = ?
         ${ctCol ? `AND (${ctCol} IS NULL OR ${ctCol} NOT LIKE 'text/%')` : ""}`,
      )
      .all(messageId) as Array<{ id: number; ct?: string | null; name?: string | null }>;
    return rows.map((r) => ({
      id: String(r.id),
      fileName: r.name || undefined,
      mimeType: r.ct || null,
      kind: inferAttachmentKind(r.ct || null, r.name || undefined),
    }));
  } catch {
    return [];
  }
}

function messagesToListItems(messages: PhoneMessage[]): PhoneListItem[] {
  return messages.map((m) => ({
    id: m.id,
    title: m.text || (m.attachments.length ? "(attachment)" : "(empty)"),
    subtitle: m.isFromMe ? "You" : m.partyName || m.handle || "Them",
    dateMs: m.dateMs,
  }));
}

function loadIosAttachments(
  db: Database.Database,
  messageIds: number[],
): Map<number, PhoneMessageAttachment[]> {
  const out = new Map<number, PhoneMessageAttachment[]>();
  if (!messageIds.length) return out;
  if (!tableExists(db, "attachment") || !tableExists(db, "message_attachment_join")) return out;
  const hasTransferName = columnExists(db, "attachment", "transfer_name");
  const hasMime = columnExists(db, "attachment", "mime_type");
  const hasUti = columnExists(db, "attachment", "uti");
  const placeholders = messageIds.map(() => "?").join(",");
  let rows: Array<{
    message_id: number;
    attachment_id: number;
    filename: string | null;
    transfer_name?: string | null;
    mime_type?: string | null;
    uti?: string | null;
  }> = [];
  try {
    rows = db
      .prepare(
        `SELECT maj.message_id AS message_id, a.ROWID AS attachment_id,
                a.filename AS filename
                ${hasTransferName ? ", a.transfer_name AS transfer_name" : ""}
                ${hasMime ? ", a.mime_type AS mime_type" : ""}
                ${hasUti ? ", a.uti AS uti" : ""}
         FROM message_attachment_join maj
         JOIN attachment a ON a.ROWID = maj.attachment_id
         WHERE maj.message_id IN (${placeholders})`,
      )
      .all(...messageIds) as typeof rows;
  } catch (err) {
    console.warn(
      "[phoneData] loadIosAttachments failed:",
      err instanceof Error ? err.message : err,
    );
    return out;
  }
  for (const row of rows) {
    const fileName =
      row.transfer_name || (row.filename ? path.basename(row.filename) : undefined);
    const mimeType = row.mime_type || utiToMime(row.uti) || null;
    const att: PhoneMessageAttachment = {
      id: String(row.attachment_id),
      fileName,
      mimeType,
      kind: inferAttachmentKind(mimeType, fileName),
    };
    const list = out.get(row.message_id) || [];
    list.push(att);
    out.set(row.message_id, list);
  }
  return out;
}

function utiToMime(uti?: string | null): string | null {
  if (!uti) return null;
  const u = uti.toLowerCase();
  if (u.includes("jpeg") || u.includes("public.jpeg")) return "image/jpeg";
  if (u.includes("png")) return "image/png";
  if (u.includes("gif")) return "image/gif";
  if (u.includes("heic") || u.includes("heif")) return "image/heic";
  if (u.includes("mpeg-4") || u.includes("movie") || u.includes("quicktime")) return "video/mp4";
  if (u.includes("mpeg-4-audio") || u.includes("audio")) return "audio/mp4";
  return null;
}

function loadAndroidParts(
  db: Database.Database,
  messageIds: number[],
): Map<number, PhoneMessageAttachment[]> {
  const out = new Map<number, PhoneMessageAttachment[]>();
  if (!messageIds.length || !tableExists(db, "part")) return out;
  const placeholders = messageIds.map(() => "?").join(",");
  let rows: Array<{
    mid: number;
    _id: number;
    ct: string | null;
    name: string | null;
    cl: string | null;
  }> = [];
  try {
    rows = db
      .prepare(
        `SELECT mid, _id, ct, name, cl FROM part
         WHERE mid IN (${placeholders}) AND (ct IS NULL OR ct NOT LIKE 'text/%')`,
      )
      .all(...messageIds) as typeof rows;
  } catch {
    return out;
  }
  for (const row of rows) {
    const fileName = row.name || row.cl || undefined;
    const att: PhoneMessageAttachment = {
      id: String(row._id),
      fileName,
      mimeType: row.ct,
      kind: inferAttachmentKind(row.ct, fileName),
    };
    const list = out.get(row.mid) || [];
    list.push(att);
    out.set(row.mid, list);
  }
  return out;
}

function loadCatalogueAttachments(
  catalogDb: CatalogDb,
  messageIds: string[],
): Map<string, PhoneMessageAttachment[]> {
  const out = new Map<string, PhoneMessageAttachment[]>();
  if (!messageIds.length) return out;
  const placeholders = messageIds.map(() => "?").join(",");
  const rows = catalogDb
    .prepare(
      `SELECT id, kind, name, extension, origin_path, message_id
       FROM file
       WHERE backup_source = 'messages'
         AND message_id IN (${placeholders})`,
    )
    .all(...messageIds) as Array<{
    id: string;
    kind: string | null;
    name: string | null;
    extension: string | null;
    origin_path: string | null;
    message_id: string | null;
  }>;
  for (const row of rows) {
    if (!row.message_id) continue;
    const att: PhoneMessageAttachment = {
      id: row.id,
      fileId: row.id,
      fileName: row.name || (row.origin_path ? path.basename(row.origin_path) : undefined),
      mimeType: null,
      kind: mapCatalogueKind(row.kind),
    };
    const list = out.get(row.message_id) || [];
    list.push(att);
    out.set(row.message_id, list);
  }
  return out;
}

function attachCatalogueFileIds(
  catalogDb: CatalogDb,
  attachments: PhoneMessageAttachment[],
): PhoneMessageAttachment[] {
  return attachments.map((att) => {
    if (att.fileId || !att.fileName) return att;
    const row = catalogDb
      .prepare(
        `SELECT id, kind FROM file
         WHERE backup_source = 'messages'
           AND (lower(name) = lower(?) OR origin_path LIKE '%' || ?)
         LIMIT 1`,
      )
      .get(att.fileName, att.fileName) as { id: string; kind: string | null } | undefined;
    if (!row) return att;
    return {
      ...att,
      fileId: row.id,
      kind: att.kind === "other" ? mapCatalogueKind(row.kind) : att.kind,
    };
  });
}

function mergeAttachments(
  a: PhoneMessageAttachment[],
  b: PhoneMessageAttachment[],
): PhoneMessageAttachment[] {
  const byName = new Map<string, PhoneMessageAttachment>();
  const out: PhoneMessageAttachment[] = [];
  for (const att of [...a, ...b]) {
    const key = (att.fileName || att.id).toLowerCase();
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, att);
      out.push(att);
      continue;
    }
    if (!existing.fileId && att.fileId) {
      const idx = out.indexOf(existing);
      const merged = {
        ...existing,
        fileId: att.fileId,
        kind: existing.kind === "other" ? att.kind : existing.kind,
      };
      byName.set(key, merged);
      if (idx >= 0) out[idx] = merged;
    }
  }
  return dedupeAttachments(out);
}

function dedupeAttachments(list: PhoneMessageAttachment[]): PhoneMessageAttachment[] {
  const seen = new Set<string>();
  const out: PhoneMessageAttachment[] = [];
  for (const att of list) {
    const key = `${att.fileId || ""}|${(att.fileName || "").toLowerCase()}|${att.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(att);
  }
  return out;
}

function inferAttachmentKind(
  mimeType?: string | null,
  fileName?: string,
): "image" | "video" | "audio" | "other" {
  const mime = (mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  const ext = (fileName || "").split(".").pop()?.toLowerCase() || "";
  if (["jpg", "jpeg", "png", "gif", "heic", "heif", "webp", "avif", "bmp"].includes(ext))
    return "image";
  if (["mp4", "mov", "m4v", "webm", "mkv", "3gp", "ts", "avi"].includes(ext)) return "video";
  if (["m4a", "mp3", "aac", "caf", "wav", "amr", "ogg", "flac"].includes(ext)) return "audio";
  return "other";
}

function mapCatalogueKind(
  kind: string | null,
): "image" | "video" | "audio" | "other" {
  if (kind === "image" || kind === "video" || kind === "audio") return kind;
  return "other";
}

function columnExists(db: Database.Database, table: string, column: string): boolean {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === column);
  } catch {
    return false;
  }
}

function tableColumns(db: Database.Database, table: string): Set<string> {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return new Set(cols.map((c) => c.name));
  } catch {
    return new Set();
  }
}

export function listAppChats(
  app: string,
  opts: {
    backupRoot: string;
    mediaRoot: string;
    decrypt?: IosDecryptContext | null;
    dataDir?: string;
    catalogId?: string;
    appKey?: string | null;
    catalogDb?: CatalogDb;
  },
): PhoneListItem[] {
  return listRegisteredAppChats(app as AppMessengerId, {
    backupRoot: opts.backupRoot,
    mediaRoot: opts.mediaRoot,
    decrypt: opts.decrypt,
    dataDir: opts.dataDir,
    catalogId: opts.catalogId,
    appKey: opts.appKey,
    catalogDb: opts.catalogDb,
  });
}

export function listAppFiles(
  appId: string,
  opts: { backupRoot: string; mediaRoot: string; subpath?: string; decrypt?: IosDecryptContext | null },
): PhoneListItem[] {
  const registered = listRegisteredAppFiles(
    appId,
    {
      backupRoot: opts.backupRoot,
      mediaRoot: opts.mediaRoot,
      decrypt: opts.decrypt,
    },
    opts.subpath,
  );
  if (registered.length) return registered;
  const base = path.join(opts.mediaRoot, "apps", appId);
  const dir = opts.subpath ? path.join(base, opts.subpath) : base;
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).slice(0, 500).map((ent) => ({
      id: path.join(opts.subpath || "", ent.name).replace(/\\/g, "/"),
      title: ent.name,
      subtitle: ent.isDirectory() ? "folder" : "file",
    }));
  } catch {
    return [];
  }
}

export function resolveAppFilePath(
  appId: string,
  filePath: string,
  opts: { mediaRoot: string },
): string | null {
  const abs = path.resolve(path.join(opts.mediaRoot, "apps", appId, filePath));
  const root = path.resolve(path.join(opts.mediaRoot, "apps", appId));
  if (!abs.startsWith(root)) return null;
  return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null;
}

/**
 * Messages category: native SMS/iMessage/Bugle chats, plus entries for
 * catalogue message attachments and detected messenger apps (forensic UX).
 * The chip count is attachment files; without these entries the list looked empty.
 */
function listMessagesCategory(opts: PhoneDataOpts): PhoneListItem[] {
  const items: PhoneListItem[] = [];
  let mediaCount = 0;
  if (opts.catalogDb) {
    try {
      mediaCount = (
        opts.catalogDb
          .prepare(
            `SELECT COUNT(*) AS c FROM file WHERE missing = 0 AND backup_source = 'messages'`,
          )
          .get() as { c: number }
      ).c;
    } catch {
      mediaCount = 0;
    }
  }
  if (mediaCount > 0) {
    items.push({
      id: "__attachments__",
      title: "Message attachments",
      subtitle: `${mediaCount} file${mediaCount === 1 ? "" : "s"} in library`,
      extra: { mediaCount },
    });
  }

  const apps = detectRegisteredApps({
    backupRoot: opts.backupRoot,
    mediaRoot: opts.mediaRoot,
    decrypt: opts.decrypt,
    catalogDb: opts.catalogDb,
  }).filter(
    (a) =>
      a.subtitle === "chats" ||
      a.subtitle === "locked" ||
      a.id === "whatsapp" ||
      a.id === "telegram" ||
      a.id === "skype" ||
      a.id === "signal" ||
      a.id === "hangouts",
  );
  for (const app of apps) {
    items.push({
      id: `__app__:${app.id}`,
      title: app.title,
      subtitle: app.subtitle === "locked" ? "locked — open to unlock" : "Open chats",
      extra: app.extra,
    });
  }

  items.push(...listChats(opts));
  return filterSearch(items, opts.search);
}

function listChats(opts: PhoneDataOpts): PhoneListItem[] {
  const resolved = resolveMessagingDb(opts);
  if (!resolved) return [];
  const db = openReadonly(resolved.path);
  if (!db) return [];
  try {
    const names = loadContactNameIndex(opts.backupRoot, opts.mediaRoot, opts.decrypt);
    if (resolved.kind === "bugle" || (tableExists(db, "conversations") && tableExists(db, "messages"))) {
      return listBugleChats(db, names, opts.search);
    }
    if (isIosMessagingSchema(db)) {
      if (iosUsesMadridSchema(db)) {
        return listMadridChats(db, names, opts.search);
      }
      if (iosUsesChatTable(db)) {
        const address = iosChatAddressExpr(db);
        const preview = iosChatPreviewExpr(db);
        const order = iosChatOrderExpr(db);
        const rows = db
          .prepare(
            `SELECT c.ROWID AS id,
                    ${address} AS address,
                    ${preview} AS preview
             FROM chat c
             ${order}
             LIMIT 500`,
          )
          .all() as Array<{ id: number; address: string | null; preview: string | null }>;
        return filterSearch(
          rows.map((r) => {
            const address = r.address || "";
            const contactName = resolveHandleToContactName(address, names);
            return {
              id: String(r.id),
              title: contactName || address || `Chat ${r.id}`,
              subtitle: contactName
                ? [address, r.preview].filter(Boolean).join(" · ") || undefined
                : r.preview || undefined,
            };
          }),
          opts.search,
        );
      }
      const rows = db
        .prepare(
          `SELECT h.ROWID AS id, h.id AS address,
                  (SELECT text FROM message WHERE handle_id = h.ROWID ORDER BY date DESC LIMIT 1) AS preview
           FROM handle h LIMIT 500`,
        )
        .all() as Array<{ id: number; address: string; preview: string | null }>;
      return filterSearch(
        rows.map((r) => {
          const address = r.address || "";
          const contactName = resolveHandleToContactName(address, names);
          return {
            id: String(r.id),
            title: contactName || address || `Chat ${r.id}`,
            subtitle: contactName
              ? [address, r.preview].filter(Boolean).join(" · ") || undefined
              : r.preview || undefined,
          };
        }),
        opts.search,
      );
    }
    if (tableExists(db, "threads")) {
      const rows = db
        .prepare(`SELECT _id AS id, recipient_ids AS title FROM threads LIMIT 500`)
        .all() as Array<{ id: number; title: string }>;
      return filterSearch(
        rows.map((r) => {
          const raw = r.title || `Thread ${r.id}`;
          const contactName = resolveHandleToContactName(raw, names);
          return {
            id: String(r.id),
            title: contactName || raw,
            subtitle: contactName && contactName !== raw ? raw : undefined,
          };
        }),
        opts.search,
      );
    }
  } catch (err) {
    console.warn("[phoneData] listChats failed:", err instanceof Error ? err.message : err);
    return [];
  } finally {
    db.close();
  }
  return [];
}

/** Older iOS chat tables have chat_identifier / room_name and no display_name. */
function iosChatAddressExpr(db: Database.Database): string {
  const cols = tableColumns(db, "chat");
  const parts: string[] = [];
  if (cols.has("display_name")) parts.push(`NULLIF(c.display_name, '')`);
  if (tableExists(db, "chat_handle_join") && tableExists(db, "handle")) {
    parts.push(
      `(SELECT group_concat(h.id, ', ') FROM handle h
        JOIN chat_handle_join chj ON chj.handle_id = h.ROWID
        WHERE chj.chat_id = c.ROWID)`,
    );
  }
  if (cols.has("chat_identifier")) parts.push(`NULLIF(c.chat_identifier, '')`);
  if (cols.has("room_name")) parts.push(`NULLIF(c.room_name, '')`);
  if (!parts.length) return "NULL";
  return `COALESCE(${parts.join(", ")})`;
}

function iosChatPreviewExpr(db: Database.Database): string {
  if (!tableExists(db, "message") || !columnExists(db, "message", "text")) return "NULL";
  const order = columnExists(db, "message", "date") ? "ORDER BY m.date DESC" : "";
  return `(SELECT m.text FROM message m
           JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
           WHERE cmj.chat_id = c.ROWID ${order} LIMIT 1)`;
}

function iosChatOrderExpr(db: Database.Database): string {
  if (!tableExists(db, "message") || !columnExists(db, "message", "date")) return "";
  return `ORDER BY (SELECT m.date FROM message m
            JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
            WHERE cmj.chat_id = c.ROWID
            ORDER BY m.date DESC LIMIT 1) DESC`;
}

function listBugleChats(
  db: Database.Database,
  names: Map<string, string>,
  search?: string,
): PhoneListItem[] {
  const cols = tableColumns(db, "conversations");
  const idCol = cols.has("_id") ? "_id" : cols.has("conversation_id") ? "conversation_id" : null;
  if (!idCol) return [];
  const nameCol = ["name", "display_name", "subject", "snippet_text"].find((c) => cols.has(c));
  try {
    const rows = db
      .prepare(
        `SELECT ${idCol} AS id ${nameCol ? `, ${nameCol} AS title` : ", NULL AS title"}
         FROM conversations LIMIT 500`,
      )
      .all() as Array<{ id: number; title: string | null }>;
    return filterSearch(
      rows.map((r) => {
        const raw = r.title || `Conversation ${r.id}`;
        const contactName = resolveHandleToContactName(raw, names);
        return {
          id: String(r.id),
          title: contactName || raw,
          subtitle: contactName && contactName !== raw ? raw : undefined,
        };
      }),
      search,
    );
  } catch {
    return [];
  }
}

function resolveContactsDb(opts: PhoneDataOpts): string | null {
  return (
    resolveIosDb(
      opts.backupRoot,
      ["%/AddressBook.sqlitedb", "%Library/AddressBook/AddressBook.sqlitedb"],
      opts.decrypt,
    ) || findUnder(opts.mediaRoot, ["contacts2.db", "contacts.db", "AddressBook.sqlitedb"])
  );
}

function listContacts(opts: PhoneDataOpts): PhoneListItem[] {
  const dbPath = resolveContactsDb(opts);
  if (!dbPath) return takeoutVcardContacts(opts.backupRoot, opts.search);
  const db = openReadonly(dbPath);
  if (!db) return takeoutVcardContacts(opts.backupRoot, opts.search);
  try {
    if (tableExists(db, "ABPerson")) {
      const rows = db
        .prepare(
          `SELECT ROWID AS id, First AS first, Last AS last FROM ABPerson LIMIT 1000`,
        )
        .all() as Array<{ id: number; first: string | null; last: string | null }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: [r.first, r.last].filter(Boolean).join(" ") || `Contact ${r.id}`,
        })),
        opts.search,
      );
    }
    if (tableExists(db, "ZABCDRECORD")) {
      const rows = db
        .prepare(
          `SELECT Z_PK AS id,
                  TRIM(COALESCE(ZFIRSTNAME, '') || ' ' || COALESCE(ZLASTNAME, '')) AS name
           FROM ZABCDRECORD LIMIT 1000`,
        )
        .all() as Array<{ id: number; name: string | null }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: (r.name || "").trim() || `Contact ${r.id}`,
        })),
        opts.search,
      );
    }
    if (tableExists(db, "contacts")) {
      const rows = db
        .prepare(`SELECT _id AS id, display_name AS name FROM contacts LIMIT 1000`)
        .all() as Array<{ id: number; name: string | null }>;
      return filterSearch(
        rows.map((r) => ({ id: String(r.id), title: r.name || `Contact ${r.id}` })),
        opts.search,
      );
    }
  } catch {
    /* fall through to takeout */
  } finally {
    db.close();
  }
  return takeoutVcardContacts(opts.backupRoot, opts.search);
}

/**
 * Full contact card: Address Book fields, chats that share phone/email handles,
 * and message attachments from those chats.
 */
export function getPhoneContact(
  contactId: string,
  opts: PhoneDataOpts,
): PhoneContactDetail | null {
  if (encryptedIosNeedsUnlock(opts.backupRoot, opts.decrypt?.password)) return null;

  const profile = loadContactProfile(contactId, opts);
  if (!profile) return null;

  const handleKeys = contactHandleKeys(profile.phones, profile.emails);
  const handleByChat = handleKeys.size > 0 ? loadChatHandleMap(opts) : new Map<string, string[]>();
  const chats =
    handleKeys.size > 0
      ? listChats(opts).filter((chat) => {
          const handles = handleByChat.get(chat.id) || [];
          return chatMatchesHandleKeys(chat, handleKeys, handles);
        })
      : [];

  const media: PhoneContactMediaItem[] = [];
  for (const chat of chats) {
    if (media.length >= CONTACT_MEDIA_CAP) break;
    const items = listChatMedia(chat.id, {
      backupRoot: opts.backupRoot,
      mediaRoot: opts.mediaRoot,
      catalogDb: opts.catalogDb,
      decrypt: opts.decrypt,
    }).items;
    for (const item of items) {
      media.push({ ...item, chatId: chat.id });
      if (media.length >= CONTACT_MEDIA_CAP) break;
    }
  }
  media.sort((a, b) => (b.dateMs ?? 0) - (a.dateMs ?? 0));

  return {
    id: profile.id,
    displayName: profile.displayName,
    fields: profile.fields,
    phones: profile.phones,
    emails: profile.emails,
    chats,
    media,
  };
}

/**
 * Full note body with Apple Notes protobuf markup rendered to HTML when present.
 */
export function getPhoneNote(noteId: string, opts: PhoneDataOpts): PhoneNoteDetail | null {
  if (encryptedIosNeedsUnlock(opts.backupRoot, opts.decrypt?.password)) return null;

  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/NoteStore.sqlite", "%/notes.sqlite"], opts.decrypt) ||
    findUnder(opts.mediaRoot, ["NoteStore.sqlite", "notes.db", "notes.sqlite"]);
  if (dbPath) {
    const db = openReadonly(dbPath);
    if (db) {
      try {
        const modern = loadModernNoteDetail(db, noteId);
        if (modern) return modern;
        const legacy = loadLegacyNoteDetail(db, noteId);
        if (legacy) return legacy;
      } catch (err) {
        console.warn("[phoneData] getPhoneNote failed:", err instanceof Error ? err.message : err);
      } finally {
        db.close();
      }
    }
  }
  return loadTakeoutNoteDetail(opts.backupRoot, noteId);
}

/**
 * Calendar event fields: time range, location, notes, calendar name.
 */
export function getPhoneCalendarEvent(
  eventId: string,
  opts: PhoneDataOpts,
): PhoneCalendarDetail | null {
  if (encryptedIosNeedsUnlock(opts.backupRoot, opts.decrypt?.password)) return null;

  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/Calendar.sqlitedb"], opts.decrypt) ||
    findUnder(opts.mediaRoot, ["calendar.db", "Calendar.sqlitedb"]);
  if (!dbPath) return null;
  const db = openReadonly(dbPath);
  if (!db) return null;
  try {
    if (tableExists(db, "CalendarItem")) {
      const detail = loadIosCalendarItemDetail(db, eventId);
      if (detail) return detail;
    }
    if (tableExists(db, "ZCALENDARITEM")) {
      const detail = loadZCalendarItemDetail(db, eventId);
      if (detail) return detail;
    }
    if (tableExists(db, "Events")) {
      const detail = loadAndroidEventDetail(db, eventId);
      if (detail) return detail;
    }
  } catch (err) {
    console.warn(
      "[phoneData] getPhoneCalendarEvent failed:",
      err instanceof Error ? err.message : err,
    );
  } finally {
    db.close();
  }
  return null;
}

type ContactProfile = {
  id: string;
  displayName: string;
  fields: PhoneContactField[];
  phones: PhoneContactField[];
  emails: PhoneContactField[];
};

function loadContactProfile(contactId: string, opts: PhoneDataOpts): ContactProfile | null {
  const dbPath = resolveContactsDb(opts);
  if (!dbPath) return null;
  const db = openReadonly(dbPath);
  if (!db) return null;
  try {
    if (tableExists(db, "ABPerson")) return loadAbPersonProfile(db, contactId);
    if (tableExists(db, "ZABCDRECORD")) return loadZabcdProfile(db, contactId);
    if (tableExists(db, "contacts")) return loadAndroidContactProfile(db, contactId);
  } catch (err) {
    console.warn("[phoneData] loadContactProfile failed:", err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return null;
}

function loadAbPersonProfile(db: Database.Database, contactId: string): ContactProfile | null {
  const cols = tableColumns(db, "ABPerson");
  const selectCols = ["ROWID AS id"];
  const pushCol = (name: string, alias: string) => {
    if (cols.has(name)) selectCols.push(`${name} AS ${alias}`);
  };
  pushCol("First", "first");
  pushCol("Middle", "middle");
  pushCol("Last", "last");
  pushCol("Organization", "organization");
  pushCol("Nickname", "nickname");
  pushCol("Note", "note");
  const row = db.prepare(`SELECT ${selectCols.join(", ")} FROM ABPerson WHERE ROWID = ?`).get(contactId) as
    | {
        id: number;
        first?: string | null;
        middle?: string | null;
        last?: string | null;
        organization?: string | null;
        nickname?: string | null;
        note?: string | null;
      }
    | undefined;
  if (!row) return null;

  const displayName =
    [row.first, row.middle, row.last].filter(Boolean).join(" ").trim() ||
    row.nickname ||
    row.organization ||
    `Contact ${row.id}`;
  const fields: PhoneContactField[] = [];
  pushField(fields, "Nickname", row.nickname);
  pushField(fields, "Organization", row.organization);
  pushField(fields, "Note", row.note);

  const phones: PhoneContactField[] = [];
  const emails: PhoneContactField[] = [];
  if (tableExists(db, "ABMultiValue")) {
    const hasLabel = columnExists(db, "ABMultiValue", "label");
    const hasLabelTable = tableExists(db, "ABMultiValueLabel");
    const multi = db
      .prepare(
        hasLabel && hasLabelTable
          ? `SELECT m.value AS value, m.property AS property, l.value AS label
             FROM ABMultiValue m
             LEFT JOIN ABMultiValueLabel l ON l.ROWID = m.label
             WHERE m.record_id = ? AND m.property IN (3, 4)
               AND m.value IS NOT NULL AND TRIM(m.value) != ''`
          : `SELECT value, property${hasLabel ? ", label" : ", NULL AS label"}
             FROM ABMultiValue
             WHERE record_id = ? AND property IN (3, 4)
               AND value IS NOT NULL AND TRIM(value) != ''`,
      )
      .all(contactId) as Array<{ value: string; property: number; label: unknown }>;
    for (const m of multi) {
      const label = abMultiValueLabel(m.label) || (m.property === 4 ? "Email" : "Phone");
      if (m.property === 4) emails.push({ label, value: m.value });
      else phones.push({ label, value: m.value });
    }
  }
  return { id: String(row.id), displayName, fields, phones, emails };
}

function abMultiValueLabel(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  // Labels often look like `_$!<Mobile>!$_`
  const m = /_\$!<([^>]+)>!\$_/.exec(trimmed);
  return m?.[1] || trimmed;
}

function loadZabcdProfile(db: Database.Database, contactId: string): ContactProfile | null {
  const cols = tableColumns(db, "ZABCDRECORD");
  const selectCols = ["Z_PK AS id"];
  const pushCol = (name: string, alias: string) => {
    if (cols.has(name)) selectCols.push(`${name} AS ${alias}`);
  };
  pushCol("ZFIRSTNAME", "first");
  pushCol("ZMIDDLENAME", "middle");
  pushCol("ZLASTNAME", "last");
  pushCol("ZNICKNAME", "nickname");
  pushCol("ZORGANIZATION", "organization");
  pushCol("ZJOBTITLE", "jobTitle");
  const row = db
    .prepare(`SELECT ${selectCols.join(", ")} FROM ZABCDRECORD WHERE Z_PK = ?`)
    .get(contactId) as
    | {
        id: number;
        first?: string | null;
        middle?: string | null;
        last?: string | null;
        nickname?: string | null;
        organization?: string | null;
        jobTitle?: string | null;
      }
    | undefined;
  if (!row) return null;

  const displayName =
    [row.first, row.middle, row.last].filter(Boolean).join(" ").trim() ||
    row.nickname ||
    row.organization ||
    `Contact ${row.id}`;
  const fields: PhoneContactField[] = [];
  pushField(fields, "Nickname", row.nickname);
  pushField(fields, "Organization", row.organization);
  pushField(fields, "Job title", row.jobTitle);

  const phones: PhoneContactField[] = [];
  if (tableExists(db, "ZABCDPHONENUMBER")) {
    const phoneCols = tableColumns(db, "ZABCDPHONENUMBER");
    const labelCol = phoneCols.has("ZLABEL") ? "ZLABEL" : null;
    const rows = db
      .prepare(
        `SELECT ZFULLNUMBER AS value${labelCol ? `, ${labelCol} AS label` : ", NULL AS label"}
         FROM ZABCDPHONENUMBER WHERE ZOWNER = ? AND ZFULLNUMBER IS NOT NULL`,
      )
      .all(contactId) as Array<{ value: string; label: string | null }>;
    for (const p of rows) {
      if (!p.value?.trim()) continue;
      phones.push({ label: abMultiValueLabel(p.label) || "Phone", value: p.value.trim() });
    }
  }

  const emails: PhoneContactField[] = [];
  if (tableExists(db, "ZABCDEMAILADDRESS")) {
    const emailCols = tableColumns(db, "ZABCDEMAILADDRESS");
    const labelCol = emailCols.has("ZLABEL") ? "ZLABEL" : null;
    const rows = db
      .prepare(
        `SELECT ZADDRESS AS value${labelCol ? `, ${labelCol} AS label` : ", NULL AS label"}
         FROM ZABCDEMAILADDRESS WHERE ZOWNER = ? AND ZADDRESS IS NOT NULL`,
      )
      .all(contactId) as Array<{ value: string; label: string | null }>;
    for (const e of rows) {
      if (!e.value?.trim()) continue;
      emails.push({ label: abMultiValueLabel(e.label) || "Email", value: e.value.trim() });
    }
  }

  if (tableExists(db, "ZABCDPOSTALADDRESS")) {
    const postalCols = tableColumns(db, "ZABCDPOSTALADDRESS");
    const street = postalCols.has("ZSTREET") ? "ZSTREET" : null;
    const city = postalCols.has("ZCITY") ? "ZCITY" : null;
    const state = postalCols.has("ZSTATE") ? "ZSTATE" : null;
    const zip = postalCols.has("ZZIPCODE")
      ? "ZZIPCODE"
      : postalCols.has("ZPOSTALCODE")
        ? "ZPOSTALCODE"
        : null;
    if (street || city || state || zip) {
      const rows = db
        .prepare(
          `SELECT ${street ? `${street} AS street` : "NULL AS street"},
                  ${city ? `${city} AS city` : "NULL AS city"},
                  ${state ? `${state} AS state` : "NULL AS state"},
                  ${zip ? `${zip} AS zip` : "NULL AS zip"}
           FROM ZABCDPOSTALADDRESS WHERE ZOWNER = ?`,
        )
        .all(contactId) as Array<{
        street: string | null;
        city: string | null;
        state: string | null;
        zip: string | null;
      }>;
      for (const a of rows) {
        const value = [a.street, [a.city, a.state].filter(Boolean).join(", "), a.zip]
          .filter(Boolean)
          .join("\n")
          .trim();
        pushField(fields, "Address", value);
      }
    }
  }

  return { id: String(row.id), displayName, fields, phones, emails };
}

function loadAndroidContactProfile(db: Database.Database, contactId: string): ContactProfile | null {
  const row = db
    .prepare(`SELECT _id AS id, display_name AS name FROM contacts WHERE _id = ?`)
    .get(contactId) as { id: number; name: string | null } | undefined;
  if (!row) return null;

  const displayName = (row.name || "").trim() || `Contact ${row.id}`;
  const fields: PhoneContactField[] = [];
  const phones: PhoneContactField[] = [];
  const emails: PhoneContactField[] = [];

  if (tableExists(db, "data") && tableExists(db, "raw_contacts")) {
    const rows = db
      .prepare(
        `SELECT d.data1 AS value, d.data2 AS label, d.mimetype AS mime
         FROM raw_contacts rc
         JOIN data d ON d.raw_contact_id = rc._id
         WHERE rc.contact_id = ? AND d.data1 IS NOT NULL AND TRIM(d.data1) != ''`,
      )
      .all(contactId) as Array<{ value: string; label: string | null; mime: string }>;
    for (const r of rows) {
      const mime = r.mime || "";
      if (mime.includes("phone")) {
        phones.push({ label: String(r.label || "Phone"), value: r.value });
      } else if (mime.includes("email")) {
        emails.push({ label: String(r.label || "Email"), value: r.value });
      } else if (mime.includes("organization")) {
        pushField(fields, "Organization", r.value);
      } else if (mime.includes("nickname")) {
        pushField(fields, "Nickname", r.value);
      } else if (mime.includes("note")) {
        pushField(fields, "Note", r.value);
      } else if (mime.includes("postal")) {
        pushField(fields, "Address", r.value);
      }
    }
  }

  return { id: String(row.id), displayName, fields, phones, emails };
}

function pushField(fields: PhoneContactField[], label: string, value?: string | null): void {
  const trimmed = (value || "").trim();
  if (!trimmed) return;
  fields.push({ label, value: trimmed });
}

function contactHandleKeys(phones: PhoneContactField[], emails: PhoneContactField[]): Set<string> {
  const keys = new Set<string>();
  for (const phone of phones) {
    for (const key of phoneLookupKeys(phone.value)) keys.add(key);
  }
  for (const email of emails) {
    const key = email.value.trim().toLowerCase();
    if (key) keys.add(key);
  }
  return keys;
}

function chatMatchesHandleKeys(
  chat: PhoneListItem,
  handleKeys: Set<string>,
  handles: string[],
): boolean {
  const candidates = [
    ...handles,
    chat.title,
    chat.subtitle,
    typeof chat.extra?.address === "string" ? chat.extra.address : null,
    typeof chat.extra?.handles === "string" ? chat.extra.handles : null,
  ].filter(Boolean) as string[];

  for (const candidate of candidates) {
    for (const part of candidate.split(/[·,;|/]/).map((p) => p.trim()).filter(Boolean)) {
      if (part.includes("@")) {
        if (handleKeys.has(part.toLowerCase())) return true;
        continue;
      }
      for (const key of phoneLookupKeys(part)) {
        if (handleKeys.has(key)) return true;
      }
    }
  }
  return false;
}

function loadChatHandleMap(opts: PhoneDataOpts): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const resolved = resolveMessagingDb(opts);
  if (!resolved) return out;
  const db = openReadonly(resolved.path);
  if (!db) return out;
  try {
    if (isIosMessagingSchema(db)) {
      if (iosUsesMadridSchema(db)) {
        return loadMadridChatHandleMap(db);
      }
      if (iosUsesChatTable(db) && tableExists(db, "chat_handle_join")) {
        const rows = db
          .prepare(
            `SELECT chj.chat_id AS chatId, h.id AS handle
             FROM chat_handle_join chj
             JOIN handle h ON h.ROWID = chj.handle_id`,
          )
          .all() as Array<{ chatId: number; handle: string | null }>;
        for (const row of rows) {
          if (!row.handle) continue;
          const id = String(row.chatId);
          const list = out.get(id) || [];
          list.push(row.handle);
          out.set(id, list);
        }
        if (columnExists(db, "chat", "chat_identifier")) {
          const chats = db
            .prepare(`SELECT ROWID AS id, chat_identifier AS ident FROM chat`)
            .all() as Array<{ id: number; ident: string | null }>;
          for (const chat of chats) {
            if (!chat.ident) continue;
            const id = String(chat.id);
            const list = out.get(id) || [];
            list.push(chat.ident);
            out.set(id, list);
          }
        }
        return out;
      }
      const handles = db
        .prepare(`SELECT ROWID AS id, id AS handle FROM handle`)
        .all() as Array<{ id: number; handle: string | null }>;
      for (const h of handles) {
        if (h.handle) out.set(String(h.id), [h.handle]);
      }
      return out;
    }
    if (tableExists(db, "threads")) {
      const rows = db
        .prepare(`SELECT _id AS id, recipient_ids AS recipients FROM threads`)
        .all() as Array<{ id: number; recipients: string | null }>;
      for (const row of rows) {
        if (row.recipients) out.set(String(row.id), [row.recipients]);
      }
    }
  } catch (err) {
    console.warn(
      "[phoneData] loadChatHandleMap failed:",
      err instanceof Error ? err.message : err,
    );
  } finally {
    db.close();
  }
  return out;
}

function listCalendar(opts: PhoneDataOpts): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/Calendar.sqlitedb"], opts.decrypt) ||
    findUnder(opts.mediaRoot, ["calendar.db", "Calendar.sqlitedb"]);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    if (tableExists(db, "CalendarItem")) {
      const cols = tableColumns(db, "CalendarItem");
      const locCol = cols.has("location") ? ", location AS location" : ", NULL AS location";
      const rows = db
        .prepare(
          `SELECT ROWID AS id, summary AS title, start_date AS start${locCol}
           FROM CalendarItem LIMIT 500`,
        )
        .all() as Array<{
        id: number;
        title: string | null;
        start: number | null;
        location: string | null;
      }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: r.title || `Event ${r.id}`,
          subtitle: r.location || undefined,
          dateMs: r.start != null ? iosDate(r.start) : null,
        })),
        opts.search,
      );
    }
    if (tableExists(db, "ZCALENDARITEM")) {
      const cols = tableColumns(db, "ZCALENDARITEM");
      const titleCol = cols.has("ZTITLE") ? "ZTITLE" : cols.has("ZTITLE1") ? "ZTITLE1" : null;
      const startCol = cols.has("ZSTARTDATE") ? "ZSTARTDATE" : null;
      const locCol = cols.has("ZLOCATION") ? "ZLOCATION" : null;
      if (titleCol) {
        const rows = db
          .prepare(
            `SELECT Z_PK AS id, ${titleCol} AS title
                    ${startCol ? `, ${startCol} AS start` : ", NULL AS start"}
                    ${locCol ? `, ${locCol} AS location` : ", NULL AS location"}
             FROM ZCALENDARITEM WHERE ${titleCol} IS NOT NULL LIMIT 500`,
          )
          .all() as Array<{
          id: number;
          title: string | null;
          start: number | null;
          location: string | null;
        }>;
        return filterSearch(
          rows.map((r) => ({
            id: String(r.id),
            title: r.title || `Event ${r.id}`,
            subtitle: r.location || undefined,
            dateMs: r.start != null ? iosDate(r.start) : null,
          })),
          opts.search,
        );
      }
    }
    if (tableExists(db, "Events")) {
      const cols = tableColumns(db, "Events");
      const locCol = cols.has("eventLocation")
        ? ", eventLocation AS location"
        : cols.has("event_location")
          ? ", event_location AS location"
          : ", NULL AS location";
      const rows = db
        .prepare(
          `SELECT _id AS id, title AS title, dtstart AS start${locCol} FROM Events LIMIT 500`,
        )
        .all() as Array<{
        id: number;
        title: string | null;
        start: number | null;
        location: string | null;
      }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: r.title || `Event ${r.id}`,
          subtitle: r.location || undefined,
          dateMs: r.start != null ? (r.start < 1e12 ? r.start * 1000 : r.start) : null,
        })),
        opts.search,
      );
    }
  } catch {
    return [];
  } finally {
    db.close();
  }
  return [];
}

function listNotes(opts: PhoneDataOpts): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/NoteStore.sqlite", "%/notes.sqlite"], opts.decrypt) ||
    findUnder(opts.mediaRoot, ["NoteStore.sqlite", "notes.db", "notes.sqlite"]);
  if (!dbPath) return takeoutNotes(opts.backupRoot, opts.search);
  const db = openReadonly(dbPath);
  if (!db) return takeoutNotes(opts.backupRoot, opts.search);
  try {
    if (tableExists(db, "ZICCLOUDSYNCINGOBJECT") && tableExists(db, "ZICNOTEDATA")) {
      const objCols = tableColumns(db, "ZICCLOUDSYNCINGOBJECT");
      if (objCols.has("ZNOTEDATA")) {
        const titleExpr =
          objCols.has("ZTITLE1") && objCols.has("ZTITLE")
            ? "COALESCE(o.ZTITLE1, o.ZTITLE)"
            : objCols.has("ZTITLE1")
              ? "o.ZTITLE1"
              : objCols.has("ZTITLE")
                ? "o.ZTITLE"
                : "NULL";
        const modCol =
          objCols.has("ZMODIFICATIONDATE1") && objCols.has("ZMODIFICATIONDATE")
            ? "COALESCE(o.ZMODIFICATIONDATE1, o.ZMODIFICATIONDATE)"
            : objCols.has("ZMODIFICATIONDATE1")
              ? "o.ZMODIFICATIONDATE1"
              : objCols.has("ZMODIFICATIONDATE")
                ? "o.ZMODIFICATIONDATE"
                : "NULL";
        const notDeleted = objCols.has("ZMARKEDFORDELETION")
          ? "AND (o.ZMARKEDFORDELETION IS NULL OR o.ZMARKEDFORDELETION = 0)"
          : "";
        const rows = db
          .prepare(
            `SELECT o.Z_PK AS id, ${titleExpr} AS title, ${modCol} AS date
             FROM ZICCLOUDSYNCINGOBJECT o
             JOIN ZICNOTEDATA n ON n.Z_PK = o.ZNOTEDATA
             WHERE o.ZNOTEDATA IS NOT NULL
               AND ${titleExpr} IS NOT NULL
               ${notDeleted}
             LIMIT 500`,
          )
          .all() as Array<{ id: number; title: string; date: number | null }>;
        return filterSearch(
          rows.map((r) => ({
            id: String(r.id),
            title: r.title,
            dateMs: r.date != null ? iosDate(r.date) : null,
          })),
          opts.search,
        );
      }
    }
    if (tableExists(db, "ZICCLOUDSYNCINGOBJECT")) {
      const cols = tableColumns(db, "ZICCLOUDSYNCINGOBJECT");
      const titleCol = cols.has("ZTITLE1") ? "ZTITLE1" : cols.has("ZTITLE") ? "ZTITLE" : null;
      const dateCol = cols.has("ZMODIFICATIONDATE1")
        ? "ZMODIFICATIONDATE1"
        : cols.has("ZMODIFICATIONDATE")
          ? "ZMODIFICATIONDATE"
          : null;
      if (titleCol) {
        const hasNoteData = cols.has("ZNOTEDATA");
        const rows = db
          .prepare(
            `SELECT Z_PK AS id, ${titleCol} AS title
                    ${dateCol ? `, ${dateCol} AS date` : ", NULL AS date"}
             FROM ZICCLOUDSYNCINGOBJECT
             WHERE ${titleCol} IS NOT NULL
               ${hasNoteData ? "AND ZNOTEDATA IS NOT NULL" : ""}
             LIMIT 500`,
          )
          .all() as Array<{ id: number; title: string; date: number | null }>;
        return filterSearch(
          rows.map((r) => ({
            id: String(r.id),
            title: r.title,
            dateMs: r.date != null ? iosDate(r.date) : null,
          })),
          opts.search,
        );
      }
    }
    if (tableExists(db, "ZNOTE")) {
      const cols = tableColumns(db, "ZNOTE");
      const titleCol = cols.has("ZTITLE") ? "ZTITLE" : null;
      const dateCol = cols.has("ZMODIFICATIONDATE")
        ? "ZMODIFICATIONDATE"
        : cols.has("ZDATEEDITED")
          ? "ZDATEEDITED"
          : null;
      if (titleCol) {
        const rows = db
          .prepare(
            `SELECT Z_PK AS id, ${titleCol} AS title
                    ${dateCol ? `, ${dateCol} AS date` : ", NULL AS date"}
             FROM ZNOTE WHERE ${titleCol} IS NOT NULL LIMIT 500`,
          )
          .all() as Array<{ id: number; title: string; date: number | null }>;
        return filterSearch(
          rows.map((r) => ({
            id: String(r.id),
            title: r.title,
            dateMs: r.date != null ? iosDate(r.date) : null,
          })),
          opts.search,
        );
      }
    }
  } catch {
    /* fall through */
  } finally {
    db.close();
  }
  return takeoutNotes(opts.backupRoot, opts.search);
}

function takeoutNotes(root: string, search?: string): PhoneListItem[] {
  const keep = path.join(root, "Keep");
  const takeoutKeep = path.join(root, "Takeout", "Keep");
  const dir = fs.existsSync(keep) ? keep : fs.existsSync(takeoutKeep) ? takeoutKeep : null;
  if (!dir) return [];
  try {
    return filterSearch(
      fs
        .readdirSync(dir)
        .filter((n) => n.endsWith(".json") || n.endsWith(".html"))
        .slice(0, 500)
        .map((n) => {
          if (n.endsWith(".json")) {
            try {
              const raw = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as {
                title?: string;
              };
              return { id: n, title: raw.title || n };
            } catch {
              return { id: n, title: n };
            }
          }
          return { id: n, title: n };
        }),
      search,
    );
  } catch {
    return [];
  }
}

function loadModernNoteDetail(db: Database.Database, noteId: string): PhoneNoteDetail | null {
  if (!tableExists(db, "ZICCLOUDSYNCINGOBJECT") || !tableExists(db, "ZICNOTEDATA")) return null;
  const objCols = tableColumns(db, "ZICCLOUDSYNCINGOBJECT");
  if (!objCols.has("ZNOTEDATA")) return null;
  const titleExpr =
    objCols.has("ZTITLE1") && objCols.has("ZTITLE")
      ? "COALESCE(o.ZTITLE1, o.ZTITLE)"
      : objCols.has("ZTITLE1")
        ? "o.ZTITLE1"
        : objCols.has("ZTITLE")
          ? "o.ZTITLE"
          : "NULL";
  const createdExpr =
    objCols.has("ZCREATIONDATE1") && objCols.has("ZCREATIONDATE")
      ? "COALESCE(o.ZCREATIONDATE1, o.ZCREATIONDATE)"
      : objCols.has("ZCREATIONDATE1")
        ? "o.ZCREATIONDATE1"
        : objCols.has("ZCREATIONDATE")
          ? "o.ZCREATIONDATE"
          : "NULL";
  const modifiedExpr =
    objCols.has("ZMODIFICATIONDATE1") && objCols.has("ZMODIFICATIONDATE")
      ? "COALESCE(o.ZMODIFICATIONDATE1, o.ZMODIFICATIONDATE)"
      : objCols.has("ZMODIFICATIONDATE1")
        ? "o.ZMODIFICATIONDATE1"
        : objCols.has("ZMODIFICATIONDATE")
          ? "o.ZMODIFICATIONDATE"
          : "NULL";
  const row = db
    .prepare(
      `SELECT o.Z_PK AS id, ${titleExpr} AS title, ${createdExpr} AS created,
              ${modifiedExpr} AS modified, n.ZDATA AS data
       FROM ZICCLOUDSYNCINGOBJECT o
       JOIN ZICNOTEDATA n ON n.Z_PK = o.ZNOTEDATA
       WHERE o.Z_PK = ?`,
    )
    .get(noteId) as
    | {
        id: number;
        title: string | null;
        created: number | null;
        modified: number | null;
        data: Buffer | null;
      }
    | undefined;
  if (!row) return null;

  const decoded = decodeAppleNoteData(row.data);
  const text = decoded?.text?.replace(/\uFFFC/g, "").trim() || "";
  const html = decoded ? appleNoteToHtml(decoded) : plainOrMarkdownToHtml(text);
  return {
    id: String(row.id),
    title: row.title || `Note ${row.id}`,
    text,
    html: html || `<p>${escapeNoteHtml(text)}</p>`,
    format: decoded ? "apple-notes" : "plain",
    createdMs: row.created != null ? iosDate(row.created) : null,
    modifiedMs: row.modified != null ? iosDate(row.modified) : null,
  };
}

function loadLegacyNoteDetail(db: Database.Database, noteId: string): PhoneNoteDetail | null {
  if (!tableExists(db, "ZNOTE")) return null;
  const noteCols = tableColumns(db, "ZNOTE");
  const titleCol = noteCols.has("ZTITLE") ? "ZTITLE" : null;
  const createdCol = noteCols.has("ZCREATIONDATE")
    ? "ZCREATIONDATE"
    : noteCols.has("ZDATECREATED")
      ? "ZDATECREATED"
      : null;
  const modifiedCol = noteCols.has("ZMODIFICATIONDATE")
    ? "ZMODIFICATIONDATE"
    : noteCols.has("ZDATEEDITED")
      ? "ZDATEEDITED"
      : null;
  const bodyCol = noteCols.has("ZBODY") ? "ZBODY" : null;

  let content: string | null = null;
  let title: string | null = null;
  let created: number | null = null;
  let modified: number | null = null;
  let id = Number(noteId);

  if (bodyCol && tableExists(db, "ZNOTEBODY")) {
    const bodyCols = tableColumns(db, "ZNOTEBODY");
    const contentCol = bodyCols.has("ZCONTENT")
      ? "ZCONTENT"
      : bodyCols.has("ZHTMLSTRING")
        ? "ZHTMLSTRING"
        : null;
    if (contentCol) {
      const row = db
        .prepare(
          `SELECT n.Z_PK AS id,
                  ${titleCol ? `n.${titleCol}` : "NULL"} AS title,
                  ${createdCol ? `n.${createdCol}` : "NULL"} AS created,
                  ${modifiedCol ? `n.${modifiedCol}` : "NULL"} AS modified,
                  b.${contentCol} AS content
           FROM ZNOTE n
           LEFT JOIN ZNOTEBODY b ON b.Z_PK = n.${bodyCol}
           WHERE n.Z_PK = ?`,
        )
        .get(noteId) as
        | {
            id: number;
            title: string | null;
            created: number | null;
            modified: number | null;
            content: string | null;
          }
        | undefined;
      if (!row) return null;
      id = row.id;
      title = row.title;
      created = row.created;
      modified = row.modified;
      content = row.content;
    }
  }

  if (content == null) {
    const row = db
      .prepare(
        `SELECT Z_PK AS id,
                ${titleCol ? titleCol : "NULL"} AS title,
                ${createdCol ? createdCol : "NULL"} AS created,
                ${modifiedCol ? modifiedCol : "NULL"} AS modified
         FROM ZNOTE WHERE Z_PK = ?`,
      )
      .get(noteId) as
      | {
          id: number;
          title: string | null;
          created: number | null;
          modified: number | null;
        }
      | undefined;
    if (!row) return null;
    id = row.id;
    title = row.title;
    created = row.created;
    modified = row.modified;
    content = "";
  }

  const text = stripHtmlToText(content || "");
  const looksHtml = /<\s*(p|div|br|h[1-6]|ul|ol|li|b|i|strong|em|a)\b/i.test(content || "");
  const html = looksHtml
    ? plainOrMarkdownToHtml(content || "")
    : plainOrMarkdownToHtml(content || "");
  return {
    id: String(id),
    title: title || `Note ${id}`,
    text,
    html: html || `<p>${escapeNoteHtml(text)}</p>`,
    format: looksHtml ? "html" : "plain",
    createdMs: created != null ? iosDate(created) : null,
    modifiedMs: modified != null ? iosDate(modified) : null,
  };
}

function loadTakeoutNoteDetail(root: string, noteId: string): PhoneNoteDetail | null {
  const keep = path.join(root, "Keep");
  const takeoutKeep = path.join(root, "Takeout", "Keep");
  const dir = fs.existsSync(keep) ? keep : fs.existsSync(takeoutKeep) ? takeoutKeep : null;
  if (!dir) return null;
  const file = path.join(dir, noteId);
  if (!fs.existsSync(file)) return null;
  try {
    if (noteId.endsWith(".json")) {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
        title?: string;
        textContent?: string;
        listContent?: Array<{ text?: string; isChecked?: boolean }>;
      };
      const lines: string[] = [];
      if (raw.textContent) lines.push(raw.textContent);
      if (raw.listContent?.length) {
        for (const item of raw.listContent) {
          const mark = item.isChecked ? "[x]" : "[ ]";
          lines.push(`- ${mark} ${item.text || ""}`);
        }
      }
      const text = lines.join("\n").trim();
      return {
        id: noteId,
        title: raw.title || noteId,
        text,
        html: plainOrMarkdownToHtml(text) || `<p>${escapeNoteHtml(text)}</p>`,
        format: "markdown",
      };
    }
    const htmlRaw = fs.readFileSync(file, "utf8");
    const text = stripHtmlToText(htmlRaw);
    return {
      id: noteId,
      title: noteId.replace(/\.html$/i, ""),
      text,
      html: plainOrMarkdownToHtml(htmlRaw) || `<p>${escapeNoteHtml(text)}</p>`,
      format: "html",
    };
  } catch {
    return null;
  }
}

function loadIosCalendarItemDetail(
  db: Database.Database,
  eventId: string,
): PhoneCalendarDetail | null {
  const cols = tableColumns(db, "CalendarItem");
  const select = ["ROWID AS id"];
  const add = (col: string, alias: string) => {
    if (cols.has(col)) select.push(`${col} AS ${alias}`);
  };
  add("summary", "title");
  add("start_date", "start");
  add("end_date", "end");
  add("all_day", "allDay");
  add("location", "location");
  add("description", "notes");
  add("calendar_id", "calendarId");
  const row = db.prepare(`SELECT ${select.join(", ")} FROM CalendarItem WHERE ROWID = ?`).get(eventId) as
    | {
        id: number;
        title?: string | null;
        start?: number | null;
        end?: number | null;
        allDay?: number | null;
        location?: string | null;
        notes?: string | null;
        calendarId?: number | null;
      }
    | undefined;
  if (!row) return null;

  let calendarName: string | null = null;
  if (row.calendarId != null && tableExists(db, "Calendar") && columnExists(db, "Calendar", "title")) {
    const cal = db
      .prepare(`SELECT title AS name FROM Calendar WHERE ROWID = ?`)
      .get(row.calendarId) as { name: string | null } | undefined;
    calendarName = cal?.name || null;
  }
  return buildCalendarDetail({
    id: String(row.id),
    title: row.title || `Event ${row.id}`,
    startMs: row.start != null ? iosDate(row.start) : null,
    endMs: row.end != null ? iosDate(row.end) : null,
    allDay: !!row.allDay,
    location: row.location || null,
    notes: row.notes || null,
    calendarName,
  });
}

function loadZCalendarItemDetail(
  db: Database.Database,
  eventId: string,
): PhoneCalendarDetail | null {
  const cols = tableColumns(db, "ZCALENDARITEM");
  const titleCol = cols.has("ZTITLE") ? "ZTITLE" : cols.has("ZTITLE1") ? "ZTITLE1" : null;
  if (!titleCol) return null;
  const select = [`Z_PK AS id`, `${titleCol} AS title`];
  const add = (col: string, alias: string) => {
    if (cols.has(col)) select.push(`${col} AS ${alias}`);
  };
  add("ZSTARTDATE", "start");
  add("ZENDDATE", "end");
  add("ZALLDAY", "allDay");
  add("ZLOCATION", "location");
  add("ZNOTES", "notes");
  add("ZCALENDAR", "calendarId");
  const row = db
    .prepare(`SELECT ${select.join(", ")} FROM ZCALENDARITEM WHERE Z_PK = ?`)
    .get(eventId) as
    | {
        id: number;
        title: string | null;
        start?: number | null;
        end?: number | null;
        allDay?: number | null;
        location?: string | null;
        notes?: string | null;
        calendarId?: number | null;
      }
    | undefined;
  if (!row) return null;

  let calendarName: string | null = null;
  if (
    row.calendarId != null &&
    tableExists(db, "ZCALENDAR") &&
    columnExists(db, "ZCALENDAR", "ZTITLE")
  ) {
    const cal = db
      .prepare(`SELECT ZTITLE AS name FROM ZCALENDAR WHERE Z_PK = ?`)
      .get(row.calendarId) as { name: string | null } | undefined;
    calendarName = cal?.name || null;
  }
  return buildCalendarDetail({
    id: String(row.id),
    title: row.title || `Event ${row.id}`,
    startMs: row.start != null ? iosDate(row.start) : null,
    endMs: row.end != null ? iosDate(row.end) : null,
    allDay: !!row.allDay,
    location: row.location || null,
    notes: row.notes || null,
    calendarName,
  });
}

function loadAndroidEventDetail(
  db: Database.Database,
  eventId: string,
): PhoneCalendarDetail | null {
  const cols = tableColumns(db, "Events");
  const select = ["_id AS id", "title AS title"];
  const add = (col: string, alias: string) => {
    if (cols.has(col)) select.push(`${col} AS ${alias}`);
  };
  add("dtstart", "start");
  add("dtend", "end");
  add("allDay", "allDay");
  if (cols.has("eventLocation")) add("eventLocation", "location");
  else if (cols.has("event_location")) add("event_location", "location");
  add("description", "notes");
  add("calendar_id", "calendarId");
  const row = db.prepare(`SELECT ${select.join(", ")} FROM Events WHERE _id = ?`).get(eventId) as
    | {
        id: number;
        title: string | null;
        start?: number | null;
        end?: number | null;
        allDay?: number | null;
        location?: string | null;
        notes?: string | null;
        calendarId?: number | null;
      }
    | undefined;
  if (!row) return null;

  const toMs = (v: number | null | undefined) =>
    v == null ? null : v < 1e12 ? v * 1000 : v;
  let calendarName: string | null = null;
  if (
    row.calendarId != null &&
    tableExists(db, "Calendars") &&
    columnExists(db, "Calendars", "calendar_displayName")
  ) {
    const cal = db
      .prepare(`SELECT calendar_displayName AS name FROM Calendars WHERE _id = ?`)
      .get(row.calendarId) as { name: string | null } | undefined;
    calendarName = cal?.name || null;
  }
  return buildCalendarDetail({
    id: String(row.id),
    title: row.title || `Event ${row.id}`,
    startMs: toMs(row.start ?? null),
    endMs: toMs(row.end ?? null),
    allDay: !!row.allDay,
    location: row.location || null,
    notes: row.notes || null,
    calendarName,
  });
}

function buildCalendarDetail(input: {
  id: string;
  title: string;
  startMs?: number | null;
  endMs?: number | null;
  allDay?: boolean;
  location?: string | null;
  notes?: string | null;
  calendarName?: string | null;
}): PhoneCalendarDetail {
  const fields: PhoneContactField[] = [];
  if (input.calendarName) fields.push({ label: "Calendar", value: input.calendarName });
  if (input.allDay) fields.push({ label: "All day", value: "Yes" });
  if (input.startMs != null) {
    fields.push({
      label: "Starts",
      value: formatCalendarWhen(input.startMs, !!input.allDay),
    });
  }
  if (input.endMs != null) {
    fields.push({
      label: "Ends",
      value: formatCalendarWhen(input.endMs, !!input.allDay),
    });
  }
  if (input.location) fields.push({ label: "Location", value: input.location });
  if (input.notes) fields.push({ label: "Notes", value: input.notes });
  const notesHtml = input.notes ? plainOrMarkdownToHtml(input.notes) : null;
  return {
    id: input.id,
    title: input.title,
    startMs: input.startMs ?? null,
    endMs: input.endMs ?? null,
    allDay: !!input.allDay,
    location: input.location ?? null,
    notes: input.notes ?? null,
    notesHtml,
    calendarName: input.calendarName ?? null,
    fields,
  };
}

function formatCalendarWhen(ms: number, allDay: boolean): string {
  try {
    const d = new Date(ms);
    if (allDay) {
      return d.toLocaleDateString(undefined, {
        weekday: "short",
        year: "numeric",
        month: "short",
        day: "numeric",
      });
    }
    return d.toLocaleString();
  } catch {
    return String(ms);
  }
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeNoteHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function listMail(opts: PhoneDataOpts): PhoneListItem[] {
  const dbPath = resolveIosDb(opts.backupRoot, ["%/EnvelopeIndex%"], opts.decrypt);
  if (!dbPath) return takeoutMail(opts.backupRoot, opts.search);
  const db = openReadonly(dbPath);
  if (!db) return takeoutMail(opts.backupRoot, opts.search);
  try {
    if (tableExists(db, "messages")) {
      const rows = db
        .prepare(
          `SELECT rowid AS id, subject AS subject, sender AS sender, date_sent AS date
           FROM messages ORDER BY date_sent DESC LIMIT 200`,
        )
        .all() as Array<{
        id: number;
        subject: string | null;
        sender: string | null;
        date: number | null;
      }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: r.subject || "(no subject)",
          subtitle: r.sender || undefined,
          dateMs: r.date != null ? iosDate(r.date) : null,
        })),
        opts.search,
      );
    }
  } catch {
    /* fall through */
  } finally {
    db.close();
  }
  return takeoutMail(opts.backupRoot, opts.search);
}

function takeoutMail(root: string, search?: string): PhoneListItem[] {
  const mail = path.join(root, "Mail");
  const takeoutMailDir = path.join(root, "Takeout", "Mail");
  const dir = fs.existsSync(mail) ? mail : fs.existsSync(takeoutMailDir) ? takeoutMailDir : null;
  if (!dir) return [];
  try {
    return filterSearch(
      fs
        .readdirSync(dir)
        .slice(0, 500)
        .map((n) => ({ id: n, title: n })),
      search,
    );
  } catch {
    return [];
  }
}

function listCalls(opts: PhoneDataOpts): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/CallHistory.storedata"], opts.decrypt) ||
    findUnder(opts.mediaRoot, ["calllog.db", "calls.db"]);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    if (tableExists(db, "ZCALLRECORD")) {
      const rows = db
        .prepare(
          `SELECT Z_PK AS id, ZADDRESS AS address, ZDATE AS date, ZDURATION AS duration
           FROM ZCALLRECORD ORDER BY ZDATE DESC LIMIT 500`,
        )
        .all() as Array<{
        id: number;
        address: string | null;
        date: number | null;
        duration: number | null;
      }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: r.address || `Call ${r.id}`,
          subtitle: r.duration != null ? `${Math.round(r.duration)}s` : undefined,
          dateMs: r.date != null ? iosDate(r.date) : null,
        })),
        opts.search,
      );
    }
    if (tableExists(db, "calls")) {
      const rows = db
        .prepare(
          `SELECT _id AS id, number AS number, date AS date, duration AS duration,
                  type AS type, name AS name
           FROM calls ORDER BY date DESC LIMIT 500`,
        )
        .all() as Array<{
        id: number;
        number: string | null;
        date: number | null;
        duration: number | null;
        type: number | null;
        name: string | null;
      }>;
      return filterSearch(
        rows.map((r) => {
          const direction =
            r.type === 1 ? "incoming" : r.type === 2 ? "outgoing" : r.type === 3 ? "missed" : "call";
          const who = r.name || r.number || `Call ${r.id}`;
          return {
            id: String(r.id),
            title: who,
            subtitle: [direction, r.duration != null ? `${Math.round(r.duration)}s` : null]
              .filter(Boolean)
              .join(" · "),
            dateMs: r.date != null ? (r.date < 1e12 ? r.date * 1000 : r.date) : null,
          };
        }),
        opts.search,
      );
    }
  } catch {
    return [];
  } finally {
    db.close();
  }
  return [];
}

function listVoicemail(opts: PhoneDataOpts): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/voicemail.db", "%/Voicemail%"], opts.decrypt) ||
    findUnder(opts.mediaRoot, ["voicemail.db"]);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{
      name: string;
    }>;
    const table = tables.find((t) => /voicemail/i.test(t.name))?.name;
    if (!table) return [];
    const rows = db.prepare(`SELECT * FROM ${table} LIMIT 200`).all() as Array<Record<string, unknown>>;
    return filterSearch(
      rows.map((r, i) => ({
        id: String(r.ROWID ?? r._id ?? i),
        title: String(r.sender || r.number || r.address || `Voicemail ${i + 1}`),
        dateMs: typeof r.date === "number" ? iosDate(r.date) : null,
      })),
      opts.search,
    );
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function listWebHistory(opts: PhoneDataOpts): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/History.db", "%/Safari/History.db"], opts.decrypt) ||
    findUnder(opts.mediaRoot, ["History.db", "browser2.db", "History"]) ||
    findUnderMatching(opts.mediaRoot, /^(History|History\.db|browser2\.db)$/i);
  // Also look for Chrome History named exactly "History" under app folders
  const chrome =
    dbPath ||
    findUnderMatching(opts.mediaRoot, /^History$/i) ||
    findUnder(opts.mediaRoot, ["History"]);

  const tryPath = dbPath || chrome;
  if (!tryPath) return [];
  const db = openReadonly(tryPath);
  if (!db) return [];
  try {
    if (tableExists(db, "history_items")) {
      const rows = db
        .prepare(`SELECT id, title, url FROM history_items ORDER BY id DESC LIMIT 500`)
        .all() as Array<{ id: number; title: string | null; url: string | null }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: r.title || r.url || `Item ${r.id}`,
          subtitle: r.url || undefined,
        })),
        opts.search,
      );
    }
    // Legacy Android browser: bookmarks table with bookmark=0 for history
    if (tableExists(db, "bookmarks")) {
      const cols = tableColumns(db, "bookmarks");
      if (cols.has("bookmark")) {
        const rows = db
          .prepare(
            `SELECT _id AS id, title AS title, url AS url FROM bookmarks
             WHERE bookmark = 0 ORDER BY _id DESC LIMIT 500`,
          )
          .all() as Array<{ id: number; title: string | null; url: string | null }>;
        return filterSearch(
          rows.map((r) => ({
            id: String(r.id),
            title: r.title || r.url || `Item ${r.id}`,
            subtitle: r.url || undefined,
          })),
          opts.search,
        );
      }
    }
    // Chrome History
    if (tableExists(db, "urls")) {
      const rows = db
        .prepare(
          `SELECT id, title, url, last_visit_time AS visit
           FROM urls ORDER BY last_visit_time DESC LIMIT 500`,
        )
        .all() as Array<{
        id: number;
        title: string | null;
        url: string | null;
        visit: number | null;
      }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: r.title || r.url || `Item ${r.id}`,
          subtitle: r.url || undefined,
          dateMs: r.visit != null ? chromeTimeToMs(r.visit) : null,
        })),
        opts.search,
      );
    }
  } catch {
    return [];
  } finally {
    db.close();
  }
  return [];
}

/** Chrome stores microseconds since 1601-01-01 UTC. */
function chromeTimeToMs(value: number): number {
  if (value < 1e12) return value; // already ms-ish
  return Math.trunc(value / 1000 - 11644473600000);
}

function listApps(opts: PhoneDataOpts): PhoneListItem[] {
  const items = detectRegisteredApps({
    backupRoot: opts.backupRoot,
    mediaRoot: opts.mediaRoot,
    decrypt: opts.decrypt,
    catalogDb: opts.catalogDb,
  });
  return filterSearch(items, opts.search);
}

function filterSearch(items: PhoneListItem[], search?: string): PhoneListItem[] {
  if (!search?.trim()) return items;
  const q = search.trim().toLowerCase();
  return items.filter(
    (i) =>
      i.title.toLowerCase().includes(q) ||
      (i.subtitle && i.subtitle.toLowerCase().includes(q)),
  );
}

/** Digits-based keys so +12145076171 matches (214) 507-6171. */
function phoneLookupKeys(phone: string): string[] {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return [];
  const keys = new Set<string>([digits]);
  if (digits.length === 11 && digits.startsWith("1")) keys.add(digits.slice(1));
  if (digits.length >= 10) keys.add(digits.slice(-10));
  return [...keys];
}

function resolveHandleToContactName(
  handle: string,
  index: Map<string, string>,
): string | undefined {
  const trimmed = handle.trim();
  if (!trimmed || index.size === 0) return undefined;
  if (trimmed.includes("@")) {
    return index.get(trimmed.toLowerCase());
  }
  if (trimmed.includes(",")) {
    const parts = trimmed
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    const resolved = parts.map((p) => resolveHandleToContactName(p, index) || p);
    if (resolved.some((p, i) => p !== parts[i])) return resolved.join(", ");
    return undefined;
  }
  for (const key of phoneLookupKeys(trimmed)) {
    const name = index.get(key);
    if (name) return name;
  }
  return undefined;
}

function loadContactNameIndex(
  backupRoot: string,
  mediaRoot: string,
  decrypt?: IosDecryptContext | null,
): Map<string, string> {
  const cacheKey = `${backupRoot}|${mediaRoot}|${decrypt?.password ? "pw" : "nopw"}`;
  const cached = contactIndexCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CONTACT_INDEX_TTL_MS) return cached.index;

  const index = new Map<string, string>();
  const dbPath =
    resolveIosDb(
      backupRoot,
      ["%/AddressBook.sqlitedb", "%Library/AddressBook/AddressBook.sqlitedb"],
      decrypt,
    ) || findUnder(mediaRoot, ["contacts2.db", "contacts.db", "AddressBook.sqlitedb"]);
  if (!dbPath) {
    contactIndexCache.set(cacheKey, { at: Date.now(), index });
    return index;
  }
  const db = openReadonly(dbPath);
  if (!db) {
    contactIndexCache.set(cacheKey, { at: Date.now(), index });
    return index;
  }
  try {
    if (tableExists(db, "ABPerson") && tableExists(db, "ABMultiValue")) {
      const rows = db
        .prepare(
          `SELECT TRIM(COALESCE(p.First, '') || ' ' || COALESCE(p.Last, '')) AS name,
                  m.value AS value, m.property AS property
           FROM ABPerson p
           JOIN ABMultiValue m ON m.record_id = p.ROWID
           WHERE m.property IN (3, 4) AND m.value IS NOT NULL AND TRIM(m.value) != ''`,
        )
        .all() as Array<{ name: string; value: string; property: number }>;
      for (const row of rows) {
        const name = (row.name || "").trim();
        if (!name) continue;
        indexContactValue(index, row.value, name, row.property === 4);
      }
      contactIndexCache.set(cacheKey, { at: Date.now(), index });
      return index;
    }
    if (tableExists(db, "ZABCDRECORD")) {
      const hasPhone = tableExists(db, "ZABCDPHONENUMBER");
      const hasEmail = tableExists(db, "ZABCDEMAILADDRESS");
      const people = db
        .prepare(
          `SELECT Z_PK AS id,
                  TRIM(COALESCE(ZFIRSTNAME, '') || ' ' || COALESCE(ZLASTNAME, '')) AS name
           FROM ZABCDRECORD`,
        )
        .all() as Array<{ id: number; name: string }>;
      for (const person of people) {
        const name = (person.name || "").trim();
        if (!name) continue;
        if (hasPhone) {
          const phones = db
            .prepare(`SELECT ZFULLNUMBER AS value FROM ZABCDPHONENUMBER WHERE ZOWNER = ?`)
            .all(person.id) as Array<{ value: string | null }>;
          for (const p of phones) {
            if (p.value) indexContactValue(index, p.value, name, false);
          }
        }
        if (hasEmail) {
          const emails = db
            .prepare(`SELECT ZADDRESS AS value FROM ZABCDEMAILADDRESS WHERE ZOWNER = ?`)
            .all(person.id) as Array<{ value: string | null }>;
          for (const e of emails) {
            if (e.value) indexContactValue(index, e.value, name, true);
          }
        }
      }
      contactIndexCache.set(cacheKey, { at: Date.now(), index });
      return index;
    }
    if (tableExists(db, "contacts") && tableExists(db, "data")) {
      const rows = db
        .prepare(
          `SELECT c.display_name AS name, d.data1 AS value, d.mimetype AS mime
           FROM contacts c
           JOIN raw_contacts rc ON rc.contact_id = c._id
           JOIN data d ON d.raw_contact_id = rc._id
           WHERE d.data1 IS NOT NULL
             AND d.mimetype IN (
               'vnd.android.cursor.item/phone_v2',
               'vnd.android.cursor.item/email_v2'
             )`,
        )
        .all() as Array<{ name: string | null; value: string; mime: string }>;
      for (const row of rows) {
        const name = (row.name || "").trim();
        if (!name) continue;
        indexContactValue(index, row.value, name, row.mime.includes("email"));
      }
    }
  } catch (err) {
    console.warn(
      "[phoneData] contact name index failed:",
      err instanceof Error ? err.message : err,
    );
  } finally {
    db.close();
  }
  contactIndexCache.set(cacheKey, { at: Date.now(), index });
  return index;
}

function indexContactValue(
  index: Map<string, string>,
  value: string,
  name: string,
  isEmail: boolean,
): void {
  if (isEmail || value.includes("@")) {
    const key = value.trim().toLowerCase();
    if (key && !index.has(key)) index.set(key, name);
    return;
  }
  for (const key of phoneLookupKeys(value)) {
    if (!index.has(key)) index.set(key, name);
  }
}

function iosDate(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value > 1e15) return Math.trunc(value / 1e6); // ns since 2001
  if (value > 1e12) return Math.trunc(value); // already ms
  // Pre-iOS 6 SMS used Unix seconds (~1.3e9); Madrid/iMessage used Cocoa seconds (~3e8).
  if (value > 1e9) return Math.trunc(value * 1000);
  return Math.trunc((value + 978307200) * 1000);
}

export type PhoneMailDetail = {
  id: string;
  subject: string;
  from?: string | null;
  dateMs?: number | null;
  bodyText: string;
  bodyHtml: string;
};

export type PhoneCallDetail = {
  id: string;
  title: string;
  number?: string | null;
  dateMs?: number | null;
  durationSec?: number | null;
  direction?: string | null;
  fields: PhoneContactField[];
};

export function getPhoneMail(
  mailId: string,
  opts: PhoneDataOpts,
): PhoneMailDetail | null {
  // Takeout / mbox / eml by filename id
  for (const root of [
    path.join(opts.backupRoot, "Mail"),
    path.join(opts.backupRoot, "Takeout", "Mail"),
    path.join(opts.mediaRoot, "Mail"),
  ]) {
    const file = path.join(root, mailId);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      const raw = fs.readFileSync(file, "utf8");
      const subject = /^Subject:\s*(.+)$/im.exec(raw)?.[1]?.trim() || mailId;
      const from = /^From:\s*(.+)$/im.exec(raw)?.[1]?.trim() || null;
      const bodyStart = raw.search(/\r?\n\r?\n/);
      const body = bodyStart >= 0 ? raw.slice(bodyStart).trim() : raw;
      return {
        id: mailId,
        subject,
        from,
        bodyText: body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
        bodyHtml: plainOrMarkdownToHtml(body),
      };
    }
  }

  const dbPath = resolveIosDb(opts.backupRoot, ["%/EnvelopeIndex%"], opts.decrypt);
  if (!dbPath) return null;
  const db = openReadonly(dbPath);
  if (!db) return null;
  try {
    if (!tableExists(db, "messages")) return null;
    const row = db
      .prepare(
        `SELECT rowid AS id, subject AS subject, sender AS sender, date_sent AS date,
                summary AS summary
         FROM messages WHERE rowid = ? LIMIT 1`,
      )
      .get(Number(mailId) || mailId) as
      | {
          id: number;
          subject: string | null;
          sender: string | null;
          date: number | null;
          summary: string | null;
        }
      | undefined;
    if (!row) return null;
    const text = row.summary || "";
    return {
      id: String(row.id),
      subject: row.subject || "(no subject)",
      from: row.sender,
      dateMs: row.date != null ? iosDate(row.date) : null,
      bodyText: text,
      bodyHtml: plainOrMarkdownToHtml(text),
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export function getPhoneCall(
  callId: string,
  opts: PhoneDataOpts,
): PhoneCallDetail | null {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/CallHistory.storedata"], opts.decrypt) ||
    findUnder(opts.mediaRoot, ["calllog.db", "calls.db"]);
  if (!dbPath) return null;
  const db = openReadonly(dbPath);
  if (!db) return null;
  try {
    if (tableExists(db, "ZCALLRECORD")) {
      const row = db
        .prepare(
          `SELECT Z_PK AS id, ZADDRESS AS address, ZDATE AS date, ZDURATION AS duration,
                  ZORIGINATED AS originated, ZANSWERED AS answered
           FROM ZCALLRECORD WHERE Z_PK = ? LIMIT 1`,
        )
        .get(Number(callId)) as
        | {
            id: number;
            address: string | null;
            date: number | null;
            duration: number | null;
            originated: number | null;
            answered: number | null;
          }
        | undefined;
      if (!row) return null;
      const direction = row.originated ? "outgoing" : "incoming";
      return {
        id: String(row.id),
        title: row.address || `Call ${row.id}`,
        number: row.address,
        dateMs: row.date != null ? iosDate(row.date) : null,
        durationSec: row.duration != null ? Math.round(row.duration) : null,
        direction,
        fields: [
          { label: "Number", value: row.address || "" },
          { label: "Direction", value: direction },
          {
            label: "Answered",
            value: row.answered ? "yes" : "no",
          },
          {
            label: "Duration",
            value: row.duration != null ? `${Math.round(row.duration)}s` : "",
          },
        ].filter((f) => f.value),
      };
    }
    if (tableExists(db, "calls")) {
      const row = db
        .prepare(
          `SELECT _id AS id, number AS number, date AS date, duration AS duration,
                  type AS type, name AS name
           FROM calls WHERE _id = ? LIMIT 1`,
        )
        .get(Number(callId)) as
        | {
            id: number;
            number: string | null;
            date: number | null;
            duration: number | null;
            type: number | null;
            name: string | null;
          }
        | undefined;
      if (!row) return null;
      const direction =
        row.type === 2 ? "outgoing" : row.type === 3 ? "missed" : "incoming";
      return {
        id: String(row.id),
        title: row.name || row.number || `Call ${row.id}`,
        number: row.number,
        dateMs: row.date != null ? (row.date > 1e12 ? row.date : row.date * 1000) : null,
        durationSec: row.duration,
        direction,
        fields: [
          { label: "Number", value: row.number || "" },
          { label: "Name", value: row.name || "" },
          { label: "Direction", value: direction },
          {
            label: "Duration",
            value: row.duration != null ? `${row.duration}s` : "",
          },
        ].filter((f) => f.value),
      };
    }
  } catch {
    return null;
  } finally {
    db.close();
  }
  return null;
}

/** Resolve on-disk voicemail audio for streaming. */
export function resolveVoicemailAudioPath(
  voicemailId: string,
  opts: PhoneDataOpts,
): string | null {
  const candidates = [
    path.join(opts.mediaRoot, "Library", "Voicemail", `${voicemailId}.amr`),
    path.join(opts.mediaRoot, "Library", "Voicemail", `${voicemailId}.wav`),
    path.join(opts.mediaRoot, "Voicemail", `${voicemailId}.amr`),
    path.join(opts.backupRoot, "Library", "Voicemail", `${voicemailId}.amr`),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  for (const root of [opts.mediaRoot, opts.backupRoot]) {
    const hit = findUnderMatching(
      root,
      new RegExp(`(^|/)${voicemailId}\\.(amr|wav|m4a|caf)$`, "i"),
      10,
    );
    if (hit) return hit;
  }
  // DB may store path
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/voicemail.db", "%/Voicemail%"], opts.decrypt) ||
    findUnder(opts.mediaRoot, ["voicemail.db"]);
  if (!dbPath) return null;
  const db = openReadonly(dbPath);
  if (!db) return null;
  try {
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{
      name: string;
    }>;
    const table = tables.find((t) => /voicemail/i.test(t.name))?.name;
    if (!table) return null;
    const row = db.prepare(`SELECT * FROM ${table} LIMIT 500`).all() as Array<
      Record<string, unknown>
    >;
    const match = row.find((r) => String(r.ROWID ?? r._id ?? "") === voicemailId);
    if (!match) return null;
    for (const key of ["callback_num", "path", "filename", "file", "url"]) {
      const v = match[key];
      if (typeof v === "string" && fs.existsSync(v)) return v;
      if (typeof v === "string") {
        const joined = path.join(path.dirname(dbPath), v);
        if (fs.existsSync(joined)) return joined;
      }
    }
  } catch {
    return null;
  } finally {
    db.close();
  }
  return null;
}

/** Exported for tests. */
export const __test = {
  textFromAttributedBody,
  iosDate,
  chromeTimeToMs,
  loadAndroidThreadMessages,
};
