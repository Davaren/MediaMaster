import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { openDeploymentDb } from "./db/deployment.js";
import { storeSecret } from "./secrets.js";
import { exportCatalogBackup, restoreCatalogBackup, CatalogBackupError } from "./catalogBackup.js";
import { buildDiagnosticsBundlePayload } from "./diagnosticsBundle.js";
import { scrubProfileSettingsForClient } from "./settingsScrub.js";

const FAKE_API_KEY = "fake-sk-diagnostic-key-zz-77881";

test("exportCatalogBackup scrubs secrets and restore requires confirm", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-cat-backup-"));
  const db = openDeploymentDb(dataDir);

  const secretPtr = storeSecret(db, dataDir, "oauth-client-secret-value");
  db.prepare(`UPDATE oauth_provider SET client_id = ?, secret_ptr = ? WHERE id = 'google'`).run(
    "client-id",
    secretPtr,
  );
  const profileId = (
    db.prepare(`SELECT id FROM profile WHERE account_id IS NULL LIMIT 1`).get() as { id: string }
  ).id;
  db.prepare(`UPDATE profile_setting SET json = ? WHERE profile_id = ?`).run(
    JSON.stringify({
      captionApiKey: FAKE_API_KEY,
      captionApiKeyPtr: secretPtr,
      assistantChatApiKey: "also-secret",
    }),
    profileId,
  );
  const sid = "sess-test-1";
  db.prepare(
    `INSERT INTO session(id, account_id, active_profile_id, created_at, last_seen, client_kind)
     VALUES (?, NULL, ?, ?, ?, 'browser')`,
  ).run(sid, profileId, Date.now(), Date.now());

  const overlayDir = path.join(dataDir, "profiles", profileId);
  fs.mkdirSync(overlayDir, { recursive: true });
  fs.writeFileSync(path.join(overlayDir, "overlay.sqlite"), "overlay-bytes");

  const catalogId = "cat-a";
  const catalogDir = path.join(dataDir, "catalogs", catalogId);
  fs.mkdirSync(catalogDir, { recursive: true });
  const catDb = new Database(path.join(catalogDir, "catalog.sqlite"));
  catDb.exec(`CREATE TABLE IF NOT EXISTS file (id TEXT PRIMARY KEY)`);
  catDb.close();

  db.close();

  const backupPath = exportCatalogBackup(dataDir);
  const deployCopy = path.join(backupPath, "deployment.sqlite");
  assert.ok(fs.existsSync(deployCopy));

  const rawDeploy = fs.readFileSync(deployCopy, "utf8");
  assert.equal(rawDeploy.includes("oauth-client-secret-value"), false);
  assert.equal(rawDeploy.includes(FAKE_API_KEY), false);

  const scrubbed = new Database(deployCopy, { readonly: true });
  assert.equal(
    (scrubbed.prepare(`SELECT COUNT(*) AS c FROM secret_store`).get() as { c: number }).c,
    0,
  );
  assert.equal((scrubbed.prepare(`SELECT COUNT(*) AS c FROM session`).get() as { c: number }).c, 0);
  assert.equal(
    (scrubbed.prepare(`SELECT secret_ptr FROM oauth_provider WHERE id = 'google'`).get() as {
      secret_ptr: string | null;
    }).secret_ptr,
    null,
  );
  scrubbed.close();

  assert.throws(
    () => restoreCatalogBackup(dataDir, backupPath, false),
    (e: unknown) => e instanceof CatalogBackupError,
  );

  const restored = restoreCatalogBackup(dataDir, backupPath, true);
  assert.equal(restored.restored, true);
  assert.ok(fs.existsSync(path.join(dataDir, "catalogs", catalogId, "catalog.sqlite")));
});

test("diagnostics bundle JSON excludes fake API key strings", () => {
  const payload = buildDiagnosticsBundlePayload({
    profileId: "p1",
    settings: { captionApiKey: FAKE_API_KEY, captionApiKeyPtr: "ptr-abc", theme: "dark" },
    taskErrors: [],
  });
  const json = JSON.stringify(payload);
  assert.equal(json.includes(FAKE_API_KEY), false);
  assert.equal(json.includes("ptr-abc"), false);
  assert.equal((payload.settings as Record<string, unknown>).captionApiKeySet, true);
  assert.equal(scrubProfileSettingsForClient({ captionApiKey: FAKE_API_KEY }).captionApiKey, undefined);
});