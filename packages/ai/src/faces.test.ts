import test from "node:test";
import assert from "node:assert/strict";
import { detectFacesForPhoto, stubDetectFaces, embeddingToBuffer } from "./faces.js";

test("stubDetectFaces returns one normalized box with embedding", () => {
  const faces = stubDetectFaces("file-1");
  assert.equal(faces.length, 1);
  assert.equal(faces[0]!.fileId, "file-1");
  assert.ok(faces[0]!.w > 0 && faces[0]!.h > 0);
  assert.equal(faces[0]!.embedding?.length, 128);
  assert.ok(embeddingToBuffer(faces[0]!.embedding));
});

test("detectFacesForPhoto falls back without models", async () => {
  const faces = await detectFacesForPhoto("f2", null, pathThatDoesNotExist(), "essential");
  assert.equal(faces.length, 1);
  assert.equal(faces[0]!.tier, "essential");
});

function pathThatDoesNotExist(): string {
  return "D:\\Development\\MediaMaster\\packages\\ai\\__no_models__";
}
