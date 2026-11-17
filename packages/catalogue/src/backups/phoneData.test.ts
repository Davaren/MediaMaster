import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { phoneBrowserPayload } from "./phoneBrowser.js";
import {
  getPhoneCalendarEvent,
  getPhoneContact,
  getPhoneNote,
  listChatMedia,
  listChatMessages,
  listPhoneCategory,
} from "./phoneData.js";

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeManifestPointingTo(backupRoot: string, relativePath: string, fileId: string): void {
  const mdb = new Database(path.join(backupRoot, "Manifest.db"));
  mdb.exec(`
    CREATE TABLE Files (
      fileID TEXT PRIMARY KEY,
      domain TEXT,
      relativePath TEXT,
      flags INTEGER,
      file BLOB
    );
  `);
  mdb
    .prepare(
      `INSERT INTO Files(fileID, domain, relativePath, flags) VALUES (?, ?, ?, 1)`,
    )
    .run(fileId, "HomeDomain", relativePath);
  mdb.close();
  fs.writeFileSync(path.join(backupRoot, "Status.plist"), "<plist></plist>");
  const shard = path.join(backupRoot, fileId.slice(0, 2));
  fs.mkdirSync(shard, { recursive: true });
}

function placeDb(backupRoot: string, fileId: string, build: (db: Database.Database) => void): string {
  const shard = path.join(backupRoot, fileId.slice(0, 2));
  fs.mkdirSync(shard, { recursive: true });
  const disk = path.join(shard, fileId);
  const db = new Database(disk);
  build(db);
  db.close();
  return disk;
}

