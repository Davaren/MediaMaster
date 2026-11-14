export const DEPLOYMENT_SCHEMA = `
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS oauth_provider (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  client_id TEXT,
  secret_ptr TEXT,
  redirect_uri TEXT,
  azure_tenant TEXT,
  allowed_audience TEXT
);
CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS linked_identity (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account(id),
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT,
  display_name TEXT,
  UNIQUE(provider, subject)
);
CREATE TABLE IF NOT EXISTS allow_entry (
  id TEXT PRIMARY KEY,
  value TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  active_profile_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  absolute_expiry INTEGER,
  client_kind TEXT NOT NULL DEFAULT 'browser'
);
CREATE TABLE IF NOT EXISTS oauth_transaction (
  state TEXT PRIMARY KEY,
  verifier TEXT NOT NULL,
  provider TEXT NOT NULL,
  expiry INTEGER NOT NULL,
  client_kind TEXT NOT NULL DEFAULT 'browser',
  return_origin TEXT
);
CREATE TABLE IF NOT EXISTS auth_bridge (
  ticket TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  expiry INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS deployment_setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS profile (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor',
  restriction TEXT NOT NULL DEFAULT 'block_nsfw',
  restriction_lock INTEGER NOT NULL DEFAULT 0,
  avatar TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS profile_mount (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profile(id),
  catalog_id TEXT NOT NULL,
  label TEXT NOT NULL,
  label_customized INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  parent_mount_id TEXT,
  root_path TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'folder',
  offline INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS profile_setting (
  profile_id TEXT PRIMARY KEY REFERENCES profile(id),
  json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS secret_store (
  id TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS known_password (
  id TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS session_restore (
  profile_id TEXT PRIMARY KEY,
  browse_target TEXT,
  filter_json TEXT,
  view_mode TEXT
);
`;
