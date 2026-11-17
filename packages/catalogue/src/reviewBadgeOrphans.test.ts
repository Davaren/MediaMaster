import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, openOverlayDb } from "./db/catalog.js";
import { findOrCreateCatalog } from "./registry.js";
import { CatalogService } from "./service.js";

test("reviewBadgeCounts ignores and prunes orphan face_assignment rows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-review-badge-"));
  const service = new CatalogService(dir);
  try {
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalog = openCatalogDb(dir, catalogId);
    catalog
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
         VALUES (?, ?, ?, 'jpg', 'photo', 1, 1, 0, 1, 1)`,
      )
      .run("file-1", "a.jpg", "a.jpg");
    catalog
      .prepare(
        `INSERT INTO face_detection(id, file_id, x, y, w, h, created_at)
         VALUES (?, ?, 0.1, 0.1, 0.2, 0.2, 1)`,
      )
      .run("face-live", "file-1");
    catalog.close();

    const profileId = "profile-a";
    const overlay = openOverlayDb(dir, profileId);
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, NULL, 'unassigned', NULL, '[]')`,
      )
      .run("face-live");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, NULL, 'unassigned', NULL, '[]')`,
      )
      .run("face-orphan");
    overlay.close();

    const badge = service.reviewBadgeCounts(profileId);
    assert.equal(badge.faces, 1);

    const after = openOverlayDb(dir, profileId);
    const orphan = after
      .prepare(`SELECT 1 AS x FROM face_assignment WHERE face_id = ?`)
      .get("face-orphan");
    assert.equal(orphan, undefined);
    after.close();
  } finally {
    service.shutdown();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows may keep sqlite handles open briefly */
    }
  }
});

test("reviewBadgeCounts ignores and prunes orphan llm tags", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-review-tags-"));
  const service = new CatalogService(dir);
  try {
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalog = openCatalogDb(dir, catalogId);
    catalog
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
         VALUES (?, ?, ?, 'jpg', 'photo', 1, 1, 0, 1, 1)`,
      )
      .run("file-live", "a.jpg", "a.jpg");
    catalog.close();

    const profileId = "profile-a";
    const overlay = openOverlayDb(dir, profileId);
    overlay
      .prepare(`INSERT INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, ?, 'llm', 0.9)`)
      .run("file-live", "beach");
    overlay
      .prepare(`INSERT INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, ?, 'llm', 0.8)`)
      .run("file-orphan", "dog");
    overlay
      .prepare(`INSERT INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, ?, 'llm', 0.7)`)
      .run("file-orphan", "park");
    overlay.close();

    const badge = service.reviewBadgeCounts(profileId);
    assert.equal(badge.tags, 1);
    assert.equal(badge.faces, 0);

    const after = openOverlayDb(dir, profileId);
    assert.equal(
      (
        after
          .prepare(`SELECT COUNT(*) AS c FROM overlay_tag WHERE file_id = ?`)
          .get("file-orphan") as { c: number }
      ).c,
      0,
    );
    assert.equal(
      (
        after
          .prepare(`SELECT COUNT(*) AS c FROM overlay_tag WHERE file_id = ?`)
          .get("file-live") as { c: number }
      ).c,
      1,
    );
    after.close();
  } finally {
    service.shutdown();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

test("purge removes overlay face_assignment rows for that catalog", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-purge-faces-"));
  const service = new CatalogService(dir);
  try {
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalog = openCatalogDb(dir, catalogId);
    catalog
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
         VALUES (?, ?, ?, 'jpg', 'photo', 1, 1, 0, 1, 1)`,
      )
      .run("file-1", "a.jpg", "a.jpg");
    catalog
      .prepare(
        `INSERT INTO face_detection(id, file_id, x, y, w, h, created_at)
         VALUES (?, ?, 0.1, 0.1, 0.2, 0.2, 1)`,
      )
      .run("face-1", "file-1");
    catalog.close();

    const profileId = "profile-a";
    const overlay = openOverlayDb(dir, profileId);
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("person-a", "Alice");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run("face-1", "person-a");
    overlay
      .prepare(`UPDATE person SET thumbnail_face_id = ? WHERE id = ?`)
      .run("face-1", "person-a");
    overlay.close();

    const overlayTags = openOverlayDb(dir, profileId);
    overlayTags
      .prepare(`INSERT INTO overlay_tag(file_id, tag, kind, confidence) VALUES (?, ?, 'llm', 0.9)`)
      .run("file-1", "beach");
    overlayTags.close();

    assert.equal(service.reviewBadgeCounts(profileId).faces, 0);
    assert.equal(service.reviewBadgeCounts(profileId).tags, 1);
    assert.equal(service.listPeople(profileId)[0]?.photoCount, 1);

    service.purge(catalogId);

    assert.equal(service.reviewBadgeCounts(profileId).faces, 0);
    assert.equal(service.reviewBadgeCounts(profileId).tags, 0);
    assert.equal(service.listPeople(profileId)[0]?.photoCount, 0);
    const after = openOverlayDb(dir, profileId);
    assert.equal(
      (after.prepare(`SELECT COUNT(*) AS c FROM face_assignment`).get() as { c: number }).c,
      0,
    );
    const person = after
      .prepare(`SELECT thumbnail_face_id FROM person WHERE id = ?`)
      .get("person-a") as { thumbnail_face_id: string | null };
    assert.equal(person.thumbnail_face_id, null);
    after.close();
  } finally {
    service.shutdown();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});
