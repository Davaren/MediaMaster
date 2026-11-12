import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { migrateCatalogDb, migrateCatalogExtras, migrateOverlayDb } from "./migrate.js";
import { CATALOG_SCHEMA, OVERLAY_SCHEMA } from "./sql.js";

export type CatalogDb = Database.Database;

export function openCatalogDb(dataDir: string, catalogId: string): CatalogDb {
  const dir = path.join(dataDir, "catalogs", catalogId);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, "caches", catalogId), { recursive: true });
  const db = new Database(path.join(dir, "catalog.sqlite"));
  db.exec(CATALOG_SCHEMA);
  migrateCatalogDb(db);
  migrateCatalogExtras(db);
  return db;
}

export function openOverlayDb(dataDir: string, profileId: string): CatalogDb {
  const dir = path.join(dataDir, "profiles", profileId);
  fs.mkdirSync(dir, { recursive: true });
  const db = new Database(path.join(dir, "overlay.sqlite"));
  db.exec(OVERLAY_SCHEMA);
  migrateOverlayDb(db);
  return db;
}

export function cacheDir(dataDir: string, catalogId: string): string {
  const dir = path.join(dataDir, "caches", catalogId, "thumbs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function holdingDir(dataDir: string): string {
  const dir = path.join(dataDir, "holding");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
