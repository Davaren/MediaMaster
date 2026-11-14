import assert from "node:assert/strict";
import test from "node:test";
import { obfuscateSample, variationsForTier } from "./passwordVariations.js";

test("variationsForTier exact keeps seeds only", () => {
  const v = variationsForTier(["Secret", "Other"], "exact", 64);
  assert.deepEqual(v.sort(), ["Other", "Secret"]);
});

test("variationsForTier moderate adds case and suffix variants", () => {
  const v = variationsForTier(["abc"], "moderate", 200);
  assert.ok(v.includes("abc"));
  assert.ok(v.includes("Abc"));
  assert.ok(v.some((p) => p.endsWith("!")));
});

test("obfuscateSample hides middle characters", () => {
  assert.equal(obfuscateSample("ab"), "**");
  assert.equal(obfuscateSample("longpassword"), "l******d");
});