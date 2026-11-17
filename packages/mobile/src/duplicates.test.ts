import assert from "node:assert/strict";
import { test } from "node:test";
import { findExactDuplicates } from "./duplicates.js";

test("findExactDuplicates groups by name and size", () => {
  const groups = findExactDuplicates([
    { id: "1", name: "a.jpg", sizeBytes: 100 },
    { id: "2", name: "a.jpg", sizeBytes: 100 },
    { id: "3", name: "a.jpg", sizeBytes: 200 },
    { id: "4", name: "b.jpg", sizeBytes: 100 },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.items.length, 2);
  assert.deepEqual(
    groups[0]!.items.map((i) => i.id).sort(),
    ["1", "2"],
  );
});

test("findExactDuplicates returns empty when all unique", () => {
  assert.equal(
    findExactDuplicates([
      { id: "1", name: "a.jpg", sizeBytes: 1 },
      { id: "2", name: "b.jpg", sizeBytes: 1 },
    ]).length,
    0,
  );
});
