import assert from "node:assert/strict";
import test from "node:test";
import { isNsfwContentTag, NSFW_CONTENT_TAGS, tagsIndicateNsfw } from "./nsfwContentTags.js";

test("NSFW_CONTENT_TAGS includes nsfw and nudity", () => {
  assert.deepEqual([...NSFW_CONTENT_TAGS], ["nsfw", "nudity"]);
});

test("isNsfwContentTag is case-insensitive", () => {
  assert.equal(isNsfwContentTag("NSFW"), true);
  assert.equal(isNsfwContentTag(" Nudity "), true);
  assert.equal(isNsfwContentTag("beach"), false);
});

test("tagsIndicateNsfw matches either content tag", () => {
  assert.equal(tagsIndicateNsfw(["beach", "nsfw"]), true);
  assert.equal(tagsIndicateNsfw(["nudity"]), true);
  assert.equal(tagsIndicateNsfw(["beach", "sunset"]), false);
});
