import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openDeploymentDb } from "./db/deployment.js";
import { consumeAuthBridge, issueAuthBridge, safeReturnOrigin } from "./oauth.js";

const base = "http://127.0.0.1:8787";

test("safeReturnOrigin accepts loopback clients and the gateway origin", () => {
  assert.equal(safeReturnOrigin("http://localhost:5173/signin", base), "http://localhost:5173");
  assert.equal(safeReturnOrigin("http://127.0.0.1:5173", base), "http://127.0.0.1:5173");
  assert.equal(safeReturnOrigin("http://127.0.0.1:8787/browse", base), "http://127.0.0.1:8787");
  assert.equal(safeReturnOrigin("https://evil.example/phish", base), null);
  assert.equal(safeReturnOrigin("http://127.0.0.1:5173@evil.example", base), null);
  assert.equal(safeReturnOrigin(undefined, base), null);
});

test("auth bridge ticket is single use", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-oauth-"));
  const db = openDeploymentDb(dir);
  const ticket = issueAuthBridge(db, "session-1");
  assert.equal(consumeAuthBridge(db, ticket), "session-1");
  assert.equal(consumeAuthBridge(db, ticket), null);
  db.close();
});
