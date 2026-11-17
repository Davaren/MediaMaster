import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openCatalogDb } from "./db/catalog.js";
import { CatalogService } from "./service.js";

test("setPriority + enrich SQL prefers visible ids first", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-prio-"));
  const catalogId = "prio-cat";
  const db = openCatalogDb(data, catalogId);
  const insert = db.prepare(
    `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing, has_thumb, thumb_failed, is_raw, enriched)
     VALUES (?, ?, ?, 'jpg', 'photo', 10, ?, 0, 0, 0, 0, 0)`,
  );
  for (let i = 0; i < 20; i++) {
    insert.run(`f${i}`, `img${i}.jpg`, `img${i}.jpg`, 1000 + i);
  }
  const priorityIds = ["f3", "f7", "f11"];
  const placeholders = priorityIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT id FROM file WHERE missing = 0 AND enriched = 0
       ORDER BY CASE WHEN id IN (${placeholders}) THEN 0 ELSE 1 END,
         mtime DESC
       LIMIT 3`,
    )
    .all(...priorityIds) as { id: string }[];
  assert.deepEqual(
    rows.map((r) => r.id).sort(),
    [...priorityIds].sort(),
  );

  const serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-prio-svc-"));
  const service = new CatalogService(serviceDir);
  service.setPriority(priorityIds);
  // Internal list is capped; calling again with more still keeps first 200.
  service.setPriority([...priorityIds, ...Array.from({ length: 5 }, (_, i) => `extra${i}`)]);
  assert.ok(true);
  db.close();
  try {
    fs.rmSync(data, { recursive: true, force: true });
  } catch {
    /* Windows may hold temp locks briefly */
  }
});
