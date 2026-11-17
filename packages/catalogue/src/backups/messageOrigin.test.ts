import assert from "node:assert/strict";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb } from "../db/catalog.js";
import { linkMessageAttachments } from "./messageLink.js";
import { listChatMessages, resolveMessageOrigin } from "./phoneData.js";

function insertCatalogMessageFile(
  catalogDb: Database.Database,
  opts: {
    id: string;
    name: string;
    originPath: string;
    messageChatId?: string | null;
    messageId?: string | null;
  },
): void {
  catalogDb
    .prepare(
      `INSERT INTO file (
         id, relative_path, name, extension, kind, size, mtime,
         backup_source, origin_path, message_chat_id, message_id
       ) VALUES (?, ?, ?, 'jpg', 'image', 10, 0, 'messages', ?, ?, ?)`,
    )
    .run(
      opts.id,
      opts.originPath,
      opts.name,
      opts.originPath,
      opts.messageChatId ?? null,
      opts.messageId ?? null,
    );
}

test("resolveMessageOrigin maps sent iOS attachment (handle_id=0) to chat.ROWID", () => {
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ios-msg-"));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-data-"));
  const smsDir = path.join(backupRoot, "Library", "SMS");
  fs.mkdirSync(smsDir, { recursive: true });
  const smsPath = path.join(smsDir, "sms.db");

  const sms = new Database(smsPath);
  sms.exec(`
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, display_name TEXT);
    CREATE TABLE message (
      ROWID INTEGER PRIMARY KEY, text TEXT, date INTEGER, is_from_me INTEGER, handle_id INTEGER, service TEXT
    );
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, transfer_name TEXT);
    CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
    INSERT INTO handle (ROWID, id) VALUES (1, '+15551212');
    INSERT INTO chat (ROWID, chat_identifier, display_name) VALUES (42, '+15551212', 'Alice');
    INSERT INTO message (ROWID, text, date, is_from_me, handle_id, service)
      VALUES (100, NULL, 700000000000000000, 1, 0, 'iMessage');
    INSERT INTO chat_message_join (chat_id, message_id) VALUES (42, 100);
    INSERT INTO attachment (ROWID, filename, transfer_name)
      VALUES (7, '~/Library/SMS/Attachments/ab/cd/IMG_SENT.JPG', 'IMG_SENT.JPG');
    INSERT INTO message_attachment_join (message_id, attachment_id) VALUES (100, 7);
  `);
  sms.close();

  // Manifest points at the hashed blob layout — place sms.db at a known relative path via findUnder.
  // resolveMessagingDb also finds sms.db under mediaRoot via findUnder.
  const catalogDb = openCatalogDb(dataDir, "ios-cat");
  insertCatalogMessageFile(catalogDb, {
    id: "file-sent",
    name: "IMG_SENT.JPG",
    originPath: "Library/SMS/Attachments/ab/cd/IMG_SENT.JPG",
    messageChatId: "0",
    messageId: "100",
  });

  const origin = resolveMessageOrigin("file-sent", {
    backupRoot,
    mediaRoot: backupRoot,
    catalogDb,
    persist: true,
  });
  assert.ok(origin);
  assert.equal(origin!.chatId, "42");
  assert.equal(origin!.messageId, "100");

  const stored = catalogDb
    .prepare(`SELECT message_chat_id, message_id FROM file WHERE id = ?`)
    .get("file-sent") as { message_chat_id: string; message_id: string };
  assert.equal(stored.message_chat_id, "42");
  assert.equal(stored.message_id, "100");

  const page = listChatMessages("0", {
    backupRoot,
    mediaRoot: backupRoot,
    catalogDb,
    aroundFileId: "file-sent",
    limit: 20,
  });
  assert.ok(page.messages.some((m) => m.id === "100"));
  catalogDb.close();
});

