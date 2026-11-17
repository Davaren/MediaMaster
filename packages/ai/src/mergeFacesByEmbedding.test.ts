import assert from "node:assert/strict";
import test from "node:test";
import { mergeFacesByEmbedding, type FaceBox } from "./faces.js";

function emb(values: number[]): Float32Array {
  const a = new Float32Array(values);
  let n = 0;
  for (let i = 0; i < a.length; i++) n += a[i]! * a[i]!;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < a.length; i++) a[i] = a[i]! / n;
  return a;
}

function face(partial: Partial<FaceBox> & { embedding?: Float32Array }): FaceBox {
  return {
    id: partial.id ?? "f",
    fileId: "video-1",
    x: 0.1,
    y: 0.1,
    w: 0.2,
    h: 0.2,
    tier: "essential",
    source: "onnx",
    ...partial,
  };
}

test("mergeFacesByEmbedding collapses near-duplicate embeddings", () => {
  const a = emb([1, 0, 0, 0]);
  const near = emb([0.99, 0.01, 0, 0]);
  const far = emb([0, 1, 0, 0]);
  const merged = mergeFacesByEmbedding([
    face({ id: "1", embedding: a }),
    face({ id: "2", embedding: near }),
    face({ id: "3", embedding: far }),
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged.map((f) => f.id).sort(),
    ["1", "3"],
  );
});

test("mergeFacesByEmbedding caps at max faces", () => {
  const faces = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => {
    const v = new Array(8).fill(0);
    v[i % 8] = 1;
    return face({ id: `f${i}`, embedding: emb(v) });
  });
  const merged = mergeFacesByEmbedding(faces, { maxFaces: 8, cosineThreshold: 0.99 });
  assert.ok(merged.length <= 8);
});
