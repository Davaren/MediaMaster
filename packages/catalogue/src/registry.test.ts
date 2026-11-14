import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getMountCount, openRegistry, reconcileMountCounts, setMountCount } from "./registry.js";

test("reconcileMountCounts fixes inflated refcounts and zeros orphans", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-registry-"));
  const db = openRegistry(dir);
  try {
    db.prepare(
      `INSERT INTO catalog_registry(id, normalized_path, root_path, created_at) VALUES (?, ?, ?, ?)`,
    ).run("cat-a", "a", "A", Date.now());
    db.prepare(
      `INSERT INTO catalog_registry(id, normalized_path, root_path, created_at) VALUES (?, ?, ?, ?)`,
    ).run("cat-b", "b", "B", Date.now());
    setMountCount(db, "cat-a", 2); // stale: only one real mount
    setMountCount(db, "cat-b", 1); // stale: no mounts left

    const { updated } = reconcileMountCounts(db, [{ catalogId: "cat-a", mountCount: 1 }]);
    assert.equal(updated, 2);
    assert.equal(getMountCount(db, "cat-a"), 1);
    assert.equal(getMountCount(db, "cat-b"), 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
