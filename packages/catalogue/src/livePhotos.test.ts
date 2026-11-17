import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb } from "./db/catalog.js";
import { applyLivePhotoPairs, linkLivePhotos } from "./livePhotos.js";
import { parseAppleMakerNoteContentId } from "./appleContentId.js";
import { queryCatalog } from "./query.js";

function insertFile(
  db: ReturnType<typeof openCatalogDb>,
  row: {
    id: string;
    relative_path: string;
    name: string;
    extension: string;
    kind: string;
    content_identifier?: string | null;
    duration?: number | null;
    origin_path?: string | null;
  },
): void {
  db.prepare(
    `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched,
      content_identifier, duration, origin_path)
     VALUES (?, ?, ?, ?, ?, 1, 1, 0, 1, 1, ?, ?, ?)`,
  ).run(
    row.id,
    row.relative_path,
    row.name,
    row.extension,
    row.kind,
    row.content_identifier ?? null,
    row.duration ?? null,
    row.origin_path ?? null,
  );
}

test("matching content identifiers pair across different basenames", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-live-"));
  const db = openCatalogDb(data, "c1");
  const id = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE";
  insertFile(db, {
    id: "still1",
    relative_path: "DCIM/IMG_1.HEIC",
    name: "IMG_1.HEIC",
    extension: "heic",
    kind: "photo",
    content_identifier: id,
  });
  insertFile(db, {
    id: "mov1",
    relative_path: "DCIM/IMG_1(2).MOV",
    name: "IMG_1(2).MOV",
    extension: "mov",
    kind: "video",
    content_identifier: id,
    duration: 3,
  });
  assert.equal(linkLivePhotos(db), 1);
  const still = db.prepare(`SELECT live_companion_id, live_primary_id FROM file WHERE id = 'still1'`).get() as {
    live_companion_id: string | null;
    live_primary_id: string | null;
  };
  const motion = db.prepare(`SELECT live_companion_id, live_primary_id FROM file WHERE id = 'mov1'`).get() as {
    live_companion_id: string | null;
    live_primary_id: string | null;
  };
  assert.equal(still.live_companion_id, "mov1");
  assert.equal(still.live_primary_id, null);
  assert.equal(motion.live_primary_id, "still1");
  assert.equal(motion.live_companion_id, null);
  db.close();
});

test("disagreeing content identifiers do not pair despite same stem", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-live-"));
  const db = openCatalogDb(data, "c2");
  insertFile(db, {
    id: "still1",
    relative_path: "a/IMG_9.HEIC",
    name: "IMG_9.HEIC",
    extension: "heic",
    kind: "photo",
    content_identifier: "ID-STILL",
  });
  insertFile(db, {
    id: "mov1",
    relative_path: "a/IMG_9.MOV",
    name: "IMG_9.MOV",
    extension: "mov",
    kind: "video",
    content_identifier: "ID-MOTION",
    duration: 2.5,
  });
  assert.equal(linkLivePhotos(db), 0);
  const still = db.prepare(`SELECT live_companion_id FROM file WHERE id = 'still1'`).get() as {
    live_companion_id: string | null;
  };
  assert.equal(still.live_companion_id, null);
  db.close();
});

test("short same-stem MOV without identifiers pairs", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-live-"));
  const db = openCatalogDb(data, "c3");
  insertFile(db, {
    id: "still1",
    relative_path: "b/IMG_2.JPG",
    name: "IMG_2.JPG",
    extension: "jpg",
    kind: "photo",
    content_identifier: "",
  });
  insertFile(db, {
    id: "mov1",
    relative_path: "b/IMG_2.MOV",
    name: "IMG_2.MOV",
    extension: "mov",
    kind: "video",
    content_identifier: "",
    duration: 3,
  });
  assert.equal(linkLivePhotos(db), 1);
  const still = db.prepare(`SELECT live_companion_id FROM file WHERE id = 'still1'`).get() as {
    live_companion_id: string | null;
  };
  assert.equal(still.live_companion_id, "mov1");
  db.close();
});

test("iOS backup hashed relative_path pairs via origin_path stem", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-live-"));
  const db = openCatalogDb(data, "c3b");
  insertFile(db, {
    id: "still1",
    relative_path: "26/26f7b8297ce856d112113073219ce424c7a1128b",
    name: "IMG_0008.HEIC",
    extension: "heic",
    kind: "photo",
    content_identifier: "",
    origin_path: "Media/DCIM/100APPLE/IMG_0008.HEIC",
  });
  insertFile(db, {
    id: "mov1",
    relative_path: "d3/d38f5e4d98ff9e9c4d22b299cdf4910ac2631721",
    name: "IMG_0008.MOV",
    extension: "mov",
    kind: "video",
    content_identifier: "",
    duration: 2.1,
    origin_path: "Media/DCIM/100APPLE/IMG_0008.MOV",
  });
  assert.equal(linkLivePhotos(db), 1);
  const still = db.prepare(`SELECT live_companion_id FROM file WHERE id = 'still1'`).get() as {
    live_companion_id: string | null;
  };
  assert.equal(still.live_companion_id, "mov1");
  db.close();
});

