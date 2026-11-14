import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildTestAbFile, extractAbToDirectory, readAbHeader } from "./androidAb.js";

test("build and stream-extract unencrypted .ab", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ab-"));
  const abPath = path.join(dir, "phone.ab");
  const outDir = path.join(dir, "out");
  try {
    await buildTestAbFile(abPath, [
      { name: "DCIM/Camera/a.jpg", content: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) },
      { name: "Music/song.mp3", content: Buffer.from("ID3") },
    ]);
    const header = readAbHeader(abPath);
    assert.equal(header.encryption, "none");
    assert.equal(header.compressed, true);
    const { extractRoot } = await extractAbToDirectory({ abPath, outDir });
    assert.ok(fs.existsSync(path.join(extractRoot, "DCIM", "Camera", "a.jpg")));
    assert.ok(fs.existsSync(path.join(extractRoot, "Music", "song.mp3")));
    // Second call reuses extract
    const again = await extractAbToDirectory({ abPath, outDir });
    assert.equal(again.extractRoot, extractRoot);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
