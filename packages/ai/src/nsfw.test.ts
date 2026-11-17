import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  pickNsfwIndex,
  resetNsfwSessionForTests,
  scoreNsfwImage,
  softmaxForTests,
} from "./nsfw.js";
import { isNsfwModelPresent } from "./nsfwModelDownload.js";

test("pickNsfwIndex finds nsfw label", () => {
  assert.equal(pickNsfwIndex({ "0": "normal", "1": "nsfw" }), 1);
  assert.equal(pickNsfwIndex({ "0": "sfw", "1": "NSFW" }), 1);
  assert.equal(pickNsfwIndex({ "0": "a", "1": "b" }), 1);
});

test("softmax sums to 1", () => {
  const p = softmaxForTests(new Float32Array([1, 2, 3]));
  const sum = p[0]! + p[1]! + p[2]!;
  assert.ok(Math.abs(sum - 1) < 1e-5);
  assert.ok(p[2]! > p[1]! && p[1]! > p[0]!);
});

test("scoreNsfwImage returns null when model missing", async () => {
  resetNsfwSessionForTests();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-nsfw-"));
  assert.equal(isNsfwModelPresent(dir), false);
  const score = await scoreNsfwImage(path.join(dir, "nope.jpg"), dir);
  assert.equal(score, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("scoreNsfwImage returns null for missing file even if modelsDir empty", async () => {
  resetNsfwSessionForTests();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-nsfw-"));
  const score = await scoreNsfwImage(path.join(dir, "missing.jpg"), dir);
  assert.equal(score, null);
  fs.rmSync(dir, { recursive: true, force: true });
});