test("long same-stem MOV without identifiers does not pair", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-live-"));
  const db = openCatalogDb(data, "c4");
  insertFile(db, {
    id: "still1",
    relative_path: "c/IMG_3.HEIC",
    name: "IMG_3.HEIC",
    extension: "heic",
    kind: "photo",
    content_identifier: "",
  });
  insertFile(db, {
    id: "mov1",
    relative_path: "c/IMG_3.MOV",
    name: "IMG_3.MOV",
    extension: "mov",
    kind: "video",
    content_identifier: "",
    duration: 45,
  });
  assert.equal(linkLivePhotos(db), 0);
  db.close();
});

test("applyLivePhotoPairs sets still companion and motion primary only", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-live-"));
  const db = openCatalogDb(data, "c5");
  insertFile(db, {
    id: "photo",
    relative_path: "media/dcim/100APPLE/IMG_1.HEIC",
    name: "IMG_1.HEIC",
    extension: "heic",
    kind: "photo",
  });
  insertFile(db, {
    id: "video",
    relative_path: "media/dcim/100APPLE/IMG_1.MOV",
    name: "IMG_1.MOV",
    extension: "mov",
    kind: "video",
    duration: 3,
  });
  assert.equal(applyLivePhotoPairs(db, [{ photoId: "photo", videoId: "video" }]), 1);
  const photo = db.prepare(`SELECT live_companion_id, live_primary_id FROM file WHERE id = 'photo'`).get() as {
    live_companion_id: string | null;
    live_primary_id: string | null;
  };
  const video = db.prepare(`SELECT live_companion_id, live_primary_id FROM file WHERE id = 'video'`).get() as {
    live_companion_id: string | null;
    live_primary_id: string | null;
  };
  assert.equal(photo.live_companion_id, "video");
  assert.equal(photo.live_primary_id, null);
  assert.equal(video.live_primary_id, "photo");
  assert.equal(video.live_companion_id, null);
  db.close();
});

test("query hides live companions by default", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-live-"));
  const db = openCatalogDb(data, "c6");
  insertFile(db, {
    id: "still1",
    relative_path: "d/IMG_4.HEIC",
    name: "IMG_4.HEIC",
    extension: "heic",
    kind: "photo",
    content_identifier: "SAME",
  });
  insertFile(db, {
    id: "mov1",
    relative_path: "d/IMG_4.MOV",
    name: "IMG_4.MOV",
    extension: "mov",
    kind: "video",
    content_identifier: "SAME",
    duration: 2,
  });
  linkLivePhotos(db);
  const hidden = queryCatalog(db, null, "c6", {}, "block_nsfw");
  assert.equal(hidden.items.length, 1);
  assert.equal(hidden.items[0]?.id, "still1");
  assert.equal(hidden.items[0]?.liveCompanionId, "mov1");
  const shown = queryCatalog(db, null, "c6", { hideLiveCompanions: false }, "block_nsfw");
  assert.equal(shown.items.length, 2);
  db.close();
});

test("parseAppleMakerNoteContentId reads TIFF IFD tag 0x0011", () => {
  // Minimal little-endian TIFF with one ASCII ContentIdentifier entry.
  const uuid = "C09DCB26-D321-4254-9F68-2E2E7FA16155";
  const header = Buffer.alloc(8);
  header.write("II", 0);
  header.writeUInt16LE(42, 2);
  header.writeUInt32LE(8, 4);
  const ifdCount = Buffer.alloc(2);
  ifdCount.writeUInt16LE(1, 0);
  const entry = Buffer.alloc(12);
  entry.writeUInt16LE(0x0011, 0);
  entry.writeUInt16LE(2, 2); // ASCII
  entry.writeUInt32LE(uuid.length + 1, 4);
  entry.writeUInt32LE(8 + 2 + 12 + 4, 8); // offset to string
  const next = Buffer.alloc(4);
  next.writeUInt32LE(0, 0);
  const str = Buffer.from(uuid + "\0", "utf8");
  const buf = Buffer.concat([header, ifdCount, entry, next, str]);
  assert.equal(parseAppleMakerNoteContentId(buf), uuid);
});
