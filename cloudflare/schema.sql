PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS room_members (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  UNIQUE(room_id, user_id)
);
CREATE INDEX IF NOT EXISTS room_members_user_idx ON room_members(user_id);
CREATE INDEX IF NOT EXISTS room_members_room_idx ON room_members(room_id);

-- Typed JSON payloads preserve the existing AppDeploy record shapes during the
-- incremental API port. Dedicated relational tables can replace these safely later.
CREATE TABLE IF NOT EXISTS app_records (
  table_name TEXT NOT NULL,
  id TEXT NOT NULL,
  room_id TEXT,
  owner_id TEXT,
  created_at INTEGER,
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  PRIMARY KEY(table_name, id)
);
CREATE INDEX IF NOT EXISTS app_records_room_idx ON app_records(table_name, room_id, created_at);
CREATE INDEX IF NOT EXISTS app_records_owner_idx ON app_records(table_name, owner_id);

CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS realtime_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS realtime_events_room_idx ON realtime_events(room_id, id);
