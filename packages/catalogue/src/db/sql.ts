export const CATALOG_SCHEMA = `
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS file (
  id TEXT PRIMARY KEY,
  relative_path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  extension TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  birth_time INTEGER,
  width INTEGER,
  height INTEGER,
  duration REAL,
  capture_time INTEGER,
  capture_source TEXT,
  file_gps_lat REAL,
  file_gps_lon REAL,
  gps_cleared_in_file INTEGER NOT NULL DEFAULT 0,
  camera TEXT,
  is_raw INTEGER NOT NULL DEFAULT 0,
  missing INTEGER NOT NULL DEFAULT 0,
  has_thumb INTEGER NOT NULL DEFAULT 0,
  thumb_failed INTEGER NOT NULL DEFAULT 0,
  enriched INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS file_hash (
  file_id TEXT PRIMARY KEY REFERENCES file(id),
  sha256 TEXT,
  phash TEXT,
  size INTEGER,
  mtime INTEGER
);
CREATE TABLE IF NOT EXISTS nsfw_cache (
  file_id TEXT PRIMARY KEY REFERENCES file(id),
  flagged INTEGER NOT NULL DEFAULT 0,
  score REAL,
  method TEXT
);
CREATE TABLE IF NOT EXISTS change_log (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id TEXT,
  hint TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_event (
  id TEXT PRIMARY KEY,
  time INTEGER NOT NULL,
  profile_id TEXT NOT NULL,
  action TEXT NOT NULL,
  file_id TEXT,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_file_kind ON file(kind);
CREATE INDEX IF NOT EXISTS idx_file_mtime ON file(mtime);
`;

export const OVERLAY_SCHEMA = `
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS overlay (
  file_id TEXT PRIMARY KEY,
  caption TEXT,
  notes TEXT,
  rating INTEGER,
  date_override INTEGER,
  gps_lat REAL,
  gps_lon REAL,
  gps_cleared INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  caption_source TEXT
);
CREATE TABLE IF NOT EXISTS overlay_tag (
  file_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  kind TEXT NOT NULL,
  confidence REAL,
  PRIMARY KEY (file_id, tag, kind)
);
CREATE TABLE IF NOT EXISTS nsfw_dismissal (
  file_id TEXT PRIMARY KEY
);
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
CREATE TABLE IF NOT EXISTS edit_project (
  file_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  document_json TEXT NOT NULL,
  has_edits INTEGER NOT NULL DEFAULT 0,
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
`;

export const REGISTRY_SCHEMA = `
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS catalog_registry (
  id TEXT PRIMARY KEY,
  normalized_path TEXT NOT NULL UNIQUE,
  root_path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mount_refcount (
  catalog_id TEXT PRIMARY KEY,
  mount_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS scan_state (
  catalog_id TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  task_id TEXT
);
`;
