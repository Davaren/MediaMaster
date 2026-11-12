import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { newId } from "@mediamaster/shared";
import { DEPLOYMENT_SCHEMA } from "./schema.js";

export type DeploymentDb = Database.Database;

const DEFAULT_SETTINGS: Record<string, string> = {
  auth_required: "false",
  bind_address: "127.0.0.1",
  idle_timeout_ms: String(7 * 24 * 60 * 60 * 1000),
  absolute_timeout_ms: String(30 * 24 * 60 * 60 * 1000),
  anonymous_local_only: "true",
  public_port: "8787",
  shared_secret_ptr: "",
  automation_profile_id: "",
};

export function openDeploymentDb(dataDir: string): DeploymentDb {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, "deployment.sqlite"));
  db.exec(DEPLOYMENT_SCHEMA);
  seedDefaults(db);
  return db;
}

function seedDefaults(db: DeploymentDb): void {
  const upsert = db.prepare(
    `INSERT INTO deployment_setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING`,
  );
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) upsert.run(k, v);

  for (const id of ["google", "facebook", "azure"] as const) {
    db.prepare(
      `INSERT INTO oauth_provider(id, enabled) VALUES (?, 0) ON CONFLICT(id) DO NOTHING`,
    ).run(id);
  }

  const local = db.prepare(`SELECT id FROM profile WHERE account_id IS NULL LIMIT 1`).get() as
    | { id: string }
    | undefined;
  if (!local) {
    const id = newId();
    db.prepare(
      `INSERT INTO profile(id, account_id, name, role, restriction, restriction_lock, created_at)
       VALUES (?, NULL, ?, 'editor', 'block_nsfw', 0, ?)`,
    ).run(id, "Local profile", Date.now());
    db.prepare(`INSERT INTO profile_setting(profile_id, json) VALUES (?, ?)`).run(
      id,
      JSON.stringify(defaultProfileSettings()),
    );
  }
}

export function defaultProfileSettings() {
  return {
    theme: "system",
    hideLiveCompanions: false,
    scanOnLoad: false,
    preserveAppleOriginals: true,
    embedOnSave: false,
    writeGps: false,
    watchEnabled: true,
    ignorePatterns: ["Thumbs.db", "@eaDir", ".DS_Store", "desktop.ini", ".thumbnails"],
    recentlyDeletedRetentionDays: 30,
    uploadDuplicatePolicy: "skip",
    viewMode: "grid",
  };
}

export function getSetting(db: DeploymentDb, key: string): string {
  const row = db.prepare(`SELECT value FROM deployment_setting WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? "";
}

export function setSetting(db: DeploymentDb, key: string, value: string): void {
  db.prepare(
    `INSERT INTO deployment_setting(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

export function getLocalDefaultProfileId(db: DeploymentDb): string {
  const row = db.prepare(`SELECT id FROM profile WHERE account_id IS NULL LIMIT 1`).get() as {
    id: string;
  };
  return row.id;
}
