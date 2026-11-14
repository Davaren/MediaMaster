import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { migrateOverlayDb } from "./db/migrate.js";
import {
  addToStack,
  createStack,
  dissolveStack,
  getStack,
  removeFromStack,
  setStackCover,
  stackCoverMap,
} from "./stacks.js";

test("create stack, cover, add, remove, dissolve", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-stacks-"));
  const dbPath = path.join(dir, "overlay.sqlite");
  const db = new Database(dbPath);
  try {
    migrateOverlayDb(db);
    const stack = createStack(db, ["a", "b", "c"]);
    assert.equal(stack.fileIds.length, 3);
    assert.equal(stack.coverFileId, "a");
    setStackCover(db, stack.id, "b");
    assert.equal(getStack(db, stack.id)?.coverFileId, "b");
    const covers = stackCoverMap(db);
    assert.equal(covers.get(stack.id), "b");
    addToStack(db, stack.id, ["d"]);
    assert.deepEqual(getStack(db, stack.id)?.fileIds, ["a", "b", "c", "d"]);
    removeFromStack(db, stack.id, ["a", "c"]);
    const mid = getStack(db, stack.id);
    assert.ok(mid);
    assert.equal(mid!.fileIds.length, 2);
    dissolveStack(db, stack.id);
    assert.equal(getStack(db, stack.id), null);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("removing down to one member dissolves", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-stacks2-"));
  const db = new Database(path.join(dir, "overlay.sqlite"));
  try {
    migrateOverlayDb(db);
    const stack = createStack(db, ["x", "y"]);
    removeFromStack(db, stack.id, ["x"]);
    assert.equal(getStack(db, stack.id), null);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
