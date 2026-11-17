import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AURAFACE_MODELS,
  downloadAuraFaceModels,
  isAuraFaceModelPresent,
  isEnhancedReady,
} from "./auraFaceDownload.js";

test("isAuraFaceModelPresent skips exact-size files and rejects short downloads", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-aura-"));
  try {
    const spec = AURAFACE_MODELS.find((m) => m.filename === "scrfd_10g_bnkps.onnx")!;
    const destDir = path.join(dir, "auraface");
    fs.mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, spec.filename);
    fs.writeFileSync(dest, Buffer.alloc(spec.expectedBytes));
    assert.equal(isAuraFaceModelPresent(dir, spec), true);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(Buffer.alloc(100), { status: 200 })) as typeof fetch;
    try {
      await assert.rejects(
        () => downloadAuraFaceModels(dir),
        /size mismatch|size too small|Failed to download/,
      );
      // Existing good file remains
      assert.equal(fs.statSync(dest).size, spec.expectedBytes);
      assert.ok(!fs.existsSync(`${dest}.part`));
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Second weight still missing → not ready
    assert.equal(isEnhancedReady(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
