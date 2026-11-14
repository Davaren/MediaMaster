import assert from "node:assert/strict";
import test from "node:test";
import { needsPlaybackTranscode } from "./mediaKinds.js";

test("non-browser video containers need a playback proxy", () => {
  assert.equal(needsPlaybackTranscode("clip.AVI"), true);
  assert.equal(needsPlaybackTranscode("clip.mkv"), true);
  assert.equal(needsPlaybackTranscode("clip.wmv"), true);
  assert.equal(needsPlaybackTranscode("tape.mts"), true);
  assert.equal(needsPlaybackTranscode("tape.m2ts"), true);
  assert.equal(needsPlaybackTranscode("clip.mp4"), false);
  assert.equal(needsPlaybackTranscode("clip.m4v"), false);
  assert.equal(needsPlaybackTranscode("clip.webm"), false);
  assert.equal(needsPlaybackTranscode("clip.mov"), false);
  assert.equal(needsPlaybackTranscode("photo.jpg"), false);
});
