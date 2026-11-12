import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openDeploymentDb } from "./db/deployment.js";
import { createAnonymousSession, toSessionResponse } from "./session.js";

test("anonymous session uses local default profile", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-gw-"));
  const db = openDeploymentDb(dir);
  const session = createAnonymousSession(db, "browser");
  const resp = toSessionResponse(db, session);
  assert.equal(resp.authenticated, false);
  assert.equal(resp.profile.isLocalDefault, true);
  assert.equal(resp.role, "editor");
  assert.equal(resp.restriction, "block_nsfw");
  db.close();
});
