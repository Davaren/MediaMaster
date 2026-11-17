import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ASSISTANT_CAPABILITIES } from "@mediamaster/shared";
import {
  buildAssistantTools,
  fallbackSelectedMediaGeneration,
  isUncertainOrRejectingAssistantReply,
  mapAssistantToolCall,
} from "./assistantTools.js";
import { parseToolArguments, parseToolCalls } from "./localLlm.js";

test("buildAssistantTools omits disabled capabilities", () => {
  const all = buildAssistantTools(DEFAULT_ASSISTANT_CAPABILITIES);
  assert.ok(all.some((t) => t.function.name === "query_library"));
  assert.ok(all.some((t) => t.function.name === "edit_selected_image"));
  assert.ok(all.some((t) => t.function.name === "enhance_photo"));
  assert.ok(all.some((t) => t.function.name === "swap_face"));
  assert.ok(all.some((t) => t.function.name === "generate_video"));
  assert.ok(all.some((t) => t.function.name === "propose_organize"));

  const noImage = buildAssistantTools({
    ...DEFAULT_ASSISTANT_CAPABILITIES,
    image: false,
  });
  assert.ok(!noImage.some((t) => t.function.name === "edit_selected_image"));
  assert.ok(noImage.some((t) => t.function.name === "generate_video"));

  const noSearch = buildAssistantTools({
    ...DEFAULT_ASSISTANT_CAPABILITIES,
    search: false,
    tools: { ...DEFAULT_ASSISTANT_CAPABILITIES.tools, queryLibrary: false },
  });
  assert.ok(!noSearch.some((t) => t.function.name === "query_library"));
});

test("mapAssistantToolCall maps search, edit, and propose tools", () => {
  const caps = DEFAULT_ASSISTANT_CAPABILITIES;

  const search = mapAssistantToolCall(
    {
      name: "query_library",
      arguments: { text: "beach", person: "sarah", kind: "photo", year: 2024 },
    },
    { capabilities: caps, locationId: "loc-1" },
  );
  assert.equal(search.tool, "queryLibrary");
  assert.equal(search.navigateFilter, true);
  assert.equal(search.filter?.text, "beach");
  assert.equal(search.filter?.kind, "photo");
  assert.deepEqual(search.filter?.peopleAny, ["Sarah"]);
  assert.equal(search.filter?.locationId, "loc-1");
  assert.ok(search.filter?.dateFrom);

  const edit = mapAssistantToolCall(
    { name: "edit_selected_image", arguments: { prompt: "change clothing to white" } },
    { capabilities: caps, selectedIds: ["photo-1"] },
  );
  assert.equal(edit.tool, "generateMedia");
  assert.equal(edit.generation?.mode, "image");
  assert.equal(edit.generation?.useSelected, true);
  assert.match(edit.generation?.prompt || "", /clothing to white/i);

  const noSel = mapAssistantToolCall(
    { name: "edit_selected_image", arguments: { prompt: "make it white" } },
    { capabilities: caps, selectedIds: [] },
  );
  assert.equal(noSel.tool, "generateMedia");
  assert.equal(noSel.generation, undefined);
  assert.match(noSel.reply, /Select a photo/i);

  const focusedOnly = mapAssistantToolCall(
    { name: "edit_selected_image", arguments: { prompt: "make it white" } },
    { capabilities: caps, selectedIds: [], hasImageTarget: true },
  );
  assert.equal(focusedOnly.tool, "generateMedia");
  assert.equal(focusedOnly.generation?.mode, "image");
  assert.equal(focusedOnly.generation?.useSelected, true);

  const organize = mapAssistantToolCall(
    { name: "propose_organize", arguments: {} },
    { capabilities: caps },
  );
  assert.equal(organize.tool, "libraryAction");
  assert.equal(organize.confirmAction?.action, "organize");
  assert.ok(organize.confirmAction?.id);

  const similar = mapAssistantToolCall(
    { name: "find_similar", arguments: {} },
    { capabilities: caps, selectedIds: ["a"] },
  );
  assert.equal(similar.tool, "describeMedia");
  assert.equal(similar.findSimilar, true);

  const locations = mapAssistantToolCall(
    { name: "list_locations", arguments: {} },
    { capabilities: caps },
  );
  assert.equal(locations.tool, "listLibrary");
  assert.equal(locations.listKind, "locations");

  const enhance = mapAssistantToolCall(
    {
      name: "enhance_photo",
      arguments: {
        primaryFileId: "room-1",
        sources: [
          { fileId: "rug-1", instruction: "add the rug from this photo to the room" },
          { fileId: "outfit-1", instruction: "change the person's clothing to the clothing in this photo" },
        ],
      },
    },
    { capabilities: caps },
  );
  assert.equal(enhance.tool, "generateMedia");
  assert.equal(enhance.generation?.action, "enhance");
  assert.equal(enhance.generation?.primaryFileId, "room-1");
  assert.equal(enhance.generation?.sources?.length, 2);

  const enhanceSelected = mapAssistantToolCall(
    { name: "enhance_photo", arguments: {} },
    { capabilities: caps, selectedIds: ["sel-1"] },
  );
  assert.equal(enhanceSelected.generation?.primaryFileId, "sel-1");
  assert.equal(enhanceSelected.generation?.action, "enhance");

  const enhanceFocusedAmongMany = mapAssistantToolCall(
    { name: "enhance_photo", arguments: {} },
    {
      capabilities: caps,
      selectedIds: ["room-1", "rug-1"],
      focusedMediaId: "rug-1",
    },
  );
  assert.equal(enhanceFocusedAmongMany.generation?.primaryFileId, "rug-1");

  const enhanceFirstWhenMany = mapAssistantToolCall(
    { name: "enhance_photo", arguments: {} },
    { capabilities: caps, selectedIds: ["room-1", "rug-1"] },
  );
  assert.equal(enhanceFirstWhenMany.generation?.primaryFileId, "room-1");

  const swap = mapAssistantToolCall(
    {
      name: "swap_face",
      arguments: { targetFileId: "vid-1", faceFileId: "face-photo", faceId: "face-det-1" },
    },
    { capabilities: caps },
  );
  assert.equal(swap.generation?.action, "swap");
  assert.equal(swap.generation?.primaryFileId, "vid-1");
  assert.equal(swap.generation?.faceFileId, "face-photo");
  assert.equal(swap.generation?.faceId, "face-det-1");
});

