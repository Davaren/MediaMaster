import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { scrubProfileSettingsJson } from "./settingsScrub.js";

export class CatalogBackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogBackupError";
  }
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFileIfExists(src: string, dest: string): boolean {
  if (!fs.existsSync(src)) return false;
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  return true;
}

function scrubDeploymentSqlite(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.exec(`
      DELETE FROM secret_store;
      DELETE FROM session;
      DELETE FROM auth_bridge;
      DELETE FROM oauth_transaction;
      DELETE FROM session_restore;
      DELETE FROM known_password;
    `);
    db.prepare(`UPDATE oauth_provider SET secret_ptr = NULL`).run();
    db.prepare(`UPDATE deployment_setting SET value = '' WHERE key = 'shared_secret_ptr'`).run();

    const settings = db
      .prepare(`SELECT profile_id, json FROM profile_setting`)
      .all() as { profile_id: string; json: string }[];
    const update = db.prepare(`UPDATE profile_setting SET json = ? WHERE profile_id = ?`);
    for (const row of settings) {
      update.run(scrubProfileSettingsJson(row.json), row.profile_id);
    }
  } finally {
    db.close();
  }
}

function copyProfileOverlays(dataDir: string, destOverlays: string): void {
  ensureDir(destOverlays);
  const profilesDir = path.join(dataDir, "profiles");
  if (fs.existsSync(profilesDir)) {
    for (const ent of fs.readdirSync(profilesDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const src = path.join(profilesDir, ent.name, "overlay.sqlite");
      copyFileIfExists(src, path.join(destOverlays, `${ent.name}.sqlite`));
    }
  }
  const legacyOverlays = path.join(dataDir, "overlays");
  if (fs.existsSync(legacyOverlays)) {
    for (const name of fs.readdirSync(legacyOverlays)) {
      if (!name.endsWith(".sqlite")) continue;
      copyFileIfExists(
        path.join(legacyOverlays, name),
        path.join(destOverlays, name.endsWith(".sqlite") ? name : `${name}.sqlite`),
      );
    }
  }
}

function copyCatalogDbs(dataDir: string, destCatalogs: string): void {
  const srcCatalogs = path.join(dataDir, "catalogs");
  if (!fs.existsSync(srcCatalogs)) return;
  ensureDir(destCatalogs);
  for (const ent of fs.readdirSync(srcCatalogs, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const src = path.join(srcCatalogs, ent.name, "catalog.sqlite");
    copyFileIfExists(src, path.join(destCatalogs, ent.name, "catalog.sqlite"));
  }
}

/**
 * Create a directory backup of sqlite databases under dataDir/backups/catalogs-<timestamp>
 * (or outPath when provided). Deployment copy has secrets and sessions scrubbed.
 */
export function exportCatalogBackup(dataDir: string, outPath?: string): string {
  const stamp = Date.now();
  const dest =
    outPath?.trim() ||
    path.join(dataDir, "backups", `catalogs-${stamp}`);
  ensureDir(dest);

  const deploymentSrc = path.join(dataDir, "deployment.sqlite");
  const deploymentDest = path.join(dest, "deployment.sqlite");
  if (fs.existsSync(deploymentSrc)) {
    fs.copyFileSync(deploymentSrc, deploymentDest);
    scrubDeploymentSqlite(deploymentDest);
  }

  copyProfileOverlays(dataDir, path.join(dest, "overlays"));
  copyCatalogDbs(dataDir, path.join(dest, "catalogs"));

  fs.writeFileSync(
    path.join(dest, "manifest.json"),
    JSON.stringify({ kind: "catalog-backup", createdAt: stamp, format: "sqlite-dir-v1" }, null, 2),
    "utf8",
  );

  return dest;
}

function restoreProfileOverlays(dataDir: string, srcOverlays: string): void {
  if (!fs.existsSync(srcOverlays)) return;
  const legacyDir = path.join(dataDir, "overlays");
  for (const name of fs.readdirSync(srcOverlays)) {
    if (!name.endsWith(".sqlite")) continue;
    const src = path.join(srcOverlays, name);
    const profileId = name.replace(/\.sqlite$/i, "");
    const profileDest = path.join(dataDir, "profiles", profileId, "overlay.sqlite");
    copyFileIfExists(src, profileDest);
    ensureDir(legacyDir);
    copyFileIfExists(src, path.join(legacyDir, name));
  }
}

function restoreCatalogDbs(dataDir: string, srcCatalogs: string): void {
  if (!fs.existsSync(srcCatalogs)) return;
  for (const ent of fs.readdirSync(srcCatalogs, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const src = path.join(srcCatalogs, ent.name, "catalog.sqlite");
    const dest = path.join(dataDir, "catalogs", ent.name, "catalog.sqlite");
    copyFileIfExists(src, dest);
  }
}

/**
 * Restore catalog sqlite files from a prior export directory. Media roots on disk are untouched.
 * Requires confirm === true.
 */
export function restoreCatalogBackup(
  dataDir: string,
  archivePath: string,
  confirm: boolean,
): { restored: boolean; path: string } {
  if (confirm !== true) {
    throw new CatalogBackupError("Restore refused: confirm must be true");
  }
  const root = path.resolve(archivePath);
  if (!fs.existsSync(root)) {
    throw new CatalogBackupError(`Backup path not found: ${root}`);
  }
  const deploymentSrc = path.join(root, "deployment.sqlite");
  if (fs.existsSync(deploymentSrc)) {
    const dest = path.join(dataDir, "deployment.sqlite");
    fs.copyFileSync(deploymentSrc, dest);
  }
  restoreProfileOverlays(dataDir, path.join(root, "overlays"));
  restoreCatalogDbs(dataDir, path.join(root, "catalogs"));
  return { restored: true, path: root };
}