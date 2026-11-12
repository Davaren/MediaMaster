import assert from "node:assert/strict";
import test from "node:test";
import { normalizeLibraryPath } from "./pathNormalize.js";

test("normalizeLibraryPath resolves and NFC-normalizes", () => {
  const a = normalizeLibraryPath(".");
  assert.ok(a.length > 0);
  assert.equal(a, normalizeLibraryPath(a));
});