test("linkMessageAttachments overwrites stale handle_id chat with chat.ROWID", () => {
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ios-link-"));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-data-"));
  const smsDir = path.join(backupRoot, "Library", "SMS");
  fs.mkdirSync(smsDir, { recursive: true });
  const smsPath = path.join(smsDir, "sms.db");
  const sms = new Database(smsPath);
  sms.exec(`
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, display_name TEXT);
    CREATE TABLE message (
      ROWID INTEGER PRIMARY KEY, text TEXT, date INTEGER, is_from_me INTEGER, handle_id INTEGER
    );
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, transfer_name TEXT);
    CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
    INSERT INTO chat (ROWID, chat_identifier) VALUES (9, 'chat-9');
    INSERT INTO message (ROWID, text, date, is_from_me, handle_id) VALUES (55, 'hi', 1, 1, 0);
    INSERT INTO chat_message_join (chat_id, message_id) VALUES (9, 55);
    INSERT INTO attachment (ROWID, filename, transfer_name)
      VALUES (1, 'Library/SMS/Attachments/zz/IMG_LINK.JPG', 'IMG_LINK.JPG');
    INSERT INTO message_attachment_join (message_id, attachment_id) VALUES (55, 1);
  `);
  sms.close();

  // Manifest.db so findManifestDbFile can locate sms.db
  const manifest = new Database(path.join(backupRoot, "Manifest.db"));
  const fileId = "aabbccddeeff00112233445566778899aabbccdd";
  const shard = path.join(backupRoot, fileId.slice(0, 2));
  fs.mkdirSync(shard, { recursive: true });
  fs.copyFileSync(smsPath, path.join(shard, fileId));
  manifest.exec(`
    CREATE TABLE Files (fileID TEXT, domain TEXT, relativePath TEXT, flags INTEGER);
    INSERT INTO Files VALUES ('${fileId}', 'HomeDomain', 'Library/SMS/sms.db', 1);
  `);
  manifest.close();

  const catalogDb = openCatalogDb(dataDir, "ios-link");
  insertCatalogMessageFile(catalogDb, {
    id: "file-link",
    name: "IMG_LINK.JPG",
    originPath: "Library/SMS/Attachments/zz/IMG_LINK.JPG",
    messageChatId: "0",
    messageId: null,
  });

  const { updated } = linkMessageAttachments(catalogDb, backupRoot, dataDir, "ios-link");
  assert.ok(updated >= 1);
  const stored = catalogDb
    .prepare(`SELECT message_chat_id, message_id FROM file WHERE id = ?`)
    .get("file-link") as { message_chat_id: string; message_id: string };
  assert.equal(stored.message_chat_id, "9");
  assert.equal(stored.message_id, "55");
  catalogDb.close();
});

test("resolveMessageOrigin prefers Android MMS timeline id over colliding SMS id", () => {
  const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm-and-msg-"));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-data-"));
  const dbPath = path.join(mediaRoot, "mmssms.db");
  const sms = new Database(dbPath);
  sms.exec(`
    CREATE TABLE threads (_id INTEGER PRIMARY KEY, recipient_ids TEXT);
    CREATE TABLE sms (_id INTEGER PRIMARY KEY, thread_id INTEGER, body TEXT, date INTEGER, type INTEGER, address TEXT);
    CREATE TABLE pdu (_id INTEGER PRIMARY KEY, thread_id INTEGER, date INTEGER, msg_box INTEGER);
    CREATE TABLE part (_id INTEGER PRIMARY KEY, mid INTEGER, _data TEXT, name TEXT, ct TEXT);
    INSERT INTO threads (_id, recipient_ids) VALUES (3, 'Bob');
    -- SMS and MMS share numeric id 10 in separate tables
    INSERT INTO sms (_id, thread_id, body, date, type, address)
      VALUES (10, 99, 'wrong thread sms', 1000, 1, '+1');
    INSERT INTO pdu (_id, thread_id, date, msg_box) VALUES (10, 3, 2000, 1);
    INSERT INTO part (_id, mid, _data, name, ct)
      VALUES (77, 10, '/data/media/photo.jpg', 'photo.jpg', 'image/jpeg');
  `);
  sms.close();

  const catalogDb = openCatalogDb(dataDir, "and-cat");
  insertCatalogMessageFile(catalogDb, {
    id: "file-mms",
    name: "photo.jpg",
    originPath: "/data/media/photo.jpg",
    messageChatId: "10",
    messageId: "10",
  });

  const origin = resolveMessageOrigin("file-mms", {
    backupRoot: mediaRoot,
    mediaRoot,
    catalogDb,
    persist: true,
  });
  assert.ok(origin);
  assert.equal(origin!.chatId, "3");
  assert.equal(origin!.messageId, "mms:10");

  const page = listChatMessages("99", {
    backupRoot: mediaRoot,
    mediaRoot,
    catalogDb,
    aroundFileId: "file-mms",
    limit: 20,
  });
  assert.ok(page.messages.some((m) => m.id === "mms:10"));
  assert.ok(page.messages.every((m) => m.id.startsWith("sms:") || m.id.startsWith("mms:")));
  catalogDb.close();
});
