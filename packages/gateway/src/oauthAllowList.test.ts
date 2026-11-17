import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openDeploymentDb } from "./db/deployment.js";
import { isAllowed, upsertAccountFromIdentity } from "./oauth.js";
import { newId } from "@mediamaster/shared";

function identity(overrides: Partial<{ email: string | null; subject: string; displayName: string }>) {
  return {
    provider: "google" as const,
    subject: overrides.subject ?? "sub-1",
    email: overrides.email === undefined ? "admin@example.com" : overrides.email,
    displayName: overrides.displayName ?? "Admin",
  };
}

function seedAllow(db: ReturnType<typeof openDeploymentDb>, value: string) {
  db.prepare(`INSERT INTO allow_entry(id, value) VALUES (?, ?)`).run(newId(), value.toLowerCase());
}

test("first sign-in is ungated when allow-list is empty", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-allow-"));
  const db = openDeploymentDb(dir);
  const created = upsertAccountFromIdentity(db, identity({}));
  assert.ok(created.accountId);
  const admin = db.prepare(`SELECT is_admin FROM account WHERE id = ?`).get(created.accountId) as {
    is_admin: number;
  };
  assert.equal(admin.is_admin, 1);
  db.close();
});

test("second account is blocked when allow-list is empty", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-allow-"));
  const db = openDeploymentDb(dir);
  upsertAccountFromIdentity(db, identity({ subject: "first" }));
  assert.throws(
    () => upsertAccountFromIdentity(db, identity({ subject: "second", email: "other@example.com" })),
    (e: Error & { code?: string }) => e.code === "forbidden",
  );
  db.close();
});

test("pre-seeded allow-list gates the first sign-in", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-allow-"));
  const db = openDeploymentDb(dir);
  seedAllow(db, "@allowed.com");
  assert.throws(
    () => upsertAccountFromIdentity(db, identity({ email: "x@other.com" })),
    (e: Error & { code?: string }) => e.code === "forbidden",
  );
  const ok = upsertAccountFromIdentity(db, identity({ email: "x@allowed.com", subject: "ok" }));
  assert.ok(ok.accountId);
  db.close();
});

test("returning users are re-checked against a non-empty allow-list", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-allow-"));
  const db = openDeploymentDb(dir);
  seedAllow(db, "user@example.com");
  upsertAccountFromIdentity(db, identity({ email: "user@example.com", subject: "u1" }));
  db.prepare(`DELETE FROM allow_entry`).run();
  seedAllow(db, "someone-else@example.com");
  assert.throws(
    () => upsertAccountFromIdentity(db, identity({ email: "user@example.com", subject: "u1" })),
    (e: Error & { code?: string }) => e.code === "forbidden",
  );
  db.close();
});

test("isAllowed matches exact email and domain entries", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-allow-"));
  const db = openDeploymentDb(dir);
  assert.equal(isAllowed(db, "a@b.com"), false);
  seedAllow(db, "A@B.com");
  assert.equal(isAllowed(db, "a@b.com"), true);
  assert.equal(isAllowed(db, "c@b.com"), false);
  seedAllow(db, "@corp.io");
  assert.equal(isAllowed(db, "dev@corp.io"), true);
  db.close();
});