test("iOS chat.db: chat-table threads, attributedBody, and category lists", () => {
  const root = tmpDir("mm-ios-chat-");
  const smsId = "a".repeat(40);
  writeManifestPointingTo(root, "Library/SMS/chat.db", smsId);

  placeDb(root, smsId, (db) => {
    db.exec(`
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
      CREATE TABLE chat (
        ROWID INTEGER PRIMARY KEY,
        chat_identifier TEXT,
        display_name TEXT
      );
      CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);
      CREATE TABLE message (
        ROWID INTEGER PRIMARY KEY,
        text TEXT,
        attributedBody BLOB,
        handle_id INTEGER,
        is_from_me INTEGER,
        date INTEGER,
        service TEXT
      );
      CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
      CREATE TABLE attachment (
        ROWID INTEGER PRIMARY KEY,
        filename TEXT,
        transfer_name TEXT,
        mime_type TEXT
      );
    `);
    db.prepare(`INSERT INTO handle(ROWID, id) VALUES (1, '+15551212')`).run();
    db.prepare(
      `INSERT INTO chat(ROWID, chat_identifier, display_name) VALUES (10, '+15551212', '')`,
    ).run();
    db.prepare(`INSERT INTO chat_handle_join(chat_id, handle_id) VALUES (10, 1)`).run();
    const body = "Only in attributedBody";
    const attr = Buffer.concat([
      Buffer.from("NSString"),
      Buffer.from([body.length]),
      Buffer.from(body, "utf8"),
    ]);
    db.prepare(
      `INSERT INTO message(ROWID, text, attributedBody, handle_id, is_from_me, date, service)
       VALUES (1, NULL, ?, 1, 0, 700000000, 'iMessage')`,
    ).run(attr);
    db.prepare(
      `INSERT INTO message(ROWID, text, attributedBody, handle_id, is_from_me, date, service)
       VALUES (2, 'Plain hello', NULL, 1, 1, 700000100, 'iMessage')`,
    ).run();
    db.prepare(`INSERT INTO chat_message_join(chat_id, message_id, message_date) VALUES (10, 1, 700000000)`).run();
    db.prepare(`INSERT INTO chat_message_join(chat_id, message_id, message_date) VALUES (10, 2, 700000100)`).run();
    db.prepare(
      `INSERT INTO attachment(ROWID, filename, transfer_name, mime_type)
       VALUES (5, '/var/mobile/Library/SMS/Attachments/img.jpg', 'img.jpg', 'image/jpeg')`,
    ).run();
    db.prepare(`INSERT INTO message_attachment_join(message_id, attachment_id) VALUES (2, 5)`).run();
    db.prepare(
      `INSERT INTO chat(ROWID, chat_identifier, display_name) VALUES (11, 'other@example.com', 'Other')`,
    ).run();
    db.prepare(
      `INSERT INTO message(ROWID, text, attributedBody, handle_id, is_from_me, date, service)
       VALUES (3, 'elsewhere', NULL, 1, 0, 700000200, 'iMessage')`,
    ).run();
    db.prepare(`INSERT INTO chat_message_join(chat_id, message_id, message_date) VALUES (11, 3, 700000200)`).run();
    db.prepare(
      `INSERT INTO attachment(ROWID, filename, transfer_name, mime_type)
       VALUES (6, '/var/mobile/Library/SMS/Attachments/other.png', 'other.png', 'image/png')`,
    ).run();
    db.prepare(`INSERT INTO message_attachment_join(message_id, attachment_id) VALUES (3, 6)`).run();
  });

  // Contacts (modern ZABCD)
  const abId = "b".repeat(40);
  const mdb = new Database(path.join(root, "Manifest.db"));
  mdb
    .prepare(`INSERT INTO Files(fileID, domain, relativePath, flags) VALUES (?, ?, ?, 1)`)
    .run(abId, "HomeDomain", "Library/AddressBook/AddressBook.sqlitedb");
  mdb.close();
  placeDb(root, abId, (db) => {
    db.exec(`
      CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME TEXT, ZLASTNAME TEXT);
      CREATE TABLE ZABCDPHONENUMBER (ZOWNER INTEGER, ZFULLNUMBER TEXT);
    `);
    db.prepare(`INSERT INTO ZABCDRECORD(Z_PK, ZFIRSTNAME, ZLASTNAME) VALUES (1, 'Ada', 'Lovelace')`).run();
    db.prepare(`INSERT INTO ZABCDPHONENUMBER(ZOWNER, ZFULLNUMBER) VALUES (1, '+15551212')`).run();
  });

  // Calendar Core Data + calls + safari + notes + mail + voicemail
  const calId = "c".repeat(40);
  {
    const m = new Database(path.join(root, "Manifest.db"));
    m.prepare(`INSERT INTO Files(fileID, domain, relativePath, flags) VALUES (?, ?, ?, 1)`)
      .run(calId, "HomeDomain", "Library/Calendar/Calendar.sqlitedb");
    m.close();
  }
  placeDb(root, calId, (db) => {
    db.exec(`
      CREATE TABLE ZCALENDARITEM (
        Z_PK INTEGER PRIMARY KEY,
        ZTITLE TEXT,
        ZSTARTDATE REAL,
        ZENDDATE REAL,
        ZLOCATION TEXT,
        ZNOTES TEXT,
        ZALLDAY INTEGER
      );
    `);
    db.prepare(
      `INSERT INTO ZCALENDARITEM(Z_PK, ZTITLE, ZSTARTDATE, ZENDDATE, ZLOCATION, ZNOTES, ZALLDAY)
       VALUES (1, 'Ship day', 700000000, 700003600, 'Dock 3', 'Bring cake', 0)`,
    ).run();
  });

  const callId = "d".repeat(40);
  {
    const m = new Database(path.join(root, "Manifest.db"));
    m.prepare(`INSERT INTO Files(fileID, domain, relativePath, flags) VALUES (?, ?, ?, 1)`)
      .run(callId, "HomeDomain", "Library/CallHistoryDB/CallHistory.storedata");
    m.close();
  }
  placeDb(root, callId, (db) => {
    db.exec(`CREATE TABLE ZCALLRECORD (Z_PK INTEGER PRIMARY KEY, ZADDRESS TEXT, ZDATE REAL, ZDURATION REAL);`);
    db.prepare(`INSERT INTO ZCALLRECORD(Z_PK, ZADDRESS, ZDATE, ZDURATION) VALUES (1, '+15551212', 700000000, 42)`).run();
  });

  const histId = "e".repeat(40);
  {
    const m = new Database(path.join(root, "Manifest.db"));
    m.prepare(`INSERT INTO Files(fileID, domain, relativePath, flags) VALUES (?, ?, ?, 1)`)
      .run(histId, "HomeDomain", "Library/Safari/History.db");
    m.close();
  }
  placeDb(root, histId, (db) => {
    db.exec(`CREATE TABLE history_items (id INTEGER PRIMARY KEY, title TEXT, url TEXT);`);
    db.prepare(`INSERT INTO history_items(id, title, url) VALUES (1, 'Example', 'https://example.com')`).run();
  });

  const noteId = "f".repeat(40);
  {
    const m = new Database(path.join(root, "Manifest.db"));
    m.prepare(`INSERT INTO Files(fileID, domain, relativePath, flags) VALUES (?, ?, ?, 1)`)
      .run(noteId, "HomeDomain", "Library/Notes/notes.sqlite");
    m.close();
  }
  placeDb(root, noteId, (db) => {
    db.exec(`
      CREATE TABLE ZNOTE (
        Z_PK INTEGER PRIMARY KEY,
        ZTITLE TEXT,
        ZMODIFICATIONDATE REAL,
        ZBODY INTEGER
      );
      CREATE TABLE ZNOTEBODY (Z_PK INTEGER PRIMARY KEY, ZCONTENT TEXT);
    `);
    db.prepare(`INSERT INTO ZNOTEBODY(Z_PK, ZCONTENT) VALUES (1, '<p>Hello <b>legacy</b></p>')`).run();
    db.prepare(
      `INSERT INTO ZNOTE(Z_PK, ZTITLE, ZMODIFICATIONDATE, ZBODY) VALUES (1, 'Legacy note', 700000000, 1)`,
    ).run();
  });

  const mailId = "1".repeat(40);
  {
    const m = new Database(path.join(root, "Manifest.db"));
    m.prepare(`INSERT INTO Files(fileID, domain, relativePath, flags) VALUES (?, ?, ?, 1)`)
      .run(mailId, "HomeDomain", "Library/Mail/EnvelopeIndex");
    m.close();
  }
  placeDb(root, mailId, (db) => {
    db.exec(`CREATE TABLE messages (subject TEXT, sender TEXT, date_sent REAL);`);
    db.prepare(`INSERT INTO messages(subject, sender, date_sent) VALUES ('Hi', 'a@b.com', 700000000)`).run();
  });

  const vmId = "2".repeat(40);
  {
    const m = new Database(path.join(root, "Manifest.db"));
    m.prepare(`INSERT INTO Files(fileID, domain, relativePath, flags) VALUES (?, ?, ?, 1)`)
      .run(vmId, "HomeDomain", "Library/Voicemail/voicemail.db");
    m.close();
  }
  placeDb(root, vmId, (db) => {
    db.exec(`CREATE TABLE voicemail (ROWID INTEGER PRIMARY KEY, sender TEXT, date REAL);`);
    db.prepare(`INSERT INTO voicemail(ROWID, sender, date) VALUES (1, '+15551212', 700000000)`).run();
  });

  const opts = { backupRoot: root, mediaRoot: root, kind: "ios" as const };
  const payload = phoneBrowserPayload(null, root, "ios");
  const available = Object.fromEntries(payload.categories.map((c) => [c.id, c.available]));
  assert.equal(available.messages, true);
  assert.equal(available.contacts, true);
  assert.equal(available.calendar, true);
  assert.equal(available.calls, true);
  assert.equal(available.web, true);
  assert.equal(available.notes, true);
  assert.equal(available.email, true);
  assert.equal(available.voicemail, true);

  const chats = listPhoneCategory("messages", opts);
  assert.equal(chats.length, 2);
  const adaChat = chats.find((c) => c.id === "10");
  assert.ok(adaChat);
  assert.match(adaChat!.title, /Ada|15551212/);
  assert.ok(chats.some((c) => c.id === "11"));

  const searched = listPhoneCategory("messages", { ...opts, search: "Ada" });
  assert.ok(searched.length >= 1);

  const thread = listChatMessages("10", opts);
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[0]!.text, "Only in attributedBody");
  assert.equal(thread.messages[0]!.partyName, "Ada Lovelace");
  assert.equal(thread.messages[1]!.text, "Plain hello");
  assert.equal(thread.messages[1]!.attachments.length, 1);
  assert.equal(thread.messages[1]!.attachments[0]!.fileName, "img.jpg");

  const media = listChatMedia("10", opts);
  assert.equal(media.items.length, 1);
  assert.equal(media.items[0]!.fileName, "img.jpg");
  assert.equal(media.items[0]!.messageId, "2");
  assert.equal(media.items[0]!.kind, "image");
  const otherMedia = listChatMedia("11", opts);
  assert.equal(otherMedia.items.length, 1);
  assert.equal(otherMedia.items[0]!.fileName, "other.png");
  assert.ok(!media.items.some((i) => i.fileName === "other.png"));

  assert.ok(listPhoneCategory("contacts", opts).some((c) => c.title.includes("Ada")));
  assert.ok(listPhoneCategory("calendar", opts).some((c) => c.title === "Ship day"));
  assert.ok(listPhoneCategory("calls", opts).some((c) => c.title.includes("15551212")));
  assert.ok(listPhoneCategory("web", opts).some((c) => c.title === "Example"));
  assert.ok(listPhoneCategory("notes", opts).some((c) => c.title === "Legacy note"));
  assert.ok(listPhoneCategory("email", opts).some((c) => c.title === "Hi"));
  assert.ok(listPhoneCategory("voicemail", opts).some((c) => c.title.includes("15551212")));

  const ada = getPhoneContact("1", opts);
  assert.ok(ada);
  assert.equal(ada!.displayName, "Ada Lovelace");
  assert.ok(ada!.phones.some((p) => p.value.includes("15551212")));
  assert.ok(ada!.chats.some((c) => c.id === "10"));
  assert.ok(ada!.media.some((m) => m.fileName === "img.jpg" && m.chatId === "10"));
  assert.equal(getPhoneContact("999", opts), null);

  const note = getPhoneNote("1", opts);
  assert.ok(note);
  assert.equal(note!.title, "Legacy note");
  assert.match(note!.text, /Hello/);
  assert.match(note!.html, /legacy/i);
  assert.equal(getPhoneNote("999", opts), null);

  const event = getPhoneCalendarEvent("1", opts);
  assert.ok(event);
  assert.equal(event!.title, "Ship day");
  assert.equal(event!.location, "Dock 3");
  assert.match(event!.notes || "", /Bring cake/);
  assert.ok(event!.fields.some((f) => f.label === "Location" && f.value === "Dock 3"));
  assert.equal(getPhoneCalendarEvent("999", opts), null);

  fs.rmSync(root, { recursive: true, force: true });
});

