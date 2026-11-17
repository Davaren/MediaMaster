import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb } from "./db/catalog.js";
import { findOrCreateCatalog } from "./registry.js";
import { CatalogService } from "./service.js";

test("listPhotoIdsForScan includeVideos returns video ids", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-scan-vids-"));
  const service = new CatalogService(dir);
  try {
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalog = openCatalogDb(dir, catalogId);
    catalog
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched)
         VALUES ('p1', 'a.jpg', 'a.jpg', 'jpg', 'photo', 1, 1, 0, 1, 1)`,
      )
      .run();
    catalog
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, enriched, duration)
         VALUES ('v1', 'b.mp4', 'b.mp4', 'mp4', 'video', 1, 1, 0, 1, 1, 12.5)`,
      )
      .run();
    catalog.close();

    const photosOnly = service.listPhotoIdsForScan(catalogId, { force: true });
    assert.deepEqual(photosOnly, ["p1"]);

    const withVideos = service.listPhotoIdsForScan(catalogId, {
      force: true,
      includeVideos: true,
    });
    assert.deepEqual(new Set(withVideos), new Set(["p1", "v1"]));

    const meta = service.getFileAnalyzeMeta(catalogId, "v1");
    assert.equal(meta?.kind, "video");
    assert.equal(meta?.duration, 12.5);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows may keep catalogue WAL handles open briefly */
    }
  }
});
