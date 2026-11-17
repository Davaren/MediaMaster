import test from "node:test";
import assert from "node:assert/strict";
import {
  isImagePreviewUrl,
  resolveGenerationReference,
} from "./resolveGenerationReference.js";

test("no reference flags returns empty", () => {
  const r = resolveGenerationReference({
    focusedFrame: { id: "library:a", kind: "library", mediaId: "a" },
  });
  assert.equal(r.referenceImageDataUrl, undefined);
  assert.equal(r.referenceIds, undefined);
  assert.equal(r.error, undefined);
});

test("useLastGenerated with focused generated frame", () => {
  const r = resolveGenerationReference({
    focusedFrame: { id: "generated:1", kind: "generated", url: "data:image/png;base64,aaa" },
    useLastGenerated: true,
  });
  assert.equal(r.referenceImageDataUrl, "data:image/png;base64,aaa");
  assert.equal(r.referenceIds, undefined);
  assert.equal(r.error, undefined);
});

test("useLastGenerated without focused frame errors", () => {
  const r = resolveGenerationReference({
    focusedFrame: null,
    useLastGenerated: true,
  });
  assert.match(r.error || "", /Generate an image first/i);
});

test("useSelected with focused library frame", () => {
  const r = resolveGenerationReference({
    focusedFrame: { id: "library:a", kind: "library", mediaId: "a" },
    useSelected: true,
  });
  assert.deepEqual(r.referenceIds, ["a"]);
  assert.equal(r.referenceImageDataUrl, undefined);
});

test("useSelected with focused generated frame", () => {
  const r = resolveGenerationReference({
    focusedFrame: { id: "generated:2", kind: "generated", url: "data:image/png;base64,bbb" },
    useSelected: true,
  });
  assert.equal(r.referenceImageDataUrl, "data:image/png;base64,bbb");
  assert.equal(r.referenceIds, undefined);
});

test("useSelected without focused frame errors", () => {
  const r = resolveGenerationReference({
    focusedFrame: null,
    useSelected: true,
  });
  assert.match(r.error || "", /Select or generate an image first/i);
});

test("isImagePreviewUrl rejects video data urls", () => {
  assert.equal(isImagePreviewUrl("data:image/png;base64,x"), true);
  assert.equal(isImagePreviewUrl("data:video/mp4;base64,x"), false);
});
