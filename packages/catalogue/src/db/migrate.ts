import type { CatalogDb } from "./catalog.js";

function hasColumn(db: CatalogDb, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((r) => r.name === column);
}

export function migrateCatalogDb(db: CatalogDb): void {
  if (!hasColumn(db, "file", "camera")) {
    db.exec(`ALTER TABLE file ADD COLUMN camera TEXT`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS nsfw_cache (
      file_id TEXT PRIMARY KEY REFERENCES file(id),
      flagged INTEGER NOT NULL DEFAULT 0,
      score REAL,
      method TEXT
    );
  `);
}

export function migrateOverlayDb(db: CatalogDb): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS album (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      cover_file_id TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS album_item (
      album_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      catalog_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (album_id, file_id)
    );
    CREATE TABLE IF NOT EXISTS collection (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collection_album (
      collection_id TEXT NOT NULL,
      album_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (collection_id, album_id)
    );
    CREATE TABLE IF NOT EXISTS smart_album (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      filter_json TEXT NOT NULL,
      cover_file_id TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS recently_deleted (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL,
      catalog_id TEXT NOT NULL,
      original_relative_path TEXT NOT NULL,
      name TEXT NOT NULL,
      trashed_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      holding_path TEXT,
      profile_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS nsfw_dismissal (
      file_id TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS edit_project (
      file_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 1,
      document_json TEXT NOT NULL,
      has_edits INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
  `);
}

export function migrateCatalogExtras(db: CatalogDb): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_event (
      id TEXT PRIMARY KEY,
      time INTEGER NOT NULL,
      profile_id TEXT NOT NULL,
      action TEXT NOT NULL,
      file_id TEXT,
      detail_json TEXT
    );
  `);
}
