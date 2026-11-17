import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, openOverlayDb } from "./db/catalog.js";
import { personAvatarPath } from "./faceReference.js";
import { findOrCreateCatalog } from "./registry.js";
import { CatalogService } from "./service.js";
import { embeddingToBuffer } from "./faceCluster.js";

function emb(vals: number[]): Buffer {
  return embeddingToBuffer(Float32Array.from(vals));
}

test("setPersonThumbnailFace stores avatar embedding and file; survives face delete", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-avatar-seed-"));
  const service = new CatalogService(dir);
  try {
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    // Minimal jpeg so crop path can exist if decode runs; embedding is what we assert.
    const jpg = path.join(root, "a.jpg");
    fs.writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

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
        `INSERT INTO face_detection(id, file_id, x, y, w, h, embedding, created_at)
         VALUES (?, ?, 0.1, 0.1, 0.3, 0.3, ?, 1)`,
      )
      .run("face-1", "file-1", emb([1, 0, 0]));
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
    overlay.close();

    await service.setPersonThumbnailFace(profileId, "person-a", "face-1");

    const after = openOverlayDb(dir, profileId);
    const row = after
      .prepare(`SELECT thumbnail_face_id, avatar_embedding, avatar_updated_at FROM person WHERE id = ?`)
      .get("person-a") as {
      thumbnail_face_id: string;
      avatar_embedding: Buffer;
      avatar_updated_at: number;
    };
    assert.equal(row.thumbnail_face_id, "face-1");
    assert.ok(row.avatar_embedding?.byteLength);
    assert.ok(row.avatar_updated_at > 0);
    after.close();

    // Clear detection + assignment; avatar seed must remain.
    const cat2 = openCatalogDb(dir, catalogId);
    cat2.prepare(`DELETE FROM face_detection WHERE id = ?`).run("face-1");
    cat2.close();
    const ov2 = openOverlayDb(dir, profileId);
    ov2.prepare(`DELETE FROM face_assignment WHERE face_id = ?`).run("face-1");
    const seed = ov2
      .prepare(`SELECT avatar_embedding FROM person WHERE id = ?`)
      .get("person-a") as { avatar_embedding: Buffer };
    assert.ok(seed.avatar_embedding?.byteLength);
    ov2.close();

    const people = service.listPeople(profileId);
    assert.equal(people[0]?.hasAvatar, true);

    // Avatar-only person still participates in match suggestions for a similar face.
    const cat3 = openCatalogDb(dir, catalogId);
    cat3
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
         VALUES (?, ?, ?, 'jpg', 'photo', 1, 1, 0, 1, 1)`,
      )
      .run("file-2", "b.jpg", "b.jpg");
    cat3
      .prepare(
        `INSERT INTO face_detection(id, file_id, x, y, w, h, embedding, created_at)
         VALUES (?, ?, 0.1, 0.1, 0.2, 0.2, ?, 1)`,
      )
      .run("face-new", "file-2", emb([0.99, 0.1, 0]));
    cat3.close();
    const ov3 = openOverlayDb(dir, profileId);
    ov3
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, NULL, 'unassigned', NULL, '[]')`,
      )
      .run("face-new");
    ov3.close();

    const matches = service.faceMatchSuggestions(profileId, "face-new");
    assert.ok(matches.some((m) => m.personId === "person-a"));

    const similar = service.listSimilarFacesForPerson(profileId, "person-a");
    assert.ok(similar.some((s) => s.faceId === "face-new" && s.bucket === "unmatched"));
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows sqlite locks */
    }
  }
});

test("listSimilarFacesForPerson returns mismatched assigned-elsewhere faces", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-similar-mismatch-"));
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
        `INSERT INTO face_detection(id, file_id, x, y, w, h, embedding, created_at)
         VALUES (?, ?, 0.1, 0.1, 0.2, 0.2, ?, 1)`,
      )
      .run("face-bob", "file-1", emb([0, 1, 0]));
    catalog
      .prepare(
        `INSERT INTO face_detection(id, file_id, x, y, w, h, embedding, created_at)
         VALUES (?, ?, 0.2, 0.2, 0.2, 0.2, ?, 1)`,
      )
      .run("face-wrong", "file-1", emb([0.98, 0.1, 0]));
    catalog.close();

    const profileId = "p1";
    const overlay = openOverlayDb(dir, profileId);
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("alice", "Alice");
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("bob", "Bob");
    overlay
      .prepare(`UPDATE person SET avatar_embedding = ?, avatar_updated_at = 1 WHERE id = ?`)
      .run(emb([1, 0, 0]), "alice");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run("face-bob", "bob");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run("face-wrong", "bob");
    overlay.close();

    const similar = service.listSimilarFacesForPerson(profileId, "alice");
    const hit = similar.find((s) => s.faceId === "face-wrong");
    assert.ok(hit);
    assert.equal(hit!.bucket, "mismatched");
    assert.equal(hit!.personName, "Bob");
    assert.ok(!similar.some((s) => s.faceId === "face-bob"));
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

test("personAvatarPath helper is under profiles/avatars", () => {
  const base = path.join(os.tmpdir(), "mm-av-path");
  const p = personAvatarPath(base, "prof", "person-1");
  assert.equal(p, path.join(base, "profiles", "prof", "avatars", "person-1.jpg"));
});
