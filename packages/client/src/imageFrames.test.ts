import test from "node:test";
import assert from "node:assert/strict";
import {
  appendGeneratedFrame,
  focusImageFrameInState,
  libraryFrameId,
  reconcileImageFrames,
  removeImageFrameFromState,
  type ImageFramesState,
} from "./imageFrames.js";

const empty: ImageFramesState = { frames: [], focusedFrameId: null };

test("reconcile syncs library frames from selection order", () => {
  const next = reconcileImageFrames(empty, ["a", "b"]);
  assert.deepEqual(
    next.frames.map((f) => (f.kind === "library" ? f.mediaId : f.id)),
    ["a", "b"],
  );
  assert.equal(next.focusedFrameId, libraryFrameId("b"));
});

test("reconcile preserves generated frames after selection", () => {
  const withGen = appendGeneratedFrame(empty, "data:image/png;base64,one");
  const next = reconcileImageFrames(withGen, ["a"]);
  assert.equal(next.frames.length, 2);
  assert.equal(next.frames[0]?.kind, "library");
  assert.equal(next.frames[1]?.kind, "generated");
  assert.equal(next.focusedFrameId, withGen.focusedFrameId);
});

test("appendGeneratedFrame focuses the new image and dedupes by url", () => {
  const first = appendGeneratedFrame(empty, "data:image/png;base64,one");
  assert.equal(first.frames.length, 1);
  assert.equal(first.focusedFrameId, first.frames[0]?.id);

  const again = appendGeneratedFrame(first, "data:image/png;base64,one");
  assert.equal(again.frames.length, 1);
  assert.equal(again.focusedFrameId, first.frames[0]?.id);

  const second = appendGeneratedFrame(first, "data:image/png;base64,two");
  assert.equal(second.frames.length, 2);
  assert.equal(second.focusedFrameId, second.frames[1]?.id);
});

test("appendGeneratedFrame rejects video previews", () => {
  const next = appendGeneratedFrame(empty, "data:video/mp4;base64,x");
  assert.deepEqual(next, empty);
});

test("changing selection does not steal focus from generated", () => {
  let state = reconcileImageFrames(empty, ["a"]);
  state = appendGeneratedFrame(state, "data:image/png;base64,gen");
  const genId = state.focusedFrameId;
  state = reconcileImageFrames(state, ["a", "b"]);
  assert.equal(state.focusedFrameId, genId);
});

test("removing focused library photo falls back to last library then generated", () => {
  let state = reconcileImageFrames(empty, ["a", "b"]);
  state = focusImageFrameInState(state, libraryFrameId("a"));
  state = appendGeneratedFrame(state, "data:image/png;base64,gen");
  state = focusImageFrameInState(state, libraryFrameId("a"));
  state = reconcileImageFrames(state, ["b"]);
  assert.equal(state.focusedFrameId, libraryFrameId("b"));

  state = focusImageFrameInState(state, libraryFrameId("b"));
  state = reconcileImageFrames(state, []);
  assert.equal(state.frames.length, 1);
  assert.equal(state.frames[0]?.kind, "generated");
  assert.equal(state.focusedFrameId, state.frames[0]?.id);
});

test("focusImageFrameInState ignores unknown ids", () => {
  const state = reconcileImageFrames(empty, ["a"]);
  const next = focusImageFrameInState(state, "missing");
  assert.equal(next.focusedFrameId, state.focusedFrameId);
});

test("removeImageFrameFromState drops library photo and keeps generated", () => {
  let state = reconcileImageFrames(empty, ["a", "b"]);
  state = appendGeneratedFrame(state, "data:image/png;base64,gen");
  state = focusImageFrameInState(state, libraryFrameId("a"));
  state = removeImageFrameFromState(state, libraryFrameId("a"));
  assert.deepEqual(
    state.frames.filter((f) => f.kind === "library").map((f) => f.mediaId),
    ["b"],
  );
  assert.equal(state.frames.some((f) => f.kind === "generated"), true);
  assert.equal(state.focusedFrameId, libraryFrameId("b"));
});

test("removeImageFrameFromState drops generated and refocuses last remaining", () => {
  let state = reconcileImageFrames(empty, ["a"]);
  state = appendGeneratedFrame(state, "data:image/png;base64,one");
  const genId = state.focusedFrameId!;
  state = appendGeneratedFrame(state, "data:image/png;base64,two");
  state = removeImageFrameFromState(state, genId);
  assert.equal(state.frames.filter((f) => f.kind === "generated").length, 1);
  assert.equal(state.focusedFrameId, state.frames[state.frames.length - 1]?.id);
});