test("ABPerson contact detail returns fields and empty chats when unmatched", () => {
  const root = tmpDir("mm-abperson-contact-");
  const abId = "a".repeat(40);
  writeManifestPointingTo(root, "Library/AddressBook/AddressBook.sqlitedb", abId);
  placeDb(root, abId, (db) => {
    db.exec(`
      CREATE TABLE ABPerson (
        ROWID INTEGER PRIMARY KEY,
        First TEXT,
        Middle TEXT,
        Last TEXT,
        Organization TEXT,
        Nickname TEXT,
        Note TEXT
      );
      CREATE TABLE ABMultiValue (
        record_id INTEGER,
        property INTEGER,
        value TEXT,
        label INTEGER
      );
      CREATE TABLE ABMultiValueLabel (value TEXT);
    `);
    db.prepare(`INSERT INTO ABMultiValueLabel(ROWID, value) VALUES (1, '_$!<Mobile>!$_')`).run();
    db.prepare(`INSERT INTO ABMultiValueLabel(ROWID, value) VALUES (2, '_$!<Home>!$_')`).run();
    db.prepare(
      `INSERT INTO ABPerson(ROWID, First, Middle, Last, Organization, Nickname, Note)
       VALUES (7, 'Grace', 'M', 'Hopper', 'Navy', 'Amazing Grace', 'Compiler notes')`,
    ).run();
    db.prepare(
      `INSERT INTO ABMultiValue(record_id, property, value, label) VALUES (7, 3, '+15550001111', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO ABMultiValue(record_id, property, value, label) VALUES (7, 4, 'grace@example.com', 2)`,
    ).run();
  });
  const detail = getPhoneContact("7", { backupRoot: root, mediaRoot: root, kind: "ios" });
  assert.ok(detail);
  assert.equal(detail!.displayName, "Grace M Hopper");
  assert.ok(detail!.phones.some((p) => p.label === "Mobile" && p.value === "+15550001111"));
  assert.ok(detail!.emails.some((p) => p.label === "Home" && p.value === "grace@example.com"));
  assert.ok(detail!.fields.some((f) => f.label === "Organization" && f.value === "Navy"));
  assert.ok(detail!.fields.some((f) => f.label === "Note" && f.value === "Compiler notes"));
  assert.equal(detail!.chats.length, 0);
  assert.equal(detail!.media.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test("Android contact detail matches mmssms thread media", () => {
  const root = tmpDir("mm-android-contact-detail-");
  const contactsDir = path.join(root, "data", "com.android.providers.contacts", "databases");
  fs.mkdirSync(contactsDir, { recursive: true });
  {
    const db = new Database(path.join(contactsDir, "contacts2.db"));
    db.exec(`
      CREATE TABLE contacts (_id INTEGER PRIMARY KEY, display_name TEXT);
      CREATE TABLE raw_contacts (_id INTEGER PRIMARY KEY, contact_id INTEGER);
      CREATE TABLE data (_id INTEGER PRIMARY KEY, raw_contact_id INTEGER, mimetype TEXT, data1 TEXT, data2 TEXT);
    `);
    db.prepare(`INSERT INTO contacts(_id, display_name) VALUES (3, 'Sam Sender')`).run();
    db.prepare(`INSERT INTO raw_contacts(_id, contact_id) VALUES (30, 3)`).run();
    db.prepare(
      `INSERT INTO data(_id, raw_contact_id, mimetype, data1, data2)
       VALUES (1, 30, 'vnd.android.cursor.item/phone_v2', '5551000', 'Mobile')`,
    ).run();
    db.close();
  }
  const smsDir = path.join(root, "data", "com.android.providers.telephony", "databases");
  fs.mkdirSync(smsDir, { recursive: true });
  {
    const db = new Database(path.join(smsDir, "mmssms.db"));
    db.exec(`
      CREATE TABLE threads (_id INTEGER PRIMARY KEY, recipient_ids TEXT);
      CREATE TABLE sms (
        _id INTEGER PRIMARY KEY, thread_id INTEGER, body TEXT, date INTEGER, type INTEGER, address TEXT
      );
      CREATE TABLE pdu (
        _id INTEGER PRIMARY KEY, thread_id INTEGER, date INTEGER, msg_box INTEGER
      );
      CREATE TABLE part (
        _id INTEGER PRIMARY KEY, mid INTEGER, ct TEXT, name TEXT, cl TEXT, text TEXT, _data TEXT
      );
      CREATE TABLE addr (_id INTEGER PRIMARY KEY, msg_id INTEGER, address TEXT, type INTEGER);
    `);
    db.prepare(`INSERT INTO threads(_id, recipient_ids) VALUES (7, '5551000')`).run();
    db.prepare(
      `INSERT INTO sms(_id, thread_id, body, date, type, address) VALUES (1, 7, 'hi', 1000, 1, '5551000')`,
    ).run();
    db.prepare(`INSERT INTO pdu(_id, thread_id, date, msg_box) VALUES (9, 7, 2, 1)`).run();
    db.prepare(
      `INSERT INTO part(_id, mid, ct, name, cl, text, _data)
       VALUES (11, 9, 'image/jpeg', 'pic.jpg', 'pic.jpg', NULL, '/data/pic.jpg')`,
    ).run();
    db.prepare(`INSERT INTO addr(_id, msg_id, address, type) VALUES (1, 9, '5551000', 137)`).run();
    db.close();
  }
  const detail = getPhoneContact("3", { backupRoot: root, mediaRoot: root, kind: "android_tree" });
  assert.ok(detail);
  assert.equal(detail!.displayName, "Sam Sender");
  assert.ok(detail!.phones.some((p) => p.value === "5551000"));
  assert.ok(detail!.chats.some((c) => c.id === "7"));
  assert.ok(detail!.media.some((m) => m.fileName === "pic.jpg" && m.chatId === "7"));
  fs.rmSync(root, { recursive: true, force: true });
});

test("iOS legacy handle-only sms.db still lists by handle_id", () => {
  const root = tmpDir("mm-ios-legacy-sms-");
  const smsId = "aabbccddeeff00112233445566778899aabbccdd";
  writeManifestPointingTo(root, "Library/SMS/sms.db", smsId);
  placeDb(root, smsId, (db) => {
    db.exec(`
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
      CREATE TABLE message (
        ROWID INTEGER PRIMARY KEY,
        text TEXT,
        handle_id INTEGER,
        is_from_me INTEGER,
        date INTEGER,
        service TEXT
      );
    `);
    db.prepare(`INSERT INTO handle(ROWID, id) VALUES (3, 'bob@example.com')`).run();
    db.prepare(
      `INSERT INTO message(ROWID, text, handle_id, is_from_me, date, service)
       VALUES (1, 'yo', 3, 0, 100, 'SMS')`,
    ).run();
  });
  const chats = listPhoneCategory("messages", { backupRoot: root, mediaRoot: root });
  assert.equal(chats[0]!.id, "3");
  const msgs = listChatMessages("3", { backupRoot: root, mediaRoot: root });
  assert.equal(msgs.messages[0]!.text, "yo");
  fs.rmSync(root, { recursive: true, force: true });
});

test("older iOS chat table without display_name still lists chats", () => {
  const root = tmpDir("mm-ios-old-chat-");
  const smsId = "c".repeat(40);
  writeManifestPointingTo(root, "Library/SMS/sms.db", smsId);
  placeDb(root, smsId, (db) => {
    db.exec(`
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
      CREATE TABLE chat (
        ROWID INTEGER PRIMARY KEY,
        chat_identifier TEXT,
        room_name TEXT
      );
      CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
      CREATE TABLE message (
        ROWID INTEGER PRIMARY KEY,
        text TEXT,
        handle_id INTEGER,
        is_from_me INTEGER,
        date INTEGER
      );
    `);
    db.prepare(`INSERT INTO handle(ROWID, id) VALUES (1, '+18322668274')`).run();
    db.prepare(`INSERT INTO handle(ROWID, id) VALUES (2, '+13616604922')`).run();
    db.prepare(
      `INSERT INTO chat(ROWID, chat_identifier, room_name) VALUES (1, '+18322668274', NULL)`,
    ).run();
    db.prepare(`INSERT INTO chat_handle_join(chat_id, handle_id) VALUES (1, 1)`).run();
    db.prepare(
      `INSERT INTO message(ROWID, text, handle_id, is_from_me, date) VALUES (1, 'hello there', 1, 0, 50)`,
    ).run();
    db.prepare(`INSERT INTO chat_message_join(chat_id, message_id) VALUES (1, 1)`).run();
    db.prepare(
      `INSERT INTO chat(ROWID, chat_identifier, room_name) VALUES (2, 'chat999', 'chat999')`,
    ).run();
    db.prepare(`INSERT INTO chat_handle_join(chat_id, handle_id) VALUES (2, 1)`).run();
    db.prepare(`INSERT INTO chat_handle_join(chat_id, handle_id) VALUES (2, 2)`).run();
    db.prepare(
      `INSERT INTO message(ROWID, text, handle_id, is_from_me, date) VALUES (2, 'group hi', 2, 1, 80)`,
    ).run();
    db.prepare(`INSERT INTO chat_message_join(chat_id, message_id) VALUES (2, 2)`).run();
  });
  const chats = listPhoneCategory("messages", { backupRoot: root, mediaRoot: root, kind: "ios_legacy" });
  assert.equal(chats.length, 2);
  assert.equal(chats[0]!.id, "2");
  assert.match(chats[0]!.title, /\+18322668274/);
  assert.match(chats[0]!.title, /\+13616604922/);
  assert.equal(chats[0]!.subtitle, "group hi");
  assert.equal(chats[1]!.title, "+18322668274");
  assert.equal(chats[1]!.subtitle, "hello there");
  const thread = listChatMessages("1", { backupRoot: root, mediaRoot: root });
  assert.equal(thread.messages[0]!.text, "hello there");
  fs.rmSync(root, { recursive: true, force: true });
});

test("pre-iOS6 Madrid/msg_group sms.db lists SMS and iMessage chats", () => {
  const root = tmpDir("mm-ios-madrid-");
  const smsId = "d".repeat(40);
  writeManifestPointingTo(root, "Library/SMS/sms.db", smsId);
  placeDb(root, smsId, (db) => {
    db.exec(`
      CREATE TABLE msg_group (
        ROWID INTEGER PRIMARY KEY,
        type INTEGER,
        newest_message INTEGER,
        unread_count INTEGER,
        hash INTEGER
      );
      CREATE TABLE group_member (
        ROWID INTEGER PRIMARY KEY,
        group_id INTEGER,
        address TEXT,
        country TEXT
      );
      CREATE TABLE madrid_chat (
        ROWID INTEGER PRIMARY KEY,
        chat_identifier TEXT,
        room_name TEXT,
        service_name TEXT
      );
      CREATE TABLE message (
        ROWID INTEGER PRIMARY KEY,
        address TEXT,
        date INTEGER,
        text TEXT,
        flags INTEGER,
        group_id INTEGER,
        is_madrid INTEGER,
        madrid_handle TEXT,
        madrid_roomname TEXT,
        madrid_flags INTEGER,
        madrid_service TEXT,
        madrid_attributedBody BLOB
      );
    `);
    db.prepare(`INSERT INTO msg_group(ROWID, type, newest_message, unread_count, hash) VALUES (10, 0, 2, 0, 1)`).run();
    db.prepare(`INSERT INTO group_member(ROWID, group_id, address) VALUES (1, 10, '+15551212')`).run();
    db.prepare(
      `INSERT INTO message(ROWID, address, date, text, flags, group_id, is_madrid)
       VALUES (1, '+15551212', 1300000000, 'sms hi', 2, 10, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO message(ROWID, address, date, text, flags, group_id, is_madrid)
       VALUES (2, '+15551212', 1300000100, 'sms bye', 3, 10, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO madrid_chat(ROWID, chat_identifier, room_name, service_name)
       VALUES (5, '+15559876', NULL, 'Madrid')`,
    ).run();
    db.prepare(
      `INSERT INTO message(ROWID, address, date, text, flags, group_id, is_madrid, madrid_handle, madrid_flags, madrid_service)
       VALUES (3, NULL, 343000000, 'imessage hi', 0, 0, 1, '+15559876', 12289, 'iMessage')`,
    ).run();
    db.prepare(
      `INSERT INTO message(ROWID, address, date, text, flags, group_id, is_madrid, madrid_handle, madrid_flags, madrid_service)
       VALUES (4, NULL, 343000100, 'imessage reply', 0, 0, 1, '+15559876', 36869, 'iMessage')`,
    ).run();
  });

  const chats = listPhoneCategory("messages", {
    backupRoot: root,
    mediaRoot: root,
    kind: "ios_legacy",
  });
  assert.equal(chats.length, 2);
  const smsChat = chats.find((c) => c.id === "g-10");
  const imChat = chats.find((c) => c.id === "m-5");
  assert.ok(smsChat);
  assert.equal(smsChat!.title, "+15551212");
  assert.equal(smsChat!.subtitle, "sms bye");
  assert.ok(imChat);
  assert.equal(imChat!.title, "+15559876");

  const smsThread = listChatMessages("g-10", { backupRoot: root, mediaRoot: root });
  assert.equal(smsThread.messages.length, 2);
  assert.equal(smsThread.messages[0]!.text, "sms hi");
  assert.equal(smsThread.messages[0]!.isFromMe, false);
  assert.equal(smsThread.messages[1]!.text, "sms bye");
  assert.equal(smsThread.messages[1]!.isFromMe, true);
  assert.ok((smsThread.messages[0]!.dateMs ?? 0) > 1e12);

  const imThread = listChatMessages("m-5", { backupRoot: root, mediaRoot: root });
  assert.equal(imThread.messages.length, 2);
  assert.equal(imThread.messages[0]!.isFromMe, false);
  assert.equal(imThread.messages[1]!.isFromMe, true);
  assert.equal(imThread.messages[1]!.service, "iMessage");

  // Encoded / legacy colon ids still resolve.
  assert.equal(listChatMessages("m%3A5", { backupRoot: root, mediaRoot: root }).messages.length, 2);
  assert.equal(listChatMessages("g:10", { backupRoot: root, mediaRoot: root }).messages.length, 2);

  fs.rmSync(root, { recursive: true, force: true });
});

test("Android mmssms merges MMS and SMS; call/calendar/browser work", () => {
  const root = tmpDir("mm-android-tree-");
  const dbPath = path.join(root, "data", "com.android.providers.telephony", "databases");
  fs.mkdirSync(dbPath, { recursive: true });
  const smsPath = path.join(dbPath, "mmssms.db");
  {
    const db = new Database(smsPath);
    db.exec(`
      CREATE TABLE threads (_id INTEGER PRIMARY KEY, recipient_ids TEXT);
      CREATE TABLE sms (
        _id INTEGER PRIMARY KEY, thread_id INTEGER, body TEXT, date INTEGER, type INTEGER, address TEXT
      );
      CREATE TABLE pdu (
        _id INTEGER PRIMARY KEY, thread_id INTEGER, date INTEGER, msg_box INTEGER
      );
      CREATE TABLE part (
        _id INTEGER PRIMARY KEY, mid INTEGER, ct TEXT, name TEXT, cl TEXT, text TEXT, _data TEXT
      );
      CREATE TABLE addr (_id INTEGER PRIMARY KEY, msg_id INTEGER, address TEXT, type INTEGER);
    `);
    db.prepare(`INSERT INTO threads(_id, recipient_ids) VALUES (7, '5551000')`).run();
    db.prepare(
      `INSERT INTO sms(_id, thread_id, body, date, type, address) VALUES (1, 7, 'sms hi', 1700000000000, 1, '5551000')`,
    ).run();
    db.prepare(`INSERT INTO pdu(_id, thread_id, date, msg_box) VALUES (20, 7, 1700000001000, 1)`).run();
    db.prepare(
      `INSERT INTO part(_id, mid, ct, name, text, _data) VALUES (30, 20, 'text/plain', NULL, 'mms body', NULL)`,
    ).run();
    db.prepare(
      `INSERT INTO part(_id, mid, ct, name, text, _data)
       VALUES (31, 20, 'image/jpeg', 'pic.jpg', NULL, '/data/pic.jpg')`,
    ).run();
    db.prepare(`INSERT INTO addr(msg_id, address, type) VALUES (20, '5551000', 151)`).run();
    db.close();
  }

  const callDir = path.join(root, "data", "com.android.providers.contacts", "databases");
  fs.mkdirSync(callDir, { recursive: true });
  {
    const db = new Database(path.join(callDir, "calllog.db"));
    db.exec(`
      CREATE TABLE calls (
        _id INTEGER PRIMARY KEY, number TEXT, date INTEGER, duration INTEGER, type INTEGER, name TEXT
      );
    `);
    db.prepare(
      `INSERT INTO calls(_id, number, date, duration, type, name)
       VALUES (1, '5551000', 1700000002000, 12, 2, 'Sam')`,
    ).run();
    db.close();
  }

  {
    const db = new Database(path.join(root, "calendar.db"));
    db.exec(`
      CREATE TABLE Events (
        _id INTEGER PRIMARY KEY,
        title TEXT,
        dtstart INTEGER,
        dtend INTEGER,
        eventLocation TEXT,
        description TEXT,
        allDay INTEGER
      );
    `);
    db.prepare(
      `INSERT INTO Events(_id, title, dtstart, dtend, eventLocation, description, allDay)
       VALUES (1, 'Standup', 1700000003000, 1700000006000, 'Room A', 'Daily sync', 0)`,
    ).run();
    db.close();
  }

  {
    const db = new Database(path.join(root, "browser2.db"));
    db.exec(`
      CREATE TABLE bookmarks (
        _id INTEGER PRIMARY KEY, title TEXT, url TEXT, bookmark INTEGER
      );
    `);
    db.prepare(
      `INSERT INTO bookmarks(_id, title, url, bookmark) VALUES (1, 'News', 'https://news.test', 0)`,
    ).run();
    db.close();
  }

  const opts = { backupRoot: root, mediaRoot: root, kind: "android_tree" as const };
  const payload = phoneBrowserPayload(null, root, "android_tree");
  assert.equal(payload.categories.find((c) => c.id === "messages")?.available, true);
  assert.equal(payload.categories.find((c) => c.id === "calls")?.available, true);

  const chats = listPhoneCategory("messages", opts);
  assert.ok(chats.some((c) => c.id === "7"));

  const thread = listChatMessages("7", opts);
  assert.ok(thread.messages.some((m) => m.text === "sms hi"));
  assert.ok(thread.messages.some((m) => m.text === "mms body"));
  const mms = thread.messages.find((m) => m.text === "mms body");
  assert.ok(mms?.attachments.some((a) => a.fileName === "pic.jpg"));

  const media = listChatMedia("7", opts);
  assert.equal(media.items.length, 1);
  assert.equal(media.items[0]!.fileName, "pic.jpg");
  assert.equal(media.items[0]!.messageId, "mms:20");
  assert.equal(media.items[0]!.kind, "image");
  assert.equal(listChatMedia("999", opts).items.length, 0);

  const calls = listPhoneCategory("calls", opts);
  assert.ok(calls.some((c) => c.title === "Sam" && c.subtitle?.includes("outgoing")));

  const cal = listPhoneCategory("calendar", opts);
  assert.ok(cal.some((c) => c.title === "Standup"));
  const calDetail = getPhoneCalendarEvent("1", opts);
  assert.ok(calDetail);
  assert.equal(calDetail!.location, "Room A");
  assert.equal(calDetail!.notes, "Daily sync");

  const web = listPhoneCategory("web", opts);
  assert.ok(web.some((c) => c.title === "News"));

  fs.rmSync(root, { recursive: true, force: true });
});

test("Google Messages bugle_db lists conversations and pages messages", () => {
  const root = tmpDir("mm-bugle-");
  const dbPath = path.join(root, "bugle_db");
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE conversations (_id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE participants (_id INTEGER PRIMARY KEY, is_self INTEGER);
    CREATE TABLE messages (
      _id INTEGER PRIMARY KEY,
      conversation_id INTEGER,
      text TEXT,
      received_timestamp INTEGER,
      sender_id INTEGER
    );
    CREATE TABLE parts (
      _id INTEGER PRIMARY KEY,
      message_id INTEGER,
      text TEXT,
      content_type TEXT,
      name TEXT
    );
  `);
  db.prepare(`INSERT INTO conversations(_id, name) VALUES (1, 'Group')`).run();
  db.prepare(`INSERT INTO participants(_id, is_self) VALUES (9, 1)`).run();
  db.prepare(`INSERT INTO participants(_id, is_self) VALUES (8, 0)`).run();
  db.prepare(
    `INSERT INTO messages(_id, conversation_id, text, received_timestamp, sender_id)
     VALUES (1, 1, 'hi', 1700000000000, 8)`,
  ).run();
  db.prepare(
    `INSERT INTO messages(_id, conversation_id, text, received_timestamp, sender_id)
     VALUES (2, 1, NULL, 1700000001000, 9)`,
  ).run();
  db.prepare(
    `INSERT INTO parts(_id, message_id, text, content_type) VALUES (1, 2, 'from parts', 'text/plain')`,
  ).run();
  db.close();

  const opts = { backupRoot: root, mediaRoot: root };
  const chats = listPhoneCategory("messages", opts);
  assert.equal(chats[0]!.title, "Group");
  const msgs = listChatMessages("1", opts);
  assert.equal(msgs.messages.length, 2);
  assert.equal(msgs.messages[0]!.text, "hi");
  assert.equal(msgs.messages[0]!.isFromMe, false);
  assert.equal(msgs.messages[1]!.text, "from parts");
  assert.equal(msgs.messages[1]!.isFromMe, true);

  // Image part only (text/plain parts are excluded from media gallery)
  {
    const reopen = new Database(dbPath);
    reopen
      .prepare(
        `INSERT INTO parts(_id, message_id, text, content_type, name)
         VALUES (2, 1, NULL, 'image/jpeg', 'snap.jpg')`,
      )
      .run();
    reopen.close();
  }
  const media = listChatMedia("1", opts);
  assert.equal(media.items.length, 1);
  assert.equal(media.items[0]!.fileName, "snap.jpg");
  assert.equal(media.items[0]!.messageId, "1");

  fs.rmSync(root, { recursive: true, force: true });
});

test("Chrome History urls table is read for web category", () => {
  const root = tmpDir("mm-chrome-");
  const db = new Database(path.join(root, "History"));
  db.exec(`
    CREATE TABLE urls (
      id INTEGER PRIMARY KEY, title TEXT, url TEXT, last_visit_time INTEGER
    );
  `);
  // Chrome epoch microseconds for a recent-ish time
  db.prepare(
    `INSERT INTO urls(id, title, url, last_visit_time)
     VALUES (1, 'Docs', 'https://docs.test', 13300000000000000)`,
  ).run();
  db.close();

  const items = listPhoneCategory("web", { backupRoot: root, mediaRoot: root });
  assert.equal(items[0]!.title, "Docs");
  assert.ok(items[0]!.dateMs && items[0]!.dateMs > 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test("encrypted android_ab without extract marks all categories unavailable", () => {
  const root = tmpDir("mm-ab-locked-");
  const ab = path.join(root, "backup.ab");
  fs.writeFileSync(ab, "ANDROID BACKUP\n5\n1\nAES-256\n");
  const payload = phoneBrowserPayload(null, root, "android_ab", root, "cat1");
  assert.ok(payload.categories.every((c) => !c.available));
  fs.rmSync(root, { recursive: true, force: true });
});

test("modern NoteStore note detail renders Apple Notes markup", async () => {
  const zlib = await import("node:zlib");
  const root = tmpDir("mm-notestore-");
  const noteStoreId = "n".repeat(40);
  writeManifestPointingTo(root, "Library/Notes/NoteStore.sqlite", noteStoreId);

  function encodeVarint(value: number): Buffer {
    const bytes: number[] = [];
    let v = value >>> 0;
    while (v >= 0x80) {
      bytes.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    bytes.push(v);
    return Buffer.from(bytes);
  }
  function fieldVarint(field: number, value: number): Buffer {
    return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(value)]);
  }
  function fieldBytes(field: number, data: Buffer): Buffer {
    return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(data.length), data]);
  }
  function fieldString(field: number, text: string): Buffer {
    return fieldBytes(field, Buffer.from(text, "utf8"));
  }

  const body = "Shopping";
  const note = Buffer.concat([
    fieldString(2, body),
    fieldBytes(5, Buffer.concat([fieldVarint(1, body.length), fieldVarint(5, 1)])),
  ]);
  const document = Buffer.concat([fieldVarint(2, 0), fieldBytes(3, note)]);
  const rootPb = Buffer.concat([fieldVarint(1, 0), fieldBytes(2, document)]);
  const zdata = zlib.gzipSync(rootPb);

  placeDb(root, noteStoreId, (db) => {
    db.exec(`
      CREATE TABLE ZICNOTEDATA (Z_PK INTEGER PRIMARY KEY, ZDATA BLOB);
      CREATE TABLE ZICCLOUDSYNCINGOBJECT (
        Z_PK INTEGER PRIMARY KEY,
        ZTITLE1 TEXT,
        ZNOTEDATA INTEGER,
        ZMODIFICATIONDATE1 REAL,
        ZMARKEDFORDELETION INTEGER
      );
    `);
    db.prepare(`INSERT INTO ZICNOTEDATA(Z_PK, ZDATA) VALUES (1, ?)`).run(zdata);
    db.prepare(
      `INSERT INTO ZICCLOUDSYNCINGOBJECT(Z_PK, ZTITLE1, ZNOTEDATA, ZMODIFICATIONDATE1, ZMARKEDFORDELETION)
       VALUES (10, 'Groceries', 1, 700000000, 0)`,
    ).run();
  });

  const opts = { backupRoot: root, mediaRoot: root, kind: "ios" as const };
  const listed = listPhoneCategory("notes", opts);
  assert.ok(listed.some((n) => n.id === "10" && n.title === "Groceries"));

  const detail = getPhoneNote("10", opts);
  assert.ok(detail);
  assert.equal(detail!.title, "Groceries");
  assert.equal(detail!.format, "apple-notes");
  assert.equal(detail!.text, "Shopping");
  assert.match(detail!.html, /<strong>Shopping<\/strong>/);

  fs.rmSync(root, { recursive: true, force: true });
});
