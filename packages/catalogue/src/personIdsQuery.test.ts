import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, openOverlayDb } from "./db/catalog.js";
import { findOrCreateCatalog } from "./registry.js";
import { queryCatalog, queryPersonPreview } from "./query.js";
import { CatalogService } from "./service.js";

function insertFile(
  db: ReturnType<typeof openCatalogDb>,
  row: { id: string; name: string; kind?: string },
): void {
  db.prepare(
    `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
     VALUES (?, ?, ?, 'jpg', ?, 1, 1, 0, 1, 1)`,
  ).run(row.id, row.name, row.name, row.kind ?? "photo");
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

test("personIds filter returns only assigned files for that person", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-person-ids-"));
  const catalog = openCatalogDb(dir, "cat-a");
  const overlay = openOverlayDb(dir, "profile-a");
  try {
    insertFile(catalog, { id: "file-alice", name: "alice.jpg" });
    insertFile(catalog, { id: "file-bob", name: "bob.jpg" });
    insertFile(catalog, { id: "file-other", name: "other.jpg" });
    insertFace(catalog, "face-alice", "file-alice");
    insertFace(catalog, "face-bob", "file-bob");
    insertFace(catalog, "face-suggested", "file-other");

    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("person-a", "Alice");
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("person-b", "Bob");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run("face-alice", "person-a");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run("face-bob", "person-b");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'suggested', 0.5, '[]')`,
      )
      .run("face-suggested", "person-a");

    const alice = queryCatalog(
      catalog,
      overlay,
      "cat-a",
      { personIds: ["person-a"], sort: "newest", limit: 100 },
      "block_nsfw",
    );
    assert.equal(alice.total, 1);
    assert.deepEqual(
      alice.items.map((i) => i.id),
      ["file-alice"],
    );

    const empty = queryCatalog(
      catalog,
      overlay,
      "cat-a",
      { personIds: ["person-missing"], sort: "newest" },
      "block_nsfw",
    );
    assert.equal(empty.total, 0);
    assert.equal(empty.items.length, 0);

    const both = queryCatalog(
      catalog,
      overlay,
      "cat-a",
      { personIds: ["person-a", "person-b"], sort: "newest" },
      "block_nsfw",
    );
    assert.equal(both.total, 2);
    assert.deepEqual(
      new Set(both.items.map((i) => i.id)),
      new Set(["file-alice", "file-bob"]),
    );
  } finally {
    catalog.close();
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("personIds dedupes multiple faces on the same file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-person-dedupe-"));
  const catalog = openCatalogDb(dir, "cat-b");
  const overlay = openOverlayDb(dir, "profile-b");
  try {
    insertFile(catalog, { id: "file-1", name: "group.jpg" });
    insertFace(catalog, "face-1", "file-1");
    insertFace(catalog, "face-2", "file-1");
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("person-a", "Alice");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run("face-1", "person-a");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.8, '[]')`,
      )
      .run("face-2", "person-a");

    const result = queryCatalog(
      catalog,
      overlay,
      "cat-b",
      { personIds: ["person-a"] },
      "block_nsfw",
    );
    assert.equal(result.total, 1);
    assert.equal(result.items[0]?.id, "file-1");
  } finally {
    catalog.close();
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("queryPersonPreview respects limit and skips suggested faces", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-person-preview-"));
  const catalog = openCatalogDb(dir, "cat-preview");
  const overlay = openOverlayDb(dir, "profile-preview");
  try {
    for (let i = 0; i < 5; i++) {
      insertFile(catalog, { id: `file-${i}`, name: `p${i}.jpg` });
      catalog
        .prepare(`UPDATE file SET mtime = ? WHERE id = ?`)
        .run(100 - i, `file-${i}`);
      insertFace(catalog, `face-${i}`, `file-${i}`);
      overlay
        .prepare(
          `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
           VALUES (?, 'person-a', 'assigned', 0.9, '[]')`,
        )
        .run(`face-${i}`);
    }
    insertFile(catalog, { id: "file-suggested", name: "suggested.jpg" });
    insertFace(catalog, "face-suggested", "file-suggested");
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("person-a", "Alice");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, 'person-a', 'suggested', 0.4, '[]')`,
      )
      .run("face-suggested");

    const page = queryPersonPreview(catalog, overlay, "cat-preview", "person-a", {
      limit: 2,
      offset: 0,
      sort: "newest",
    });
    assert.equal(page.total, 5);
    assert.equal(page.items.length, 2);
    assert.deepEqual(
      page.items.map((i) => i.id),
      ["file-0", "file-1"],
    );
    assert.ok(!page.items.some((i) => i.id === "file-suggested"));
  } finally {
    catalog.close();
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("listPeople photoCount counts assigned faces and file tags", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-list-people-"));
  try {
    const service = new CatalogService(dir);
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalog = openCatalogDb(dir, catalogId);
    insertFile(catalog, { id: "file-a", name: "a.jpg" });
    insertFile(catalog, { id: "file-b", name: "b.jpg" });
    insertFile(catalog, { id: "file-c", name: "c.jpg" });
    insertFace(catalog, "face-a", "file-a");
    insertFace(catalog, "face-b", "file-b");
    catalog.close();

    const profileId = "profile-list";
    const overlay = openOverlayDb(dir, profileId);
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("person-a", "Alice");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES ('face-a', 'person-a', 'assigned', 0.9, '[]'),
                ('face-b', 'person-a', 'suggested', 0.5, '[]')`,
      )
      .run();
    overlay
      .prepare(`INSERT INTO person_file_tag(file_id, person_id, created_at) VALUES (?, ?, 1)`)
      .run("file-c", "person-a");
    overlay.close();

    const people = service.listPeople(profileId);
    assert.equal(people.length, 1);
    assert.equal(people[0]?.photoCount, 2);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* WAL handles may remain open on Windows */
    }
  }
});
