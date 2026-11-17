import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseVisionJson,
  sanitizeVisionTags,
  shouldFlagNsfw,
} from "./vision.js";

test("parseVisionJson reads caption tags and nsfw fields", () => {
  const r = parseVisionJson(
    JSON.stringify({
      caption: "A beach scene",
      tags: [
        { tag: "beach", confidence: 0.9 },
        { tag: "Sunset", confidence: 0.4 },
      ],
      nsfwScore: 0,
      nsfwReason: "swimwear",
    }),
  );
  assert.ok(r);
  assert.equal(r!.caption, "A beach scene");
  assert.equal(r!.tags.length, 2);
  assert.equal(r!.tags[0]!.tag, "beach");
  assert.equal(r!.nsfwReason, "swimwear");
});

test("parseVisionJson recovers JSON from markdown fence", () => {
  const r = parseVisionJson('```json\n{"caption":"Hi","tags":[],"nsfwScore":0,"nsfwReason":"none"}\n```');
  assert.ok(r);
  assert.equal(r!.caption, "Hi");
});

test("sanitizeVisionTags drops nsfw tags for swimwear", () => {
  const tags = sanitizeVisionTags(
    [
      { tag: "beach", confidence: 0.9 },
      { tag: "nsfw", confidence: 0.99 },
      { tag: "nude", confidence: 0.8 },
      { tag: "low", confidence: 0.1 },
    ],
    "swimwear",
    0.25,
  );
  assert.deepEqual(
    tags.map((t) => t.tag),
    ["beach"],
  );
});

test("shouldFlagNsfw never flags swimwear even at high score", () => {
  assert.equal(shouldFlagNsfw(0.99, "swimwear", 0.7), false);
  assert.equal(shouldFlagNsfw(0.99, "none", 0.7), false);
  assert.equal(shouldFlagNsfw(0.8, "adult-nudity", 0.7), true);
  assert.equal(shouldFlagNsfw(0.5, "adult-nudity", 0.7), false);
  assert.equal(shouldFlagNsfw(0.9, "gore", 0.7), true);
});