test("parseToolCalls reads OpenAI-shaped function arguments", () => {
  const calls = parseToolCalls([
    {
      function: {
        name: "edit_selected_image",
        arguments: JSON.stringify({ prompt: "make sky dramatic" }),
      },
    },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.name, "edit_selected_image");
  assert.equal(calls[0]?.arguments.prompt, "make sky dramatic");
  assert.deepEqual(parseToolArguments('{"rating":5}'), { rating: 5 });
  assert.deepEqual(parseToolArguments("{"), {});
});

test("uncertain or rejecting replies fall back to selected media generation", () => {
  assert.equal(
    isUncertainOrRejectingAssistantReply(
      "I can't edit or modify images — I'm a library/file-management assistant.",
    ),
    true,
  );
  assert.equal(isUncertainOrRejectingAssistantReply("Try Photoshop or Lightroom."), true);
  assert.equal(isUncertainOrRejectingAssistantReply("I'm not sure what you mean."), true);
  assert.equal(isUncertainOrRejectingAssistantReply("Found 12 photos."), false);

  const caps = DEFAULT_ASSISTANT_CAPABILITIES;
  const edit = fallbackSelectedMediaGeneration("change clothing to white", {
    capabilities: caps,
    selectedIds: ["p1"],
    selectedMedia: [{ id: "p1", name: "a.jpg", kind: "photo" }],
  });
  assert.equal(edit?.tool, "generateMedia");
  assert.equal(edit?.generation?.mode, "image");
  assert.equal(edit?.generation?.useSelected, true);
  assert.match(edit?.generation?.prompt || "", /clothing to white/i);

  const animate = fallbackSelectedMediaGeneration("add gentle motion", {
    capabilities: caps,
    selectedIds: ["v1"],
    selectedMedia: [{ id: "v1", name: "clip.mp4", kind: "video" }],
  });
  assert.equal(animate?.generation?.mode, "video");
  assert.equal(animate?.generation?.useSelected, true);

  assert.equal(
    fallbackSelectedMediaGeneration("change clothing to white", {
      capabilities: caps,
      selectedIds: [],
    }),
    null,
  );

  const focusedFallback = fallbackSelectedMediaGeneration("change clothing to white", {
    capabilities: caps,
    selectedIds: [],
    hasImageTarget: true,
  });
  assert.equal(focusedFallback?.tool, "generateMedia");
  assert.equal(focusedFallback?.generation?.mode, "image");
  assert.equal(focusedFallback?.generation?.useSelected, true);
});
