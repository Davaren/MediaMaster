import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ESSENTIAL_MODELS,
  downloadEssentialModels,
  isEssentialModelPresent,
  isEssentialReady,
} from "./essentialModelDownload.js";

test("isEssentialModelPresent accepts exact-size files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ess-"));
  try {
    for (const spec of ESSENTIAL_MODELS) {
      fs.writeFileSync(path.join(dir, spec.filename), Buffer.alloc(spec.expectedBytes));
      assert.equal(isEssentialModelPresent(dir, spec), true);
    }
    assert.equal(isEssentialReady(dir), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadEssentialModels rejects size mismatch and keeps existing good files", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ess-dl-"));
  try {
    const first = ESSENTIAL_MODELS[0]!;
    fs.writeFileSync(path.join(dir, first.filename), Buffer.alloc(first.expectedBytes));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(Buffer.alloc(100), { status: 200 })) as typeof fetch;
    try {
      await assert.rejects(() => downloadEssentialModels(dir), /size mismatch|Failed to download/);
      assert.equal(fs.statSync(path.join(dir, first.filename)).size, first.expectedBytes);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(isEssentialReady(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
