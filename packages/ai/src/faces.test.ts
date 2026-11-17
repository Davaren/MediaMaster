import test from "node:test";
import assert from "node:assert/strict";
import {
  detectFacesForPhoto,
  stubDetectFaces,
  embeddingToBuffer,
  embeddingToBase64,
  faceBoxIou,
  l2Normalize,
  suppressOverlappingFaceBoxes,
} from "./faces.js";

test("stubDetectFaces returns one normalized box without embedding", () => {
  const faces = stubDetectFaces("file-1");
  assert.equal(faces.length, 1);
  assert.equal(faces[0]!.fileId, "file-1");
  assert.ok(faces[0]!.w > 0 && faces[0]!.h > 0);
  assert.equal(faces[0]!.source, "stub");
  assert.equal(faces[0]!.embedding, undefined);
  assert.equal(embeddingToBuffer(faces[0]!.embedding), null);
  assert.equal(embeddingToBase64(faces[0]!.embedding), null);
});

test("l2Normalize unit length", () => {
  const v = new Float32Array([3, 4]);
  const n = l2Normalize(v);
  assert.ok(Math.abs(Math.hypot(n[0]!, n[1]!) - 1) < 1e-5);
});

test("faceBoxIou is 1 for identical boxes and low for distant boxes", () => {
  assert.ok(faceBoxIou({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }) > 0.99);
  assert.ok(faceBoxIou({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, { x: 0.7, y: 0.7, w: 0.2, h: 0.2 }) < 0.01);
});

test("suppressOverlappingFaceBoxes keeps the higher-score redundant box", () => {
  const kept = suppressOverlappingFaceBoxes(
    [
      { id: "a", x: 0.1, y: 0.1, w: 0.3, h: 0.3 },
      { id: "b", x: 0.12, y: 0.12, w: 0.28, h: 0.28 },
      { id: "c", x: 0.6, y: 0.6, w: 0.2, h: 0.2 },
    ],
    { scores: [0.6, 0.95, 0.8], iouThreshold: 0.45 },
  );
  assert.equal(kept.length, 2);
  assert.equal(kept[0]!.id, "b");
  assert.equal(kept[1]!.id, "c");
});

test("suppressOverlappingFaceBoxes without scores keeps the larger box", () => {
  const kept = suppressOverlappingFaceBoxes(
    [
      { id: "small", x: 0.2, y: 0.2, w: 0.15, h: 0.15 },
      { id: "large", x: 0.18, y: 0.18, w: 0.25, h: 0.25 },
    ],
    { iouThreshold: 0.3 },
  );
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.id, "large");
});

test("detectFacesForPhoto cloud without endpoint returns stub", async () => {
  const faces = await detectFacesForPhoto("f-cloud", null, pathThatDoesNotExist(), "cloud", null, {
    provider: "ollama",
  });
  assert.equal(faces.length, 1);
  assert.equal(faces[0]!.tier, "cloud");
  assert.equal(faces[0]!.source, "stub");
});

test("detectFacesForPhoto falls back without models", async () => {
  const faces = await detectFacesForPhoto("f2", null, pathThatDoesNotExist(), "essential");
  assert.equal(faces.length, 1);
  assert.equal(faces[0]!.tier, "essential");
  assert.equal(faces[0]!.source, "stub");
});

function pathThatDoesNotExist(): string {
  return "D:\\Development\\MediaMaster\\packages\\ai\\__no_models__";
}
