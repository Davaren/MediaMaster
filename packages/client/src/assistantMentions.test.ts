import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMentionCandidates,
  filterMentionCandidates,
  findActiveMentionQuery,
  insertMentionCandidate,
  mentionTokenFromLabel,
  mentionsStillInText,
  primaryMentionInText,
  resolveMentionsInText,
} from "./assistantMentions.js";

test("mentionTokenFromLabel uses bare @ for simple names", () => {
  assert.equal(mentionTokenFromLabel("sunset.jpg"), "@sunset.jpg");
  assert.equal(mentionTokenFromLabel("Generated 1"), "@[Generated 1]");
});

test("buildMentionCandidates labels library and generated frames", () => {
  const candidates = buildMentionCandidates(
    [
      { id: "library:m1", kind: "library", mediaId: "m1" },
      { id: "generated:1", kind: "generated", url: "data:image/png;base64,aaa" },
    ],
    [{ id: "m1", name: "room.jpg", kind: "photo" }],
    (id) => `thumb:${id}`,
  );
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0]!.token, "@room.jpg");
  assert.equal(candidates[0]!.thumbSrc, "thumb:m1");
  assert.equal(candidates[1]!.token, "@[Generated 1]");
  assert.equal(candidates[1]!.kind, "generated");
});

test("findActiveMentionQuery detects @ at caret", () => {
  assert.deepEqual(findActiveMentionQuery("edit @ro", 8), { start: 5, end: 8, query: "ro" });
  assert.deepEqual(findActiveMentionQuery("@", 1), { start: 0, end: 1, query: "" });
  assert.equal(findActiveMentionQuery("email me@x.com", 14), null);
  assert.deepEqual(findActiveMentionQuery("use @[Gen", 9), { start: 4, end: 9, query: "Gen" });
});

test("insertMentionCandidate replaces query and tracks mention", () => {
  const candidate = {
    frameId: "library:m1",
    kind: "library" as const,
    mediaId: "m1",
    label: "room.jpg",
    token: "@room.jpg",
  };
  const result = insertMentionCandidate("edit @ro", { start: 5, end: 8, query: "ro" }, candidate);
  assert.equal(result.text, "edit @room.jpg ");
  assert.equal(result.caret, 15);
  assert.equal(result.mention.mediaId, "m1");
});

test("filter and primary mention helpers", () => {
  const candidates = buildMentionCandidates(
    [
      { id: "library:a", kind: "library", mediaId: "a" },
      { id: "library:b", kind: "library", mediaId: "b" },
    ],
    [
      { id: "a", name: "room.jpg", kind: "photo" },
      { id: "b", name: "rug.jpg", kind: "photo" },
    ],
    () => "",
  );
  assert.equal(filterMentionCandidates(candidates, "rug").length, 1);
  const mentions = candidates.map((c) => ({
    token: c.token,
    frameId: c.frameId,
    kind: c.kind,
    mediaId: c.mediaId,
    label: c.label,
  }));
  const text = "edit @room.jpg using @rug.jpg";
  assert.equal(mentionsStillInText(text, mentions).length, 2);
  assert.equal(primaryMentionInText(text, mentions)?.mediaId, "b");
  assert.equal(mentionsStillInText("edit something", mentions).length, 0);
  const resolved = resolveMentionsInText("animate @room.jpg", [], candidates);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]!.mediaId, "a");
});
