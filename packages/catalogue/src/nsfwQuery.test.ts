import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, openOverlayDb } from "./db/catalog.js";
import { getItem } from "./query.js";
import { findOrCreateCatalog } from "./registry.js";
import { CatalogService } from "./service.js";

function seedPhoto(dir: string, fileId = "f1") {
  const service = new CatalogService(dir);
  const root = path.join(dir, "media");
  fs.mkdirSync(root, { recursive: true });
  const { catalogId } = findOrCreateCatalog(service.registry, root);
  const catalog = openCatalogDb(dir, catalogId);
  catalog
    .prepare(
      `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing)
       VALUES (?, 'a.jpg', 'a.jpg', '.jpg', 'photo', 1, 1, 0)`,
    )
    .run(fileId);
  catalog.close();
  const profileId = "p1";
  openOverlayDb(dir, profileId).close();
  return { service, catalogId, profileId, fileId };
}

test("item.nsfw is true for nudity tag and for nsfw_cache flag", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-nsfw-q-"));
  try {
    const { service, catalogId, profileId, fileId } = seedPhoto(dir);
    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId,
      writeTags: true,
      tags: [{ tag: "nudity", confidence: 1 }],
    });
    let item = getItem(
      openCatalogDb(dir, catalogId),
      openOverlayDb(dir, profileId),
      catalogId,
      fileId,
      "allow_nsfw",
    );
    assert.equal(item?.nsfw, true);

    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId,
      nsfwFlagged: true,
      nsfwScore: 0.91,
      nsfwReason: "adult-nudity",
    });
    item = getItem(
      openCatalogDb(dir, catalogId),
      openOverlayDb(dir, profileId),
      catalogId,
      fileId,
      "allow_nsfw",
    );
    assert.equal(item?.nsfw, true);

  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

test("nsfwMode exclude hides NSFW under allow_nsfw; dismiss reveals under hide_nsfw", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-nsfw-ex-"));
  try {
    const { service, catalogId, profileId, fileId } = seedPhoto(dir);
    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId,
      nsfwFlagged: true,
      nsfwScore: 0.95,
      nsfwReason: "adult-nudity",
    });

    const blocked = getItem(
      openCatalogDb(dir, catalogId),
      openOverlayDb(dir, profileId),
      catalogId,
      fileId,
      "block_nsfw",
    );
    assert.equal(blocked, null);

    const allowExclude = service.query(
      [catalogId],
      profileId,
      { nsfwMode: "exclude" },
      "allow_nsfw",
    );
    assert.equal(allowExclude.items.some((i) => i.id === fileId), false);

    const allowOnly = service.query(
      [catalogId],
      profileId,
      { nsfwMode: "only" },
      "allow_nsfw",
    );
    assert.equal(allowOnly.items.some((i) => i.id === fileId), true);

    service.markNsfwSafe(profileId, fileId, catalogId);
    const afterDismiss = getItem(
      openCatalogDb(dir, catalogId),
      openOverlayDb(dir, profileId),
      catalogId,
      fileId,
      "hide_nsfw",
    );
    assert.ok(afterDismiss);
    assert.equal(afterDismiss.nsfw, false);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

test("markNsfwSafe clears auto flag and sticks dismiss across re-ingest", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-nsfw-safe-"));
  try {
    const { service, catalogId, profileId, fileId } = seedPhoto(dir);
    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId,
      nsfwFlagged: true,
      nsfwScore: 0.99,
      nsfwReason: "adult-nudity",
    });
    service.markNsfwSafe(profileId, fileId, catalogId);

    const cat = openCatalogDb(dir, catalogId);
    const row = cat
      .prepare(`SELECT flagged, method FROM nsfw_cache WHERE file_id = ?`)
      .get(fileId) as { flagged: number; method: string };
    assert.equal(row.flagged, 0);
    assert.equal(row.method, "auto");
    cat.close();

    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId,
      nsfwFlagged: true,
      nsfwScore: 0.99,
      nsfwReason: "adult-nudity",
    });
    const ov = openOverlayDb(dir, profileId);
    const llm = ov
      .prepare(`SELECT tag FROM overlay_tag WHERE file_id = ? AND kind = 'llm' AND tag = 'nsfw'`)
      .all(fileId) as { tag: string }[];
    assert.equal(llm.length, 0);
    const dismissed = ov
      .prepare(
        `SELECT 1 AS x FROM overlay_tag WHERE file_id = ? AND tag = 'nsfw' AND kind = 'dismissed_scene'`,
      )
      .get(fileId);
    assert.ok(dismissed);
    ov.close();
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});
