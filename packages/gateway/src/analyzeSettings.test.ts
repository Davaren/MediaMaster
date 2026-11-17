import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ANALYZE_SETTINGS_KEY,
  ensureAnalyzeSettingsMigrated,
  loadAnalyzeSettings,
  patchAnalyzeSettings,
  stripAnalyzeSettings,
} from "./analyzeSettings.js";
import { getSetting, openDeploymentDb } from "./db/deployment.js";

test("ensureAnalyzeSettingsMigrated promotes richest profile caption config", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-analyze-settings-"));
  const db = openDeploymentDb(dir);
  const profiles = db.prepare(`SELECT id FROM profile`).all() as { id: string }[];
  const localId = profiles[0]!.id;
  const otherId = "11111111-1111-1111-1111-111111111111";
  db.prepare(
    `INSERT INTO profile(id, account_id, name, role, restriction, restriction_lock, created_at)
     VALUES (?, NULL, 'Other', 'editor', 'block_nsfw', 0, ?)`,
  ).run(otherId, Date.now());
  db.prepare(
    `INSERT INTO profile_setting(profile_id, json) VALUES (?, ?)
     ON CONFLICT(profile_id) DO UPDATE SET json = excluded.json`,
  ).run(
    localId,
    JSON.stringify({ theme: "dark", captionEndpoint: "", faceTier: "essential" }),
  );
  db.prepare(`INSERT INTO profile_setting(profile_id, json) VALUES (?, ?)`).run(
    otherId,
    JSON.stringify({
      theme: "light",
      captionProvider: "remote",
      captionEndpoint: "http://127.0.0.1:11434/v1",
      captionVisionModel: "qwen3-vl:8b",
      faceTier: "enhanced",
      nsfwEnabled: true,
    }),
  );

  // Force re-migrate: clear any empty seed from openDeploymentDb path if present.
  db.prepare(`DELETE FROM deployment_setting WHERE key = ?`).run(ANALYZE_SETTINGS_KEY);
  ensureAnalyzeSettingsMigrated(db);

  const global = loadAnalyzeSettings(db);
  assert.equal(global.captionEndpoint, "http://127.0.0.1:11434/v1");
  assert.equal(global.captionProvider, "ollama");
  assert.equal(global.faceTier, "enhanced");
  assert.ok(getSetting(db, ANALYZE_SETTINGS_KEY).includes("11434"));

  const localRow = db
    .prepare(`SELECT json FROM profile_setting WHERE profile_id = ?`)
    .get(localId) as { json: string };
  const otherRow = db
    .prepare(`SELECT json FROM profile_setting WHERE profile_id = ?`)
    .get(otherId) as { json: string };
  assert.equal(JSON.parse(localRow.json).captionEndpoint, undefined);
  assert.equal(JSON.parse(otherRow.json).faceTier, undefined);
  assert.equal(JSON.parse(localRow.json).theme, "dark");
  assert.equal(JSON.parse(otherRow.json).theme, "light");

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("patchAnalyzeSettings updates global store only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-analyze-patch-"));
  const db = openDeploymentDb(dir);
  db.prepare(`DELETE FROM deployment_setting WHERE key = ?`).run(ANALYZE_SETTINGS_KEY);
  ensureAnalyzeSettingsMigrated(db);
  patchAnalyzeSettings(db, {
    captionProvider: "ollama",
    captionEndpoint: "http://127.0.0.1:11434/v1",
    nsfwThreshold: 0.9,
  });
  const loaded = loadAnalyzeSettings(db);
  assert.equal(loaded.nsfwThreshold, 0.9);
  assert.equal(loaded.captionProvider, "ollama");
  assert.deepEqual(stripAnalyzeSettings({ theme: "system", faceTier: "enhanced" }), {
    theme: "system",
  });
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
