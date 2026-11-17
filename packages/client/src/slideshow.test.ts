import test from "node:test";
import assert from "node:assert/strict";
import { stepViewerIndex } from "./slideshow.js";

const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

test("advances and wraps across the full list when scope is empty or single", () => {
  assert.equal(stepViewerIndex(items, 0, null, 1, true), 1);
  assert.equal(stepViewerIndex(items, 3, null, 1, true), 0);
  assert.equal(stepViewerIndex(items, 1, ["b"], 1, true), 2);
  assert.equal(stepViewerIndex(items, 1, [], 1, true), 2);
});

test("cycles only within a multi-item selection when wrapping", () => {
  const scope = ["a", "c", "d"];
  assert.equal(stepViewerIndex(items, 0, scope, 1, true), 2);
  assert.equal(stepViewerIndex(items, 2, scope, 1, true), 3);
  assert.equal(stepViewerIndex(items, 3, scope, 1, true), 0);
});

test("clamps at selection edges when not wrapping", () => {
  const scope = ["a", "c", "d"];
  assert.equal(stepViewerIndex(items, 0, scope, -1, false), 0);
  assert.equal(stepViewerIndex(items, 3, scope, 1, false), 3);
  assert.equal(stepViewerIndex(items, 2, scope, 1, false), 3);
});

test("falls back to the full list when the current item is outside the scope", () => {
  assert.equal(stepViewerIndex(items, 1, ["a", "c"], 1, true), 2);
});

test("skips scope ids that are not in the loaded items", () => {
  const scope = ["a", "missing", "c"];
  assert.equal(stepViewerIndex(items, 0, scope, 1, true), 2);
});
