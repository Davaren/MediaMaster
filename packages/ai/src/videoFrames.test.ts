import assert from "node:assert/strict";
import test from "node:test";
import { planVideoSampleSeeks } from "./videoFrames.js";

test("planVideoSampleSeeks off returns empty", () => {
  assert.deepEqual(planVideoSampleSeeks("off", 100), []);
});

test("planVideoSampleSeeks poster returns single seek", () => {
  assert.deepEqual(planVideoSampleSeeks("poster", 100), ["0"]);
});

test("planVideoSampleSeeks multi-sample uses duration fractions", () => {
  assert.deepEqual(planVideoSampleSeeks("multi-sample", 100), [
    "10",
    "30",
    "50",
    "70",
    "90",
  ]);
});

test("planVideoSampleSeeks multi-sample falls back without duration", () => {
  assert.deepEqual(planVideoSampleSeeks("multi-sample", null), [
    "0",
    "1",
    "3",
    "5",
    "10",
  ]);
  assert.deepEqual(planVideoSampleSeeks("multi-sample", 0), ["0", "1", "3", "5", "10"]);
});
