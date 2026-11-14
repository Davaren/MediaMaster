import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ASSISTANT_CAPABILITIES } from "@mediamaster/shared";
import { libraryFilter, routeAssistant } from "./assistantIntent.js";

const now = new Date(Date.UTC(2026, 5, 1));

test("photos of a person become a person filter", () => {
  const filter = libraryFilter("photos of Sarah", now);
  assert.equal(filter.kind, "photo");
  assert.deepEqual(filter.peopleAny, ["Sarah"]);
  assert.equal(filter.text, undefined);
  const turn = routeAssistant("photos of Sarah", DEFAULT_ASSISTANT_CAPABILITIES, { now });
  assert.equal(turn.tool, "queryLibrary");
  assert.equal(turn.navigateFilter, true);
  assert.deepEqual(turn.filter?.peopleAny, ["Sarah"]);
});

test("how many videos counts the video kind", () => {
  const turn = routeAssistant("How many videos do I have?", DEFAULT_ASSISTANT_CAPABILITIES, { now });
  assert.equal(turn.tool, "queryLibrary");
  assert.equal(turn.filter?.kind, "video");
  assert.equal(turn.filter?.text, undefined);
});

test("rated photos and last year resolve to filters", () => {
  const rated = libraryFilter("Find images rated 5", now);
  assert.equal(rated.kind, "photo");
  assert.equal(rated.ratingMin, 5);
  assert.equal(rated.ratingMax, 5);
  const last = libraryFilter("Videos from last year", now);
  assert.equal(last.kind, "video");
  assert.equal(new Date(last.dateFrom!).getUTCFullYear(), 2025);
});

test("organize asks for confirmation and animate-last starts video", () => {
  const organize = routeAssistant("Organize my photos", DEFAULT_ASSISTANT_CAPABILITIES, { now });
  assert.equal(organize.tool, "libraryAction");
  assert.equal(organize.confirmAction?.action, "organize");
  const animate = routeAssistant("Animate the last generated image", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
  });
  assert.equal(animate.tool, "generateMedia");
  assert.equal(animate.generation?.mode, "video");
  assert.equal(animate.generation?.useLastGenerated, true);
  assert.equal(animate.confirmAction, undefined);
});

test("disabled search does not query the library", () => {
  const caps = {
    ...DEFAULT_ASSISTANT_CAPABILITIES,
    search: false,
    tools: { ...DEFAULT_ASSISTANT_CAPABILITIES.tools, queryLibrary: false },
  };
  const turn = routeAssistant("photos from 2024", caps, { now });
  assert.equal(turn.tool, "chat");
  assert.match(turn.reply, /turned off/i);
});

test("conversational hello uses chat, not library search", () => {
  const turn = routeAssistant("Say hello in one short sentence.", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
  });
  assert.equal(turn.tool, "chat");
});
