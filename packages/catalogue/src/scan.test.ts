import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb } from "./db/catalog.js";
import { discoverFolder } from "./scan.js";

test("discoverFolder inserts discover-ready rows", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mm-scan-"));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "mm-data-"));
  fs.writeFileSync(path.join(root, "a.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  fs.writeFileSync(path.join(root, "Thumbs.db"), Buffer.from("x"));
  fs.mkdirSync(path.join(root, "sub"));
  fs.writeFileSync(path.join(root, "sub", "b.png"), Buffer.from("png"));

  const db = openCatalogDb(data, "cat1");
  const phases: string[] = [];
  const result = await discoverFolder(db, root, undefined, {
    onProgress: (p) => phases.push(p.phase),
    shouldCancel: () => false,
    isPaused: () => false,
  });
  assert.equal(result.seen, 2);
  assert.ok(phases.includes("discover-ready"));
  const count = (db.prepare(`SELECT COUNT(*) AS c FROM file`).get() as { c: number }).c;
  assert.equal(count, 2);
  db.close();
});
