import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { CatalogDb } from "../db/catalog.js";
import type { BackupKind } from "./detect.js";
import { resolveCatalogMediaRoot } from "./materialize.js";
import type { PhoneBrowserCategory } from "./ios.js";

export type PhoneListItem = {
  id: string;
  title: string;
  subtitle?: string;
  dateMs?: number | null;
  extra?: Record<string, string | number | null>;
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

function resolveIosDb(backupRoot: string, likePatterns: string[]): string | null {
  const manifest = path.join(backupRoot, "Manifest.db");
  if (!fs.existsSync(manifest)) return null;
  const mdb = openReadonly(manifest);
  if (!mdb) return null;
  try {
    for (const like of likePatterns) {
      const row = mdb
        .prepare(`SELECT fileID FROM Files WHERE relativePath LIKE ? LIMIT 1`)
        .get(like) as { fileID: string } | undefined;
      if (!row) continue;
      const disk = path.join(backupRoot, row.fileID.slice(0, 2), row.fileID);
      if (fs.existsSync(disk)) return disk;
    }
  } finally {
    mdb.close();
  }
  return null;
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
  opts: {
    backupRoot: string;
    mediaRoot: string;
    kind?: BackupKind | null;
    search?: string;
    catalogDb?: CatalogDb;
  },
): PhoneListItem[] {
  switch (category) {
    case "messages":
      return listChats(opts);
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

export function listChatMessages(
  chatId: string,
  opts: { backupRoot: string; mediaRoot: string; beforeId?: string; limit?: number },
): PhoneListItem[] {
  const smsPath =
    resolveIosDb(opts.backupRoot, ["%/sms.db", "%Library/SMS/sms.db"]) ||
    findUnder(opts.mediaRoot, ["mmssms.db", "sms.db"]);
  if (!smsPath) return [];
  const db = openReadonly(smsPath);
  if (!db) return [];
  try {
    if (tableExists(db, "message") && tableExists(db, "handle")) {
      const limit = Math.min(opts.limit ?? 50, 200);
      const rows = db
        .prepare(
          `SELECT m.ROWID AS id, m.text AS text, m.date AS date, m.is_from_me AS is_from_me
           FROM message m
           WHERE m.handle_id = ?
           ORDER BY m.date DESC
           LIMIT ?`,
        )
        .all(Number(chatId) || chatId, limit) as Array<{
        id: number;
        text: string | null;
        date: number;
        is_from_me: number;
      }>;
      return rows.reverse().map((r) => ({
        id: String(r.id),
        title: r.text || "(attachment)",
        subtitle: r.is_from_me ? "You" : "Them",
        dateMs: iosDate(r.date),
      }));
    }
    if (tableExists(db, "sms")) {
      const rows = db
        .prepare(
          `SELECT _id AS id, body AS text, date AS date, type AS type
           FROM sms WHERE thread_id = ? ORDER BY date DESC LIMIT 50`,
        )
        .all(Number(chatId) || chatId) as Array<{
        id: number;
        text: string | null;
        date: number;
        type: number;
      }>;
      return rows.reverse().map((r) => ({
        id: String(r.id),
        title: r.text || "(empty)",
        subtitle: r.type === 2 ? "You" : "Them",
        dateMs: r.date < 1e12 ? r.date * 1000 : r.date,
      }));
    }
  } catch {
    return [];
  } finally {
    db.close();
  }
  return [];
}

export function listAppChats(
  app: "whatsapp" | "telegram",
  opts: { backupRoot: string; mediaRoot: string },
): PhoneListItem[] {
  if (app === "whatsapp") {
    const dbPath =
      resolveIosDb(opts.backupRoot, ["%/ChatStorage.sqlite"]) ||
      findUnder(opts.mediaRoot, ["msgstore.db", "ChatStorage.sqlite"]);
    if (!dbPath) return [];
    const db = openReadonly(dbPath);
    if (!db) return [];
    try {
      if (tableExists(db, "ZWACHATSESSION")) {
        const rows = db
          .prepare(
            `SELECT Z_PK AS id, ZPARTNERNAME AS name, ZLASTMESSAGEDATE AS date
             FROM ZWACHATSESSION ORDER BY ZLASTMESSAGEDATE DESC LIMIT 200`,
          )
          .all() as Array<{ id: number; name: string | null; date: number | null }>;
        return rows.map((r) => ({
          id: String(r.id),
          title: r.name || `Chat ${r.id}`,
          dateMs: r.date != null ? iosDate(r.date) : null,
        }));
      }
      if (tableExists(db, "chat")) {
        const rows = db
          .prepare(`SELECT _id AS id, subject AS subject FROM chat LIMIT 200`)
          .all() as Array<{ id: number; subject: string | null }>;
        return rows.map((r) => ({ id: String(r.id), title: r.subject || `Chat ${r.id}` }));
      }
    } finally {
      db.close();
    }
  }
  return [];
}

export function listAppFiles(
  appId: string,
  opts: { backupRoot: string; mediaRoot: string; subpath?: string },
): PhoneListItem[] {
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

function listChats(opts: {
  backupRoot: string;
  mediaRoot: string;
  search?: string;
}): PhoneListItem[] {
  const smsPath =
    resolveIosDb(opts.backupRoot, ["%/sms.db", "%Library/SMS/sms.db"]) ||
    findUnder(opts.mediaRoot, ["mmssms.db", "sms.db"]);
  if (!smsPath) return [];
  const db = openReadonly(smsPath);
  if (!db) return [];
  try {
    if (tableExists(db, "handle")) {
      const rows = db
        .prepare(
          `SELECT h.ROWID AS id, h.id AS address,
                  (SELECT text FROM message WHERE handle_id = h.ROWID ORDER BY date DESC LIMIT 1) AS preview
           FROM handle h LIMIT 500`,
        )
        .all() as Array<{ id: number; address: string; preview: string | null }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: r.address,
          subtitle: r.preview || undefined,
        })),
        opts.search,
      );
    }
    if (tableExists(db, "threads")) {
      const rows = db
        .prepare(`SELECT _id AS id, recipient_ids AS title FROM threads LIMIT 500`)
        .all() as Array<{ id: number; title: string }>;
      return filterSearch(
        rows.map((r) => ({ id: String(r.id), title: r.title || `Thread ${r.id}` })),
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

function listContacts(opts: { backupRoot: string; mediaRoot: string; search?: string }): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/AddressBook.sqlitedb"]) ||
    findUnder(opts.mediaRoot, ["contacts2.db", "contacts.db", "AddressBook.sqlitedb"]);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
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
    return [];
  } finally {
    db.close();
  }
  return [];
}

function listCalendar(opts: { backupRoot: string; mediaRoot: string; search?: string }): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/Calendar.sqlitedb"]) ||
    findUnder(opts.mediaRoot, ["calendar.db", "Calendar.sqlitedb"]);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    if (tableExists(db, "CalendarItem")) {
      const rows = db
        .prepare(
          `SELECT ROWID AS id, summary AS title, start_date AS start FROM CalendarItem LIMIT 500`,
        )
        .all() as Array<{ id: number; title: string | null; start: number | null }>;
      return filterSearch(
        rows.map((r) => ({
          id: String(r.id),
          title: r.title || `Event ${r.id}`,
          dateMs: r.start != null ? iosDate(r.start) : null,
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

function listNotes(opts: { backupRoot: string; mediaRoot: string; search?: string }): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/NoteStore.sqlite", "%/notes.sqlite"]) ||
    findUnder(opts.mediaRoot, ["NoteStore.sqlite", "notes.db"]);
  if (!dbPath) return takeoutNotes(opts.backupRoot, opts.search);
  const db = openReadonly(dbPath);
  if (!db) return takeoutNotes(opts.backupRoot, opts.search);
  try {
    if (tableExists(db, "ZICCLOUDSYNCINGOBJECT")) {
      const rows = db
        .prepare(
          `SELECT Z_PK AS id, ZTITLE AS title, ZMODIFICATIONDATE AS date
           FROM ZICCLOUDSYNCINGOBJECT WHERE ZTITLE IS NOT NULL LIMIT 500`,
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
        .map((n) => ({ id: n, title: n })),
      search,
    );
  } catch {
    return [];
  }
}

function listMail(opts: { backupRoot: string; mediaRoot: string; search?: string }): PhoneListItem[] {
  const dbPath = resolveIosDb(opts.backupRoot, ["%/EnvelopeIndex%"]);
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

function listCalls(opts: { backupRoot: string; mediaRoot: string; search?: string }): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/CallHistory.storedata"]) ||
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
  } catch {
    return [];
  } finally {
    db.close();
  }
  return [];
}

function listVoicemail(opts: { backupRoot: string; mediaRoot: string; search?: string }): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/voicemail.db", "%/Voicemail%"]) ||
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

function listWebHistory(opts: {
  backupRoot: string;
  mediaRoot: string;
  search?: string;
}): PhoneListItem[] {
  const dbPath =
    resolveIosDb(opts.backupRoot, ["%/History.db", "%/Safari/History.db"]) ||
    findUnder(opts.mediaRoot, ["History.db", "browser2.db"]);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    if (tableExists(db, "history_items")) {
      const rows = db
        .prepare(
          `SELECT id, title, url FROM history_items ORDER BY id DESC LIMIT 500`,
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
  } catch {
    return [];
  } finally {
    db.close();
  }
  return [];
}

function listApps(opts: { backupRoot: string; mediaRoot: string; search?: string }): PhoneListItem[] {
  const appsDir = path.join(opts.mediaRoot, "apps");
  const items: PhoneListItem[] = [];
  if (fs.existsSync(appsDir)) {
    try {
      for (const name of fs.readdirSync(appsDir).slice(0, 500)) {
        items.push({ id: name, title: name, subtitle: "Android app data" });
      }
    } catch {
      /* ignore */
    }
  }
  if (resolveIosDb(opts.backupRoot, ["%/ChatStorage.sqlite"]) || findUnder(opts.mediaRoot, ["msgstore.db"])) {
    items.push({ id: "whatsapp", title: "WhatsApp", subtitle: "chats" });
  }
  if (resolveIosDb(opts.backupRoot, ["%/telegram-data%"])) {
    items.push({ id: "telegram", title: "Telegram", subtitle: "chats" });
  }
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

function iosDate(value: number): number {
  if (value > 1e15) return Math.trunc(value / 1e6); // ns since 2001
  if (value > 1e12) return Math.trunc(value);
  return Math.trunc((value + 978307200) * 1000);
}
