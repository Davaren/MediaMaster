import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ASSISTANT_CAPABILITIES } from "@mediamaster/shared";
import { libraryFilter, routeAssistant } from "./assistantIntent.js";

const now = new Date(Date.UTC(2026, 5, 1));

test("photos of a person become a person filter", () => {
  const people = [{ id: "s1", name: "Sarah", photoCount: 4 }];
  const filter = libraryFilter("photos of Sarah", { people, now });
  assert.equal(filter.kind, "photo");
  assert.deepEqual(filter.personIds, ["s1"]);
  assert.equal(filter.text, undefined);
  const turn = routeAssistant("photos of Sarah", DEFAULT_ASSISTANT_CAPABILITIES, { now, people });
  assert.equal(turn.tool, "queryLibrary");
  assert.equal(turn.navigateFilter, true);
  assert.deepEqual(turn.filter?.personIds, ["s1"]);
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

test("edit selected uses image generation with selection reference", () => {
  const empty = routeAssistant("Edit the selected photo: make the sky dramatic", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
  });
  assert.equal(empty.tool, "generateMedia");
  assert.match(empty.reply, /Select a photo/i);

  const focusedOnly = routeAssistant(
    "Edit the selected photo: make the sky dramatic",
    DEFAULT_ASSISTANT_CAPABILITIES,
    { now, hasImageTarget: true },
  );
  assert.equal(focusedOnly.tool, "generateMedia");
  assert.equal(focusedOnly.generation?.mode, "image");
  assert.equal(focusedOnly.generation?.useSelected, true);
  assert.match(focusedOnly.generation?.prompt || "", /sky dramatic/i);

  const edit = routeAssistant("Edit the selected photo: make the sky dramatic", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
    selectedIds: ["photo-1"],
  });
  assert.equal(edit.tool, "generateMedia");
  assert.equal(edit.generation?.mode, "image");
  assert.equal(edit.generation?.useSelected, true);
  assert.match(edit.generation?.prompt || "", /sky dramatic/i);
  assert.match(edit.reply, /edit the selected photo/i);

  const transform = routeAssistant("Make this look like a watercolor painting", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
    selectedIds: ["photo-2"],
  });
  assert.equal(transform.tool, "generateMedia");
  assert.equal(transform.generation?.useSelected, true);
  assert.equal(transform.generation?.mode, "image");

  // Selection present: appearance edit without saying "this/selected" must not fall through to chat.
  const clothing = routeAssistant("change clothing to white", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
    selectedIds: ["photo-3"],
  });
  assert.equal(clothing.tool, "generateMedia");
  assert.equal(clothing.generation?.mode, "image");
  assert.equal(clothing.generation?.useSelected, true);
  assert.match(clothing.generation?.prompt || "", /clothing to white/i);
});

test("animate selected starts video with selection reference", () => {
  const empty = routeAssistant("Animate this", DEFAULT_ASSISTANT_CAPABILITIES, { now });
  assert.match(empty.reply, /Select a photo/i);

  const animate = routeAssistant("Animate the selected photo", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
    selectedIds: ["photo-1"],
  });
  assert.equal(animate.tool, "generateMedia");
  assert.equal(animate.generation?.mode, "video");
  assert.equal(animate.generation?.useSelected, true);
  assert.equal(animate.confirmAction, undefined);
});

test("current location scopes library queries", () => {
  const turn = routeAssistant("How many videos do I have?", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
    locationId: "loc-beach",
  });
  assert.equal(turn.tool, "queryLibrary");
  assert.equal(turn.filter?.locationId, "loc-beach");
  assert.equal(turn.filter?.kind, "video");
});

test("what is selected answers from selection context, not library search", () => {
  const empty = routeAssistant("what photo or media is currently selected", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
  });
  assert.equal(empty.tool, "chat");
  assert.match(empty.reply, /Nothing is selected/i);

  const selected = routeAssistant("what photo or media is currently selected", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
    selectedIds: ["a1"],
    selectedMedia: [
      {
        id: "a1",
        name: "sunset.jpg",
        kind: "photo",
        caption: "Orange sky",
        captureTime: Date.UTC(2024, 6, 4),
      },
    ],
  });
  assert.equal(selected.tool, "chat");
  assert.match(selected.reply, /Selected 1 photo/i);
  assert.equal(selected.resultCount, 1);
  assert.deepEqual(selected.sampleIds, ["a1"]);
  assert.equal(selected.filter, undefined);
});

test("describe requires selection", () => {
  const empty = routeAssistant("describe this", DEFAULT_ASSISTANT_CAPABILITIES, { now });
  assert.equal(empty.tool, "describeMedia");
  assert.match(empty.reply, /Select a photo/i);
  const selected = routeAssistant("describe this", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
    selectedIds: ["a", "b"],
  });
  assert.equal(selected.tool, "describeMedia");
  assert.match(selected.reply, /2 selected/);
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
  assert.equal(turn.reply, "Thinking…");
});

test("deterministic fast paths never fall through to Thinking", () => {
  const search = routeAssistant("photos of Sarah", DEFAULT_ASSISTANT_CAPABILITIES, { now });
  assert.equal(search.tool, "queryLibrary");
  assert.notEqual(search.reply, "Thinking…");

  const organize = routeAssistant("Organize my photos", DEFAULT_ASSISTANT_CAPABILITIES, { now });
  assert.equal(organize.tool, "libraryAction");
  assert.notEqual(organize.reply, "Thinking…");

  const generate = routeAssistant("Generate an image of a red ball", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
  });
  assert.equal(generate.tool, "generateMedia");
  assert.equal(generate.generation?.mode, "image");
  assert.notEqual(generate.reply, "Thinking…");

  const edit = routeAssistant("change clothing to white", DEFAULT_ASSISTANT_CAPABILITIES, {
    now,
    selectedIds: ["p1"],
  });
  assert.equal(edit.tool, "generateMedia");
  assert.equal(edit.generation?.useSelected, true);
  assert.notEqual(edit.reply, "Thinking…");
});
