PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  -- Embarquement (lot UX2) : 1 = déjà embarqué, 0 = doit voir l'onboarding.
  -- DEFAULT 1 : les comptes créés avant cette colonne sont déjà embarqués ;
  -- l'inscription insère explicitement 0 pour les nouveaux comptes.
  onboarded INTEGER NOT NULL DEFAULT 1,
  -- Symbole d'avatar choisi pendant l'onboarding (initiales + symbole, pas
  -- d'upload photo) ; '' = pas encore choisi.
  avatar_symbol TEXT NOT NULL DEFAULT '',
  email_verified INTEGER NOT NULL DEFAULT 0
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
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  UNIQUE(room_id, user_id)
);
CREATE INDEX IF NOT EXISTS room_members_user_idx ON room_members(user_id);

-- Typed JSON payloads preserve the existing AppDeploy record shapes during the
-- Cloudflare migration. Dedicated relational tables can replace these safely later.
CREATE TABLE IF NOT EXISTS app_records (
  id TEXT NOT NULL,
  table_name TEXT NOT NULL,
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
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS realtime_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS realtime_events_room_idx ON realtime_events(room_id, id);

-- Jetons d'e-mail à usage unique (vérification d'adresse et réinitialisation
-- de mot de passe). Seul le hachage SHA-256 du jeton est stocké ; le jeton en
-- clair ne figure que dans l'e-mail envoyé. La base live, créée avant cette
-- table, est migrée par ensureEmailTokensMigration() (cloudflare/lib/db.ts).
CREATE TABLE IF NOT EXISTS email_tokens (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS email_tokens_email_idx ON email_tokens(email, purpose);
CREATE INDEX IF NOT EXISTS email_tokens_expiry_idx ON email_tokens(expires_at);

-- Questions personnalisées du paquet « Notre groupe » (lot G) : modèles écrits
-- par les membres du salon. Le texte est un modèle : les emplacements {prénom}
-- sont remplis à l'exécution côté client avec les pseudos des membres du salon
-- (voir archive/appdeploy/src/custom-questions.ts) — aucun prénom en dur.
-- La base live, créée avant cette table, est migrée par
-- ensureCustomQuestionsMigration() (cloudflare/lib/db.ts).
CREATE TABLE IF NOT EXISTS room_custom_questions (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS room_custom_questions_room_idx ON room_custom_questions(room_id, created_at);

-- Dernière visite d'un membre dans un salon (lot UX1, badge « quoi de neuf »).
-- Une seule ligne par (salon, membre), mise à jour à chaque visite du carnet
-- (POST /api/rooms/:id/visit). La base live, créée avant cette table, est
-- migrée par ensureRoomVisitsMigration() (cloudflare/lib/db.ts).
CREATE TABLE IF NOT EXISTS room_visits (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_visit_at INTEGER NOT NULL,
  PRIMARY KEY(room_id, user_id)
);
CREATE INDEX IF NOT EXISTS room_visits_user_idx ON room_visits(user_id, last_visit_at);
