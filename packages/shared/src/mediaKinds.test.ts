import assert from "node:assert/strict";
import test from "node:test";
import {
  isSupportedMediaName,
  kindFromExtension,
  needsImageProxy,
  needsPlaybackTranscode,
  prefersPlaybackRemux,
} from "./mediaKinds.js";

test("non-browser video containers need a playback proxy", () => {
  assert.equal(needsPlaybackTranscode("clip.AVI"), true);
  assert.equal(needsPlaybackTranscode("clip.mkv"), true);
  assert.equal(needsPlaybackTranscode("clip.wmv"), true);
  assert.equal(needsPlaybackTranscode("tape.mts"), true);
  assert.equal(needsPlaybackTranscode("tape.m2ts"), true);
  assert.equal(needsPlaybackTranscode("clip.3gp"), true);
  assert.equal(needsPlaybackTranscode("stream.ts"), true);
  assert.equal(needsPlaybackTranscode("clip.mp4"), false);
  assert.equal(needsPlaybackTranscode("clip.m4v"), false);
  assert.equal(needsPlaybackTranscode("clip.webm"), false);
  assert.equal(needsPlaybackTranscode("clip.mov"), true);
  assert.equal(needsPlaybackTranscode("clip.mov", "hevc"), true);
  assert.equal(needsPlaybackTranscode("clip.mov", "h264"), true);
  assert.equal(needsPlaybackTranscode("clip.mov", "other"), true);
  assert.equal(needsPlaybackTranscode("clip.mp4", "hevc"), true);
  assert.equal(needsPlaybackTranscode("clip.mp4", "other"), true);
  assert.equal(needsPlaybackTranscode("clip.mp4", "h264"), false);
  assert.equal(needsPlaybackTranscode("photo.jpg"), false);
});

test("H.264 QuickTime can use a remux proxy", () => {
  assert.equal(prefersPlaybackRemux("clip.mov", "h264"), true);
  assert.equal(prefersPlaybackRemux("clip.mov", "hevc"), false);
  assert.equal(prefersPlaybackRemux("clip.mp4", "h264"), true);
  assert.equal(prefersPlaybackRemux("clip.avi", "h264"), false);
});

test("HEIC stills need a JPEG image proxy", () => {
  assert.equal(needsImageProxy("IMG_0001.HEIC"), true);
  assert.equal(needsImageProxy("shot.heif"), true);
  assert.equal(needsImageProxy("shot.jpg"), false);
  assert.equal(needsImageProxy("shot.bmp"), false);
  assert.equal(needsImageProxy("shot.avif"), false);
});

test("Android media containers are indexed by kind", () => {
  assert.equal(kindFromExtension(".3gp"), "video");
  assert.equal(kindFromExtension(".ts"), "video");
  assert.equal(kindFromExtension(".amr"), "audio");
  assert.equal(kindFromExtension(".avif"), "photo");
  assert.equal(isSupportedMediaName("voice.AMR"), true);
  assert.equal(isSupportedMediaName("clip.3GP"), true);
  assert.equal(isSupportedMediaName("photo.AVIF"), true);
});
