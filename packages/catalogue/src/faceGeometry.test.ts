import assert from "node:assert/strict";
import test from "node:test";
import { FACE_OVERLAP_IOU, faceBoxIou, facesOverlap } from "./faceGeometry.js";

test("faceBoxIou is 1 for identical boxes and low for distant boxes", () => {
  assert.ok(faceBoxIou({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }) > 0.99);
  assert.ok(faceBoxIou({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, { x: 0.7, y: 0.7, w: 0.2, h: 0.2 }) < 0.01);
});

test("facesOverlap matches NMS threshold for near-duplicate boxes", () => {
  const kept = { x: 0.2, y: 0.2, w: 0.3, h: 0.3 };
  const near = { x: 0.22, y: 0.21, w: 0.28, h: 0.3 };
  const far = { x: 0.6, y: 0.6, w: 0.2, h: 0.2 };
  assert.ok(faceBoxIou(kept, near) >= FACE_OVERLAP_IOU);
  assert.equal(facesOverlap(kept, near), true);
  assert.equal(facesOverlap(kept, far), false);
});
