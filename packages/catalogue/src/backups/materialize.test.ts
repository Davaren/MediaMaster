import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { materializeBackupForScan } from "./materialize.js";

test("takeout indexes media; icloud_stub still skips library media", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-mat-"));
  try {
    fs.mkdirSync(path.join(dir, "Takeout"));
    const takeout = await materializeBackupForScan({
      kind: "takeout",
      backupRoot: dir,
      dataDir: dir,
      catalogId: "c1",
    });
    // Forensic: Takeout Photos/Drive media should enter the library.
    assert.equal(takeout.skipLibraryMedia, false);
    assert.equal(typeof takeout.classify, "function");

    fs.writeFileSync(path.join(dir, "Status.plist"), "x");
    fs.mkdirSync(path.join(dir, "Mobile Documents"));
    const stub = await materializeBackupForScan({
      kind: "icloud_stub",
      backupRoot: dir,
      dataDir: dir,
      catalogId: "c2",
    });
    assert.equal(stub.skipLibraryMedia, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
