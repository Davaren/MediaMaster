import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, openOverlayDb } from "./db/catalog.js";
import { findOrCreateCatalog } from "./registry.js";
import { CatalogService } from "./service.js";

test("listPersonFaces returns assigned faces and setPersonThumbnailFace updates avatar", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-person-faces-"));
  try {
    const service = new CatalogService(dir);
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalog = openCatalogDb(dir, catalogId);
    const emb = Buffer.from(new Float32Array([1, 0, 0]).buffer);
    catalog
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
         VALUES (?, ?, ?, 'jpg', 'photo', 1, 1, 0, 1, 1)`,
      )
      .run("file-1", "a.jpg", "a.jpg");
    catalog
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
         VALUES (?, ?, ?, 'jpg', 'photo', 1, 1, 0, 1, 1)`,
      )
      .run("file-2", "b.jpg", "b.jpg");
    catalog
      .prepare(
        `INSERT INTO face_detection(id, file_id, x, y, w, h, embedding, created_at)
         VALUES (?, ?, 0.1, 0.1, 0.3, 0.3, ?, 1)`,
      )
      .run("face-1", "file-1", emb);
    catalog
      .prepare(
        `INSERT INTO face_detection(id, file_id, x, y, w, h, embedding, created_at)
         VALUES (?, ?, 0.2, 0.2, 0.15, 0.15, ?, 1)`,
      )
      .run("face-2", "file-2", emb);
    catalog
      .prepare(
        `INSERT INTO face_detection(id, file_id, x, y, w, h, created_at)
         VALUES (?, ?, 0.1, 0.1, 0.2, 0.2, 1)`,
      )
      .run("face-other", "file-2");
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
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.7, '[]')`,
      )
      .run("face-2", "person-a");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'suggested', 0.8, '[]')`,
      )
      .run("face-other", "person-a");
    overlay.close();

    const listed = service.listPersonFaces(profileId, "person-a");
    assert.equal(listed.faces.length, 2);
    assert.deepEqual(
      listed.faces.map((f) => f.faceId).sort(),
      ["face-1", "face-2"],
    );

    await service.setPersonThumbnailFace(profileId, "person-a", "face-2");
    const after = service.listPersonFaces(profileId, "person-a");
    assert.equal(after.thumbnailFaceId, "face-2");
    assert.equal(after.faces.find((f) => f.faceId === "face-2")?.isThumbnail, true);
    assert.equal(after.faces[0]?.faceId, "face-2");
    const people = service.listPeople(profileId);
    assert.equal(people[0]?.hasAvatar, true);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows may keep sqlite handles open briefly */
    }
  }
});
