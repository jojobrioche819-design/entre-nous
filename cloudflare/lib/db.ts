import type { CurrentUser, Env } from "./types.ts";
import { digest } from "./crypto.ts";

// Fenêtre de limitation de débit : 15 minutes.
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

// Limite le nombre d'appels par clé et par fenêtre ; renvoie false quand la limite est dépassée.
export async function checkRateLimit(env: Env, key: string, max: number): Promise<boolean> {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS rate_limits (key TEXT, window_start INTEGER, count INTEGER, PRIMARY KEY(key, window_start))").run();
  const windowStart = Math.floor(Date.now() / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS;
  const existing = await env.DB.prepare("SELECT count FROM rate_limits WHERE key = ? AND window_start = ?").bind(key, windowStart).first<{ count: number }>();
  const count = (existing?.count ?? 0) + 1;
  await env.DB.prepare("INSERT INTO rate_limits (key, window_start, count) VALUES (?,?,?) ON CONFLICT(key, window_start) DO UPDATE SET count = excluded.count").bind(key, windowStart, count).run();
  return count <= max;
}

// Utilisateur courant, à partir du jeton Bearer ; null sans jeton ou avec un jeton expiré.
export async function currentUser(request: Request, env: Env): Promise<CurrentUser | null> {
  const authorization = request.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) return null;
  const tokenHash = await digest(token);
  const row = await env.DB.prepare("SELECT users.id, users.email, users.display_name AS name FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ?").bind(tokenHash, Date.now()).first<{ id: string; email: string; name: string }>();
  return row || null;
}

// Ligne brute d'un enregistrement de la table app_records.
export type StoredRecord = {
  id: string;
  roomId: string;
  payload: string;
  createdAt: number | null;
};

// Vrai si l'utilisateur est membre du salon.
export async function isRoomMember(env: Env, roomId: string, userId: string): Promise<boolean> {
  return !!await env.DB.prepare("SELECT 1 AS ok FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, userId).first();
}

// Lit un enregistrement de la table app_records par sa table et son identifiant.
export async function getRecord<T>(env: Env, table: string, id: string): Promise<T | null> {
  const row = await env.DB.prepare("SELECT payload FROM app_records WHERE table_name = ? AND id = ?").bind(table, id).first<{ payload: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.payload) as T;
  } catch {
    return null;
  }
}

// Liste les enregistrements d'une table pour un salon, par ordre de création.
export async function listRecords<T>(env: Env, table: string, roomId: string): Promise<T[]> {
  const rows = await env.DB.prepare("SELECT payload FROM app_records WHERE table_name = ? AND room_id = ? ORDER BY created_at").bind(table, roomId).all<{ payload: string }>();
  return (rows.results || []).map((row) => {
    try {
      return JSON.parse(row.payload) as T;
    } catch {
      return null;
    }
  }).filter((v: T | null): v is T => !!v);
}

// Insère ou met à jour un enregistrement de la table app_records.
export async function saveRecord(env: Env, table: string, record: any) {
  await env.DB.prepare("INSERT INTO app_records (table_name,id,room_id,owner_id,created_at,payload) VALUES (?,?,?,?,?,?) ON CONFLICT(table_name,id) DO UPDATE SET room_id=excluded.room_id, owner_id=excluded.owner_id, created_at=excluded.created_at, payload=excluded.payload").bind(table, record.id, record.roomId || null, record.userId || record.fromUserId || record.authorId || null, record.createdAt || record.assignedAt || Date.now(), JSON.stringify(record)).run();
}

// Supprime un enregistrement de la table app_records.
export async function removeRecord(env: Env, table: string, id: string) {
  await env.DB.prepare("DELETE FROM app_records WHERE table_name = ? AND id = ?").bind(table, id).run();
}

