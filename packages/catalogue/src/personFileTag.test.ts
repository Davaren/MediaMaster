import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, openOverlayDb } from "./db/catalog.js";
import { queryCatalog, queryPersonPreview } from "./query.js";
import { findOrCreateCatalog } from "./registry.js";
import { CatalogService } from "./service.js";

function insertFile(
  db: ReturnType<typeof openCatalogDb>,
  row: { id: string; name: string },
): void {
  db.prepare(
    `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
     VALUES (?, ?, ?, 'jpg', 'photo', 1, 1, 0, 1, 1)`,
  ).run(row.id, row.name, row.name);
}

test("person file tags link people to photos without faces", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-person-tag-"));
  try {
    const service = new CatalogService(dir);
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalog = openCatalogDb(dir, catalogId);
    insertFile(catalog, { id: "file-back", name: "back.jpg" });
    insertFile(catalog, { id: "file-other", name: "other.jpg" });
    catalog.close();

    const profileId = "profile-tag";
    const overlay = openOverlayDb(dir, profileId);
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("person-a", "Alex");
    overlay.close();

    service.tagPersonOnFile(profileId, "file-back", "person-a");
    const tags = service.listPersonTagsForFile(profileId, "file-back");
    assert.equal(tags.length, 1);
    assert.equal(tags[0]?.personId, "person-a");
    assert.equal(tags[0]?.personName, "Alex");

    const people = service.listPeople(profileId);
    assert.equal(people[0]?.photoCount, 1);

    const preview = service.listPersonPhotos(profileId, "person-a", { limit: 10 });
    assert.equal(preview.total, 1);
    assert.equal(preview.items[0]?.id, "file-back");

    const catalogForQuery = openCatalogDb(dir, catalogId);
    const overlayForQuery = openOverlayDb(dir, profileId);
    try {
      const filtered = queryCatalog(
        catalogForQuery,
        overlayForQuery,
        catalogId,
        { personIds: ["person-a"], sort: "newest", limit: 100 },
        "block_nsfw",
      );
      assert.equal(filtered.total, 1);
      assert.equal(filtered.items[0]?.id, "file-back");
    } finally {
      catalogForQuery.close();
      overlayForQuery.close();
    }

    service.untagPersonOnFile(profileId, "file-back", "person-a");
    assert.equal(service.listPersonTagsForFile(profileId, "file-back").length, 0);
    assert.equal(service.listPersonPhotos(profileId, "person-a").total, 0);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* WAL handles may remain open on Windows */
    }
  }
});

test("person file tags merge and delete with people", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-person-tag-merge-"));
  try {
    const service = new CatalogService(dir);
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    findOrCreateCatalog(service.registry, root);

    const profileId = "profile-merge";
    const overlay = openOverlayDb(dir, profileId);
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("src", "Source");
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("dst", "Dest");
    overlay.close();

    service.tagPersonOnFile(profileId, "file-1", "src");
    service.mergePeople(profileId, "src", "dst");
    const afterMerge = service.listPersonTagsForFile(profileId, "file-1");
    assert.equal(afterMerge.length, 1);
    assert.equal(afterMerge[0]?.personId, "dst");

    service.deletePerson(profileId, "dst");
    assert.equal(service.listPersonTagsForFile(profileId, "file-1").length, 0);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* WAL handles may remain open on Windows */
    }
  }
});

test("queryPersonPreview includes tagged-only photos", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-person-tag-preview-"));
  const catalog = openCatalogDb(dir, "cat-a");
  const overlay = openOverlayDb(dir, "profile-a");
  try {
    insertFile(catalog, { id: "file-tagged", name: "tagged.jpg" });
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("person-a", "Alex");
    overlay
      .prepare(`INSERT INTO person_file_tag(file_id, person_id, created_at) VALUES (?, ?, 1)`)
      .run("file-tagged", "person-a");

    const page = queryPersonPreview(catalog, overlay, "cat-a", "person-a", { limit: 10 });
    assert.equal(page.total, 1);
    assert.equal(page.items[0]?.id, "file-tagged");
  } finally {
    catalog.close();
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
