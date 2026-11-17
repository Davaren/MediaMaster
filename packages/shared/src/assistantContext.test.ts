import test from "node:test";
import assert from "node:assert/strict";
import { formatAssistantContext } from "./assistant.js";

test("formatAssistantContext summarizes libraries and selection", () => {
  const text = formatAssistantContext({
    locationId: "loc-1",
    locationLabel: "Beach Trip",
    libraries: [
      { id: "loc-1", label: "Beach Trip", kind: "folder", fileCount: 120 },
      { id: "loc-2", label: "Phone", kind: "ios-backup", fileCount: 40 },
    ],
    selectedMedia: [
      {
        id: "m1",
        name: "sunset.jpg",
        kind: "photo",
        caption: "Orange sky over the water",
        captureTime: Date.UTC(2024, 6, 4),
      },
    ],
  });
  assert.match(text, /Libraries: Beach Trip \[folder\] \(120\); Phone \[ios-backup\] \(40\)/);
  assert.match(text, /Current library: Beach Trip/);
  assert.match(text, /Selected media \(1\): sunset\.jpg id=m1 \(photo 2024-07-04\) — Orange sky/);
});

test("formatAssistantContext returns empty when nothing useful", () => {
  assert.equal(formatAssistantContext(undefined), "");
  assert.equal(formatAssistantContext({}), "");
});

test("formatAssistantContext mentions focused filmstrip target", () => {
  const text = formatAssistantContext({ hasImageTarget: true });
  assert.match(text, /focused for edit\/animate/i);
});

test("formatAssistantContext includes ids and guidance for multiple selections", () => {
  const text = formatAssistantContext({
    selectedMedia: [
      { id: "a1", name: "room.jpg", kind: "photo" },
      { id: "b2", name: "rug.jpg", kind: "photo" },
    ],
    focusedMediaId: "a1",
  });
  assert.match(text, /room\.jpg id=a1/);
  assert.match(text, /\[focused\]/);
  assert.match(text, /rug\.jpg id=b2/);
  assert.match(text, /Focused edit target: room\.jpg id=a1/);
  assert.match(text, /primaryFileId/);
});

test("formatAssistantContext highlights @-mentioned targets", () => {
  const text = formatAssistantContext({
    selectedMedia: [
      { id: "a1", name: "room.jpg", kind: "photo" },
      { id: "b2", name: "rug.jpg", kind: "photo" },
    ],
    focusedMediaId: "a1",
    mentionedTargets: [
      { kind: "library", label: "rug.jpg", mediaId: "b2" },
      { kind: "generated", label: "Generated 1" },
    ],
  });
  assert.match(text, /User @-mentioned this turn \(2\)/);
  assert.match(text, /rug\.jpg id=b2 \(library\)/);
  assert.match(text, /Generated 1 \(generated preview\)/);
  assert.match(text, /Primary @-mention: Generated 1/);
});
