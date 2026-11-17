import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const root = path.resolve("d:/Development/MediaMaster/.tmp-phone-fixtures");
fs.rmSync(root, { recursive: true, force: true });

const android = path.join(root, "android-tree");
fs.mkdirSync(path.join(android, "data/com.android.providers.telephony/databases"), {
  recursive: true,
});
fs.mkdirSync(path.join(android, "data/com.android.providers.contacts/databases"), {
  recursive: true,
});
fs.mkdirSync(path.join(android, "shared"), { recursive: true });
fs.writeFileSync(path.join(android, "shared", "marker.txt"), "android");

const sms = new Database(
  path.join(android, "data/com.android.providers.telephony/databases/mmssms.db"),
);
sms.exec(`
  CREATE TABLE threads (_id INTEGER PRIMARY KEY, recipient_ids TEXT);
  CREATE TABLE sms (
    _id INTEGER PRIMARY KEY, thread_id INTEGER, body TEXT, date INTEGER, type INTEGER, address TEXT
  );
  CREATE TABLE pdu (_id INTEGER PRIMARY KEY, thread_id INTEGER, date INTEGER, msg_box INTEGER);
  CREATE TABLE part (
    _id INTEGER PRIMARY KEY, mid INTEGER, ct TEXT, name TEXT, cl TEXT, text TEXT, _data TEXT
  );
  CREATE TABLE addr (_id INTEGER PRIMARY KEY, msg_id INTEGER, address TEXT, type INTEGER);
`);
sms.prepare(`INSERT INTO threads(_id, recipient_ids) VALUES (1, '5559999')`).run();
sms
  .prepare(
    `INSERT INTO sms(_id, thread_id, body, date, type, address) VALUES (1, 1, 'Android hello', 1700000000000, 1, '5559999')`,
  )
  .run();
sms
  .prepare(
    `INSERT INTO sms(_id, thread_id, body, date, type, address) VALUES (2, 1, 'Reply from me', 1700000001000, 2, '5559999')`,
  )
  .run();
sms.prepare(`INSERT INTO pdu(_id, thread_id, date, msg_box) VALUES (10, 1, 1700000002000, 1)`).run();
sms
  .prepare(`INSERT INTO part(_id, mid, ct, text) VALUES (20, 10, 'text/plain', 'MMS picture note')`)
  .run();
sms
  .prepare(
    `INSERT INTO part(_id, mid, ct, name, _data) VALUES (21, 10, 'image/jpeg', 'shot.jpg', '/sdcard/shot.jpg')`,
  )
  .run();
sms.prepare(`INSERT INTO addr(msg_id, address, type) VALUES (10, '5559999', 151)`).run();
sms.close();

const calls = new Database(
  path.join(android, "data/com.android.providers.contacts/databases/calllog.db"),
);
calls.exec(
  `CREATE TABLE calls (_id INTEGER PRIMARY KEY, number TEXT, date INTEGER, duration INTEGER, type INTEGER, name TEXT);`,
);
calls
  .prepare(`INSERT INTO calls VALUES (1, '5559999', 1700000003000, 30, 1, 'Pat')`)
  .run();
calls.close();

const cal = new Database(path.join(android, "calendar.db"));
cal.exec(`CREATE TABLE Events (_id INTEGER PRIMARY KEY, title TEXT, dtstart INTEGER);`);
cal.prepare(`INSERT INTO Events VALUES (1, 'Android event', 1700000004000)`).run();
cal.close();

const browser = new Database(path.join(android, "browser2.db"));
browser.exec(
  `CREATE TABLE bookmarks (_id INTEGER PRIMARY KEY, title TEXT, url TEXT, bookmark INTEGER);`,
);
browser
  .prepare(`INSERT INTO bookmarks VALUES (1, 'Android News', 'https://android.news', 0)`)
  .run();
browser.close();

const ios = path.join(root, "ios-modern");
fs.mkdirSync(ios, { recursive: true });
fs.writeFileSync(path.join(ios, "Status.plist"), "<plist></plist>");
fs.writeFileSync(path.join(ios, "Info.plist"), "<plist></plist>");
const smsId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const mdb = new Database(path.join(ios, "Manifest.db"));
mdb.exec(
  `CREATE TABLE Files (fileID TEXT PRIMARY KEY, domain TEXT, relativePath TEXT, flags INTEGER, file BLOB);`,
);
mdb
  .prepare(`INSERT INTO Files VALUES (?, ?, ?, 1, NULL)`)
  .run(smsId, "HomeDomain", "Library/SMS/sms.db");
const abId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
mdb
  .prepare(`INSERT INTO Files VALUES (?, ?, ?, 1, NULL)`)
  .run(abId, "HomeDomain", "Library/AddressBook/AddressBook.sqlitedb");
mdb.close();
fs.mkdirSync(path.join(ios, smsId.slice(0, 2)), { recursive: true });
const sdb = new Database(path.join(ios, smsId.slice(0, 2), smsId));
sdb.exec(`
  CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
  CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, display_name TEXT);
  CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
  CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);
  CREATE TABLE message (
    ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, handle_id INTEGER,
    is_from_me INTEGER, date INTEGER, service TEXT
  );
`);
sdb.prepare(`INSERT INTO handle VALUES (1, '+15550001')`).run();
sdb.prepare(`INSERT INTO chat VALUES (5, '+15550001', 'Fixture Chat')`).run();
sdb.prepare(`INSERT INTO chat_handle_join VALUES (5, 1)`).run();
for (let i = 1; i <= 45; i++) {
  sdb
    .prepare(`INSERT INTO message VALUES (?, ?, NULL, 1, ?, ?, ?)`)
    .run(i, `iOS msg ${i}`, i % 2, 700000000 + i, "iMessage");
  sdb.prepare(`INSERT INTO chat_message_join VALUES (5, ?, ?)`).run(i, 700000000 + i);
}
sdb.close();
fs.mkdirSync(path.join(ios, abId.slice(0, 2)), { recursive: true });
const adb = new Database(path.join(ios, abId.slice(0, 2), abId));
adb.exec(`
  CREATE TABLE ABPerson (ROWID INTEGER PRIMARY KEY, First TEXT, Last TEXT);
  CREATE TABLE ABMultiValue (record_id INTEGER, property INTEGER, value TEXT);
`);
adb.prepare(`INSERT INTO ABPerson VALUES (1, 'Taylor', 'Swift')`).run();
adb.prepare(`INSERT INTO ABMultiValue VALUES (1, 3, '+15550001')`).run();
adb.close();

console.log(JSON.stringify({ root, android, ios }, null, 2));
