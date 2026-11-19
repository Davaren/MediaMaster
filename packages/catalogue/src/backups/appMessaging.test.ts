import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import {
  detectRegisteredApps,
  isAppNamespacedChatId,
  listRegisteredAppChats,
  listRegisteredAppMessages,
  parseNamespacedId,
} from "./appMessaging.js";

test("parseNamespacedId and isAppNamespacedChatId", () => {
  assert.deepEqual(parseNamespacedId("wa:12"), { ns: "wa", id: "12" });
  assert.equal(isAppNamespacedChatId("wa:12"), true);
  assert.equal(isAppNamespacedChatId("42"), false);
  assert.equal(isAppNamespacedChatId("vault:foo"), false);
});

test("detects WhatsApp from msgstore and lists modern chats/messages", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-wa-"));
  try {
    const dbPath = path.join(root, "msgstore.db");
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE jid (_id INTEGER PRIMARY KEY, raw_string TEXT);
      CREATE TABLE chat (_id INTEGER PRIMARY KEY, jid_row_id INTEGER, subject TEXT, sort_timestamp INTEGER);
      CREATE TABLE message (
        _id INTEGER PRIMARY KEY, chat_row_id INTEGER, from_me INTEGER,
        timestamp INTEGER, text_data TEXT, message_type INTEGER
      );
      INSERT INTO jid VALUES (1, 'alice@s.whatsapp.net');
      INSERT INTO chat VALUES (10, 1, 'Alice', 1700000000000);
      INSERT INTO message VALUES (100, 10, 0, 1700000001000, 'hello', 0);
      INSERT INTO message VALUES (101, 10, 1, 1700000002000, 'hi back', 0);
    `);
    db.close();

    const apps = detectRegisteredApps({ backupRoot: root, mediaRoot: root });
    assert.ok(apps.some((a) => a.id === "whatsapp"));

    const chats = listRegisteredAppChats("whatsapp", { backupRoot: root, mediaRoot: root });
    assert.equal(chats.length, 1);
    assert.equal(chats[0]!.id, "wa:10");
    assert.equal(chats[0]!.title, "Alice");

    const msgs = listRegisteredAppMessages("wa:10", { backupRoot: root, mediaRoot: root });
    assert.equal(msgs.messages.length, 2);
    assert.equal(msgs.messages[0]!.text, "hello");
    assert.equal(msgs.messages[1]!.isFromMe, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Skype Conversations/Messages reader", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-skype-"));
  try {
    const pkg = path.join(root, "data", "com.skype.raider");
    fs.mkdirSync(pkg, { recursive: true });
    const dbPath = path.join(pkg, "main.db");
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE Conversations (id INTEGER PRIMARY KEY, displayname TEXT, last_activity_timestamp INTEGER);
      CREATE TABLE Messages (id INTEGER PRIMARY KEY, convo_id INTEGER, body_xml TEXT, timestamp INTEGER, author TEXT);
      INSERT INTO Conversations VALUES (1, 'Bob', 1700000);
      INSERT INTO Messages VALUES (5, 1, '<font>hey</font>', 1700001, 'bob');
    `);
    db.close();

    const chats = listRegisteredAppChats("skype", { backupRoot: root, mediaRoot: root });
    assert.ok(chats.some((c) => c.id === "skype:1"));
    const msgs = listRegisteredAppMessages("skype:1", { backupRoot: root, mediaRoot: root });
    assert.equal(msgs.messages[0]!.text, "hey");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
