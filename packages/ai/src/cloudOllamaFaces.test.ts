import assert from "node:assert/strict";
import test from "node:test";
import { parseFaceBoxes } from "./cloudOllamaFaces.js";

test("parseFaceBoxes reads JSON and clamps coordinates", () => {
  const faces = parseFaceBoxes(
    '```json\n{"faces":[{"x":0.1,"y":0.2,"w":0.3,"h":0.4},{"x":-1,"y":2,"w":0.5,"h":0.5}]}\n```',
    "file-a",
  );
  assert.equal(faces.length, 2);
  assert.equal(faces[0]!.fileId, "file-a");
  assert.equal(faces[0]!.tier, "cloud");
  assert.ok(faces[0]!.x >= 0 && faces[0]!.x <= 0.95);
  assert.equal(faces[1]!.x, 0);
  assert.equal(faces[1]!.y, 0.95);
});

test("parseFaceBoxes returns empty on garbage", () => {
  assert.deepEqual(parseFaceBoxes("no json here", "f"), []);
  assert.deepEqual(parseFaceBoxes('{"faces":[]}', "f"), []);
});
