import type { CatalogDb } from "./catalog.js";

function hasColumn(db: CatalogDb, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((r) => r.name === column);
}

export function migrateCatalogDb(db: CatalogDb): void {
  if (!hasColumn(db, "file", "camera")) {
    db.exec(`ALTER TABLE file ADD COLUMN camera TEXT`);
  }
  if (!hasColumn(db, "file", "thumb_failed")) {
    db.exec(`ALTER TABLE file ADD COLUMN thumb_failed INTEGER NOT NULL DEFAULT 0`);
  }
  for (const [col, decl] of [
    ["live_primary_id", "TEXT"],
    ["live_companion_id", "TEXT"],
    ["content_identifier", "TEXT"],
    ["video_codec", "TEXT"],
    ["place_country", "TEXT"],
    ["place_city", "TEXT"],
    ["place_name", "TEXT"],
    ["backup_source", "TEXT"],
    ["origin_path", "TEXT"],
    ["backup_domain", "TEXT"],
    ["backup_file_id", "TEXT"],
    ["message_chat_id", "TEXT"],
    ["message_id", "TEXT"],
  ] as const) {
    if (!hasColumn(db, "file", col)) db.exec(`ALTER TABLE file ADD COLUMN ${col} ${decl}`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_file_backup_source ON file(backup_source);
    CREATE INDEX IF NOT EXISTS idx_file_message_chat ON file(message_chat_id);
    CREATE INDEX IF NOT EXISTS idx_file_content_identifier ON file(content_identifier);`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS nsfw_cache (
      file_id TEXT PRIMARY KEY REFERENCES file(id),
      flagged INTEGER NOT NULL DEFAULT 0,
      score REAL,
      method TEXT
    );
    CREATE TABLE IF NOT EXISTS place_cache (
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      country TEXT,
      city TEXT,
      name TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (lat, lon)
    );
    CREATE TABLE IF NOT EXISTS face_detection (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL REFERENCES file(id),
      x REAL NOT NULL,
      y REAL NOT NULL,
      w REAL NOT NULL,
      h REAL NOT NULL,
      embedding BLOB,
      tier TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_face_file ON face_detection(file_id);
  `);
  if (!hasColumn(db, "face_detection", "origin")) {
    db.exec(`ALTER TABLE face_detection ADD COLUMN origin TEXT`);
  }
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
    CREATE TABLE IF NOT EXISTS person (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      thumbnail_face_id TEXT,
      avatar_embedding BLOB,
      avatar_updated_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS face_assignment (
      face_id TEXT PRIMARY KEY,
      person_id TEXT,
      status TEXT NOT NULL DEFAULT 'unassigned',
      score REAL,
      excluded_person_ids TEXT
    );
    CREATE TABLE IF NOT EXISTS stack (
      id TEXT PRIMARY KEY,
      cover_file_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stack_item (
      stack_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (stack_id, file_id)
    );
    CREATE TABLE IF NOT EXISTS character_sheet (
      id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL,
      label TEXT NOT NULL,
      era TEXT,
      active INTEGER NOT NULL DEFAULT 0,
      slots_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS remembered_backup_password (
      location_id TEXT PRIMARY KEY,
      ciphertext TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS unlock_checkpoint (
      location_id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS secure_vault (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      catalog_id TEXT NOT NULL,
      salt BLOB NOT NULL,
      wrapped_dek TEXT NOT NULL,
      kdf_n INTEGER NOT NULL,
      kdf_r INTEGER NOT NULL,
      kdf_p INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_face_assignment_person ON face_assignment(person_id);
    CREATE INDEX IF NOT EXISTS idx_face_assignment_status ON face_assignment(status);
    CREATE TABLE IF NOT EXISTS person_file_tag (
      file_id TEXT NOT NULL,
      person_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (file_id, person_id)
    );
    CREATE INDEX IF NOT EXISTS idx_person_file_tag_person ON person_file_tag(person_id);
  `);
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as {
    name: string;
  }[];
  const tableNames = new Set(tables.map((t) => t.name));
  if (tableNames.has("overlay") && !hasColumn(db, "overlay", "caption_source")) {
    db.exec(`ALTER TABLE overlay ADD COLUMN caption_source TEXT`);
  }
  if (tableNames.has("overlay_tag") && !hasColumn(db, "overlay_tag", "confidence")) {
    db.exec(`ALTER TABLE overlay_tag ADD COLUMN confidence REAL`);
  }
  if (tableNames.has("person") && !hasColumn(db, "person", "avatar_embedding")) {
    db.exec(`ALTER TABLE person ADD COLUMN avatar_embedding BLOB`);
  }
  if (tableNames.has("person") && !hasColumn(db, "person", "avatar_updated_at")) {
    db.exec(`ALTER TABLE person ADD COLUMN avatar_updated_at INTEGER`);
  }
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
