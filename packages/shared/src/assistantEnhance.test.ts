import assert from "node:assert/strict";
import test from "node:test";
import { buildEnhancePrompt, enhanceOutputSize } from "./assistant.js";

test("buildEnhancePrompt with no sources restores detail", () => {
  assert.match(buildEnhancePrompt(undefined, []), /Restore sharpness/);
});

test("buildEnhancePrompt quotes source instructions against image slots", () => {
  const prompt = buildEnhancePrompt(undefined, [
    { instruction: "add the rug from this photo to the room" },
    { instruction: "change the person's clothing to the clothing in this photo" },
  ]);
  assert.match(prompt, /Edit image 1/);
  assert.match(prompt, /From image 2: add the rug from this photo to the room/);
  assert.match(prompt, /From image 3: change the person's clothing/);
});

test("enhanceOutputSize caps the long edge at 1024", () => {
  assert.equal(enhanceOutputSize(2048, 1024), "1024x512");
  assert.equal(enhanceOutputSize(800, 600), "800x600");
});
