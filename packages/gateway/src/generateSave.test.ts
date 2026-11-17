import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePreviewForTests } from "./generateSave.js";

test("decodePreview reads data URL bytes", () => {
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const url = `data:image/png;base64,${pngHeader.toString("base64")}`;
  const decoded = decodePreviewForTests(url);
  assert.ok(decoded);
  assert.equal(decoded!.ext, "png");
  assert.deepEqual([...decoded!.bytes], [...pngHeader]);
});

test("decodePreview rejects empty non-data urls", () => {
  assert.equal(decodePreviewForTests("not-a-url"), null);
});
