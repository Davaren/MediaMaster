import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { emptyEditDocument, type EditDocument } from "@mediamaster/shared";
import { buildCurveLut, renderEdit } from "./edit.js";

test("buildCurveLut mid 0.5 is near identity", () => {
  const lut = buildCurveLut(0.5);
  assert.equal(lut[0], 0);
  assert.equal(lut[255], 255);
  assert.ok(Math.abs(lut[128]! - 128) <= 2);
});

test("renderEdit with adjustment and shape produces non-empty different PNG", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-edit-"));
  const src = path.join(dir, "src.jpg");
  const out = path.join(dir, "out.png");
  await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 40, g: 80, b: 120 } },
  })
    .jpeg()
    .toFile(src);
  const srcBytes = fs.readFileSync(src);
  const doc: EditDocument = {
    ...emptyEditDocument(),
    adjustments: { brightness: 0.2, contrast: 0.1, saturation: 0, hue: 0 },
    layers: [
      {
        id: "shape-1",
        type: "shape",
        visible: true,
        opacity: 1,
        shape: "rect",
        stroke: "#ffffff",
        fill: "#ff0000",
        points: [
          { x: 0.1, y: 0.1 },
          { x: 0.4, y: 0.4 },
        ],
      },
      {
        id: "adj-1",
        type: "adjustment",
        visible: true,
        opacity: 1,
        adjustment: "autoLevel",
        amount: 1,
      },
    ],
  };
  await renderEdit(src, doc, out, { format: "png" });
  assert.ok(fs.existsSync(out));
  const outBytes = fs.readFileSync(out);
  assert.ok(outBytes.length > 100);
  assert.notDeepEqual([...outBytes.slice(0, 32)], [...srcBytes.slice(0, 32)]);
  fs.rmSync(dir, { recursive: true, force: true });
});
