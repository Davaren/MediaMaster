import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openDeploymentDb } from "./db/deployment.js";
import { addKnownPassword, listKnownPasswords, removeKnownPassword } from "./knownPasswords.js";

test("known passwords are stored encrypted and listed masked", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-pw-"));
  const db = openDeploymentDb(dataDir);
  const added = addKnownPassword(db, dataDir, "alpha");
  assert.equal(added.added, true);
  assert.equal(addKnownPassword(db, dataDir, "alpha").added, false);
  const listed = listKnownPasswords(db, dataDir);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.masked.includes("alpha"), false);
  const raw = db.prepare(`SELECT ciphertext FROM known_password`).get() as { ciphertext: string };
  assert.equal(raw.ciphertext.includes("alpha"), false);
  assert.equal(removeKnownPassword(db, dataDir, listed[0]!.id).length, 0);
  db.close();
});
