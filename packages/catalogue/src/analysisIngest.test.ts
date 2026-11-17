import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, openOverlayDb } from "./db/catalog.js";
import { findOrCreateCatalog } from "./registry.js";
import { CatalogService } from "./service.js";

test("ingestAnalysis writes ai caption and llm tags; swimwear does not flag", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-analysis-"));
  try {
    const service = new CatalogService(dir);
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalog = openCatalogDb(dir, catalogId);
    catalog
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing)
         VALUES ('f1', 'a.jpg', 'a.jpg', '.jpg', 'photo', 1, 1, 0)`,
      )
      .run();
    catalog.close();

    const profileId = "p1";
    openOverlayDb(dir, profileId).close();

    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId: "f1",
      writeCaption: true,
      writeTags: true,
      caption: "Someone in a bikini on the beach",
      tags: [
        { tag: "beach", confidence: 0.9 },
        { tag: "nsfw", confidence: 0.99 },
      ],
      nsfwScore: 0.95,
      nsfwReason: "swimwear",
      nsfwFlagged: false,
      clearAutoNsfw: true,
    });

    const overlay = openOverlayDb(dir, profileId);
    const row = overlay
      .prepare(`SELECT caption, caption_source FROM overlay WHERE file_id = 'f1'`)
      .get() as { caption: string; caption_source: string };
    assert.equal(row.caption, "Someone in a bikini on the beach");
    assert.equal(row.caption_source, "ai");
    assert.ok(
      (
        overlay
          .prepare(`SELECT tag FROM overlay_tag WHERE file_id = 'f1' AND kind = 'llm'`)
          .all() as { tag: string }[]
      ).some((t) => t.tag === "beach"),
    );
    overlay.close();

    const cat = openCatalogDb(dir, catalogId);
    const nsfw = cat
      .prepare(`SELECT flagged FROM nsfw_cache WHERE file_id = 'f1'`)
      .get() as { flagged: number } | undefined;
    assert.equal(nsfw?.flagged ?? 0, 0);

    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId: "f1",
      nsfwScore: 0.85,
      nsfwReason: "adult-nudity",
      nsfwFlagged: true,
    });
    const flagged = cat
      .prepare(`SELECT flagged, method FROM nsfw_cache WHERE file_id = 'f1'`)
      .get() as { flagged: number; method: string };
    assert.equal(flagged.flagged, 1);
    assert.equal(flagged.method, "auto");
    const contentTags = openOverlayDb(dir, profileId)
      .prepare(
        `SELECT tag FROM overlay_tag WHERE file_id = 'f1' AND kind = 'llm' AND tag IN ('nsfw','nudity') ORDER BY tag`,
      )
      .all() as { tag: string }[];
    assert.deepEqual(
      contentTags.map((t) => t.tag),
      ["nsfw", "nudity"],
    );

    service.setNsfwFlag(catalogId, "f1", true);
    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId: "f1",
      nsfwScore: 0,
      nsfwReason: "swimwear",
      nsfwFlagged: false,
      clearAutoNsfw: true,
    });
    const manual = cat
      .prepare(`SELECT flagged, method FROM nsfw_cache WHERE file_id = 'f1'`)
      .get() as { flagged: number; method: string };
    assert.equal(manual.flagged, 1);
    assert.equal(manual.method, "manual");
    cat.close();

    const ov2 = openOverlayDb(dir, profileId);
    ov2.prepare(`UPDATE overlay SET caption = 'Mine', caption_source = 'user' WHERE file_id = 'f1'`).run();
    ov2.close();
    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId: "f1",
      writeCaption: true,
      caption: "AI again",
    });
    const kept = openOverlayDb(dir, profileId)
      .prepare(`SELECT caption FROM overlay WHERE file_id = 'f1'`)
      .get() as { caption: string };
    assert.equal(kept.caption, "Mine");

    service.dismissSceneTag(profileId, "f1", "beach");
    service.ingestAnalysis({
      catalogId,
      profileId,
      fileId: "f1",
      writeTags: true,
      tags: [{ tag: "beach", confidence: 0.9 }],
    });
    const llm = openOverlayDb(dir, profileId)
      .prepare(`SELECT tag FROM overlay_tag WHERE file_id = 'f1' AND kind = 'llm'`)
      .all() as { tag: string }[];
    assert.equal(
      llm.filter((t) => t.tag === "beach").length,
      0,
      "dismissed scene tag must not return as llm",
    );
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});