// Auto-migration du profil : la table users du D1 live a été créée avant l'ajout des colonnes bio et color (lot 8) ; CREATE TABLE IF NOT EXISTS ne les ajoute jamais. Chaque ALTER est isolé : l'erreur « colonne déjà existante » est ignorée.
export async function ensureProfileColumns(env: Env): Promise<void> {
  for (const sql of [
    "ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN color TEXT NOT NULL DEFAULT ''",
  ]) {
    try {
      await env.DB.prepare(sql).run();
    } catch {
      // Colonne déjà présente : rien à faire.
    }
  }
}

// Migration défensive des visites de salon (lot UX1, badge « quoi de neuf ») :
// la base D1 live a été créée avant cette table ; CREATE TABLE IF NOT EXISTS
// ne la crée jamais sur une base existante sans cet appel. Appelée depuis les
// routes de lecture et de visite des salons.
export async function ensureRoomVisitsMigration(env: Env): Promise<void> {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS room_visits (
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      last_visit_at INTEGER NOT NULL,
      PRIMARY KEY(room_id, user_id)
    )`,
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS room_visits_user_idx ON room_visits(user_id, last_visit_at)",
  ).run();
}

// Auto-migration de l'embarquement (lot UX2) : la table users du D1 live a
// été créée avant les colonnes onboarded et avatar_symbol ; CREATE TABLE IF
// NOT EXISTS ne les ajoute jamais. Chaque ALTER est isolé : l'erreur
// « colonne déjà existante » est ignorée. Le DEFAULT 1 de onboarded fait
// le basculement des comptes existants : en vraie D1, ALTER TABLE ...
// ADD COLUMN ... DEFAULT 1 remplit les lignes existantes à 1 — les comptes
// créés avant la fonctionnalité ne verront donc jamais l'onboarding.
// Les nouveaux comptes insèrent explicitement onboarded = 0 (auth.ts).
export async function ensureOnboardingColumns(env: Env): Promise<void> {
  for (const sql of [
    "ALTER TABLE users ADD COLUMN onboarded INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE users ADD COLUMN avatar_symbol TEXT NOT NULL DEFAULT ''",
  ]) {
    try {
      await env.DB.prepare(sql).run();
    } catch {
      // Colonne déjà présente : rien à faire.
    }
  }
}

// Migration défensive de la présence (lot UX4) : la base D1 live a été créée
// avant la colonne last_seen_at de room_members ; CREATE TABLE IF NOT EXISTS
// ne l'ajoute jamais. L'erreur « colonne déjà existante » est ignorée.
export async function ensurePresenceColumn(env: Env): Promise<void> {
  try {
    await env.DB.prepare("ALTER TABLE room_members ADD COLUMN last_seen_at INTEGER").run();
  } catch {
    // Colonne déjà présente : rien à faire.
  }
}

// Migration défensive du paquet « Notre groupe » (lot G) : la base D1 live a été
// créée avant cette table ; CREATE TABLE IF NOT EXISTS ne la crée jamais sur une
// base existante sans cet appel. Appelée depuis les routes custom-questions.
export async function ensureCustomQuestionsMigration(env: Env): Promise<void> {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS room_custom_questions (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS room_custom_questions_room_idx ON room_custom_questions(room_id, created_at)",
  ).run();
}

// Migration défensive des jetons d'e-mail (vérification d'adresse et
// réinitialisation de mot de passe) : CREATE TABLE IF NOT EXISTS ne migre
// pas une base D1 live créée avant la table, et la colonne email_verified
// n'existe pas sur les comptes créés avant elle. Appelée depuis les routes
// d'authentification et de profil concernées.
export async function ensureEmailTokensMigration(env: Env): Promise<void> {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS email_tokens (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      purpose TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`,
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS email_tokens_email_idx ON email_tokens(email, purpose)",
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS email_tokens_expiry_idx ON email_tokens(expires_at)",
  ).run();
  const columns = await env.DB.prepare("PRAGMA table_info(users)").all<{ name: string }>();
  const hasEmailVerified = (columns.results ?? []).some((column) => column.name === "email_verified");
  if (!hasEmailVerified) {
    await env.DB.prepare(
      "ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0",
    ).run();
  }
}
