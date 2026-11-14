import assert from "node:assert/strict";
import test from "node:test";
import { needsImageProxy, needsPlaybackTranscode } from "./mediaKinds.js";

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
  assert.equal(needsPlaybackTranscode("clip.mov", "hevc"), true);
  assert.equal(needsPlaybackTranscode("clip.mp4", "hevc"), true);
  assert.equal(needsPlaybackTranscode("clip.mov", "h264"), false);
  assert.equal(needsPlaybackTranscode("photo.jpg"), false);
});

test("HEIC stills need a JPEG image proxy", () => {
  assert.equal(needsImageProxy("IMG_0001.HEIC"), true);
  assert.equal(needsImageProxy("shot.heif"), true);
  assert.equal(needsImageProxy("shot.jpg"), false);
  assert.equal(needsImageProxy("shot.bmp"), false);
});
