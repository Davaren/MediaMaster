import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, openOverlayDb } from "./db/catalog.js";
import { queryCatalog, textRelevanceRank } from "./query.js";
import type { ItemSummary } from "@mediamaster/shared";

function insertFile(
  db: ReturnType<typeof openCatalogDb>,
  row: { id: string; name: string; mtime?: number },
): void {
  db.prepare(
    `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
     VALUES (?, ?, ?, 'jpg', 'photo', 1, ?, 0, 1, 1)`,
  ).run(row.id, row.name, row.name, row.mtime ?? 1);
}

function insertFace(
  db: ReturnType<typeof openCatalogDb>,
  faceId: string,
  fileId: string,
): void {
  db.prepare(
    `INSERT INTO face_detection(id, file_id, x, y, w, h, created_at)
     VALUES (?, ?, 0.1, 0.1, 0.2, 0.2, 1)`,
  ).run(faceId, fileId);
}

test("broad text matches name, caption, and exact tag", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-broad-text-"));
  const catalog = openCatalogDb(dir, "cat-broad");
  const overlay = openOverlayDb(dir, "profile-broad");
  try {
    insertFile(catalog, { id: "by-name", name: "barbie-doll.jpg", mtime: 40 });
    insertFile(catalog, { id: "by-caption", name: "other.jpg", mtime: 30 });
    insertFile(catalog, { id: "by-tag", name: "party.jpg", mtime: 20 });
    insertFile(catalog, { id: "unrelated", name: "beach.jpg", mtime: 10 });

    overlay
      .prepare(
        `INSERT INTO overlay(file_id, caption, notes, rating, date_override, gps_lat, gps_lon, gps_cleared, archived, caption_source)
         VALUES (?, ?, NULL, NULL, NULL, NULL, NULL, 0, 0, 'ai')`,
      )
      .run("by-caption", "A pink Barbie cake at the party");
    overlay
      .prepare(
        `INSERT INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, 'barbie', 'llm', 0.9)`,
      )
      .run("by-tag");

    const result = queryCatalog(
      catalog,
      overlay,
      "cat-broad",
      { text: "Barbie", sort: "newest", limit: 100 },
      "block_nsfw",
    );
    assert.deepEqual(
      new Set(result.items.map((i) => i.id)),
      new Set(["by-name", "by-caption", "by-tag"]),
    );
    assert.equal(result.items.some((i) => i.id === "unrelated"), false);
  } finally {
    catalog.close();
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("broad text with personIds unions person files and ranks person first", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-broad-rank-"));
  const catalog = openCatalogDb(dir, "cat-rank");
  const overlay = openOverlayDb(dir, "profile-rank");
  try {
    insertFile(catalog, { id: "person-hit", name: "face.jpg", mtime: 10 });
    insertFile(catalog, { id: "tag-hit", name: "tag.jpg", mtime: 50 });
    insertFile(catalog, { id: "caption-hit", name: "cap.jpg", mtime: 40 });
    insertFile(catalog, { id: "name-hit", name: "barbie-name.jpg", mtime: 30 });

    insertFace(catalog, "face-1", "person-hit");
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("p-barbie", "Barbie");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run("face-1", "p-barbie");
    overlay
      .prepare(
        `INSERT INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, 'barbie', 'user', NULL)`,
      )
      .run("tag-hit");
    overlay
      .prepare(
        `INSERT INTO overlay(file_id, caption, notes, rating, date_override, gps_lat, gps_lon, gps_cleared, archived, caption_source)
         VALUES (?, 'Playing with barbie toys', NULL, NULL, NULL, NULL, NULL, 0, 0, 'ai')`,
      )
      .run("caption-hit");

    const result = queryCatalog(
      catalog,
      overlay,
      "cat-rank",
      {
        text: "Barbie",
        personIds: ["p-barbie"],
        sort: "newest",
        limit: 100,
      },
      "block_nsfw",
    );
    assert.deepEqual(
      result.items.map((i) => i.id),
      ["person-hit", "tag-hit", "caption-hit", "name-hit"],
    );
  } finally {
    catalog.close();
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("personIds without text stays people-only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-person-only-"));
  const catalog = openCatalogDb(dir, "cat-po");
  const overlay = openOverlayDb(dir, "profile-po");
  try {
    insertFile(catalog, { id: "person-hit", name: "face.jpg" });
    insertFile(catalog, { id: "caption-only", name: "other.jpg" });
    insertFace(catalog, "face-1", "person-hit");
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("p-barbie", "Barbie");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run("face-1", "p-barbie");
    overlay
      .prepare(
        `INSERT INTO overlay(file_id, caption, notes, rating, date_override, gps_lat, gps_lon, gps_cleared, archived, caption_source)
         VALUES (?, 'A barbie cake', NULL, NULL, NULL, NULL, NULL, 0, 0, 'ai')`,
      )
      .run("caption-only");

    const result = queryCatalog(
      catalog,
      overlay,
      "cat-po",
      { personIds: ["p-barbie"], sort: "newest" },
      "block_nsfw",
    );
    assert.equal(result.total, 1);
    assert.equal(result.items[0]?.id, "person-hit");
  } finally {
    catalog.close();
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("textRelevanceRank ordering", () => {
  const base = {
    catalogId: "c",
    relativePath: "x.jpg",
    kind: "photo" as const,
    size: 1,
    mtime: 1,
    width: null,
    height: null,
    duration: null,
    captureTime: null,
    rating: null,
    notes: null,
    archived: false,
    gpsLat: null,
    gpsLon: null,
    missing: false,
    raw: false,
    hasThumb: true,
    nsfw: false,
  };
  const personIds = new Set(["p1"]);
  const personItem = { ...base, id: "p1", name: "x.jpg", caption: null, tags: [] } as ItemSummary;
  const tagItem = {
    ...base,
    id: "t1",
    name: "x.jpg",
    caption: null,
    tags: ["Barbie"],
  } as ItemSummary;
  const captionItem = {
    ...base,
    id: "c1",
    name: "x.jpg",
    caption: "love barbie",
    tags: [],
  } as ItemSummary;
  const nameItem = {
    ...base,
    id: "n1",
    name: "barbie.jpg",
    caption: null,
    tags: [],
  } as ItemSummary;

  assert.equal(textRelevanceRank(personItem, "Barbie", personIds), 0);
  assert.equal(textRelevanceRank(tagItem, "Barbie", null), 1);
  assert.equal(textRelevanceRank(captionItem, "Barbie", null), 2);
  assert.equal(textRelevanceRank(nameItem, "Barbie", null), 3);
});
