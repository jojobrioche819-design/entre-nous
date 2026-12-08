import type { Env } from "../types.ts";
import { body, clientIp, json } from "../http.ts";
import { checkRateLimit, currentUser, ensureEmailTokensMigration, ensureOnboardingColumns } from "../db.ts";
import { bytesToHex, constantTimeEqual, digest, passwordHash } from "../crypto.ts";
import { sendMail } from "../mail.ts";

// Authentification : inscription, connexion, session courante, déconnexion, suppression de compte.
// Vérification d'e-mail et mot de passe oublié : les jetons sont à usage unique,
// hachés en base (SHA-256), et ne bloquent jamais l'usage du compte : la
// vérification est une étape en plus, pas un verrou. Quand Resend refuse
// l'envoi (compte gratuit sans domaine vérifié : seuls les e-mails vers
// l'adresse du compte sont livrés), la route renvoie une erreur explicite
// email_not_deliverable au lieu de prétendre que l'e-mail est parti.
// Renvoie null quand la route ne relève pas de ce domaine.

const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

const EMAIL_NOT_DELIVERABLE_MESSAGE =
  "L'envoi d'e-mail n'est pas encore configuré pour cette adresse : un domaine vérifié est nécessaire pour envoyer des e-mails.";

type EmailTokenPurpose = "verify" | "reset";

async function createEmailToken(env: Env, email: string, purpose: EmailTokenPurpose): Promise<string> {
  const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)).buffer);
  const ttl = purpose === "verify" ? VERIFY_TOKEN_TTL_MS : RESET_TOKEN_TTL_MS;
  await env.DB.prepare(
    "INSERT INTO email_tokens (id, email, purpose, token_hash, expires_at, used, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), email, purpose, await digest(token), Date.now() + ttl, 0, Date.now())
    .run();
  return token;
}

async function consumeEmailToken(env: Env, token: string, purpose: EmailTokenPurpose): Promise<string | null> {
  const tokenHash = await digest(token);
  const row = await env.DB.prepare(
    "SELECT email, expires_at, used FROM email_tokens WHERE token_hash = ? AND purpose = ?",
  )
    .bind(tokenHash, purpose)
    .first<{ email: string; expires_at: number; used: number }>();
  if (!row || row.used || row.expires_at <= Date.now()) return null;
  await env.DB.prepare("UPDATE email_tokens SET used = ? WHERE token_hash = ? AND purpose = ?")
    .bind(1, tokenHash, purpose)
    .run();
  return row.email;
}

export async function handleAuth(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  if (path === "/api/auth/register" && method === "POST") {
    const input = await body(request);
    if (!await checkRateLimit(env, "register:" + clientIp(request), 10)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessayez dans 15 minutes." }, 429);
    const email = String(input.email || "").trim().toLowerCase();
    const name = String(input.name || "").trim().slice(0, 24);
    const password = String(input.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name || password.length < 10) {
      return json({ error: "email_name_or_password_invalid", message: "Nom, adresse e-mail valide et mot de passe de 10 caractères minimum requis." }, 400);
    }
    const id = crypto.randomUUID();
    const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    const hash = await passwordHash(password, salt);
    await ensureOnboardingColumns(env);
    try {
      // onboarded = 0 explicite : un nouveau compte doit voir l'onboarding
      // (le DEFAULT 1 de la colonne ne vaut que pour les comptes existants).
      await env.DB.prepare("INSERT INTO users (id, email, display_name, password_salt, password_hash, created_at, onboarded) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, email, name, salt, hash, Date.now(), 0).run();
    } catch {
      return json({ error: "email_already_registered" }, 409);
    }
    const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)).buffer);
    await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(await digest(token), id, Date.now() + 1000 * 60 * 60 * 24 * 30, Date.now()).run();
    return json({ user: { userId: id, name, email }, token }, 201);
  }
  if (path === "/api/auth/login" && method === "POST") {
    const input = await body(request);
    const email = String(input.email || "").trim().toLowerCase();
    const password = String(input.password || "");
    if (!await checkRateLimit(env, "login:" + clientIp(request), 10)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessayez dans 15 minutes." }, 429);
    const user = await env.DB.prepare("SELECT id, email, display_name, password_salt, password_hash FROM users WHERE email = ?").bind(email).first<{ id: string; email: string; display_name: string; password_salt: string; password_hash: string }>();
    const hash = await passwordHash(password, user ? user.password_salt : "00000000000000000000000000000000");
    if (!user || !constantTimeEqual(hash, user.password_hash)) {
      return json({ error: "invalid_credentials", message: "Adresse e-mail ou mot de passe incorrect." }, 401);
    }
    const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)).buffer);
    await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(await digest(token), user.id, Date.now() + 1000 * 60 * 60 * 24 * 30, Date.now()).run();
    return json({ user: { userId: user.id, name: user.display_name, email: user.email }, token });
  }
  if (path === "/api/auth/request-verification" && method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    await ensureEmailTokensMigration(env);
    if (!await checkRateLimit(env, "request-verification:" + user.id, 5)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessayez dans 15 minutes." }, 429);
    const row = await env.DB.prepare("SELECT email, email_verified FROM users WHERE id = ?").bind(user.id).first<{ email: string; email_verified: number }>();
    if (!row) return json({ error: "authentication_required" }, 401);
    if (row.email_verified) return json({ ok: true, already_verified: true });
    const token = await createEmailToken(env, row.email, "verify");
    const link = new URL(request.url).origin + "/?verify=" + token;
    const sent = await sendMail(env, {
      to: row.email,
      subject: "Vérifiez votre adresse e-mail — Entre nous",
      html: `<p>Bonjour,</p><p>Confirmez votre adresse e-mail en cliquant sur ce lien (valable 24 h) :</p><p><a href="${link}">${link}</a></p><p>Si vous n'avez pas créé de compte, ignorez cet e-mail.</p>`,
    });
    if (!sent.ok) return json({ error: "email_not_deliverable", message: EMAIL_NOT_DELIVERABLE_MESSAGE, detail: sent.error }, 502);
    return json({ ok: true });
  }
  if (path === "/api/auth/verify" && method === "GET") {
    await ensureEmailTokensMigration(env);
    if (!await checkRateLimit(env, "verify:" + clientIp(request), 10)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessayez dans 15 minutes." }, 429);
    const token = new URL(request.url).searchParams.get("token") || "";
    if (!token) return json({ error: "invalid_or_expired_token", message: "Ce lien de vérification est invalide ou expiré." }, 400);
    const email = await consumeEmailToken(env, token, "verify");
    if (!email) return json({ error: "invalid_or_expired_token", message: "Ce lien de vérification est invalide ou expiré." }, 400);
    await env.DB.prepare("UPDATE users SET email_verified = ? WHERE email = ?").bind(1, email).run();
    return json({ ok: true, email });
  }
  if (path === "/api/auth/forgot-password" && method === "POST") {
    const input = await body(request);
    const email = String(input.email || "").trim().toLowerCase();
    await ensureEmailTokensMigration(env);
    if (!await checkRateLimit(env, "forgot-password:" + clientIp(request), 5)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessayez dans 15 minutes." }, 429);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: true });
    const user = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>();
    if (!user) return json({ ok: true });
    const token = await createEmailToken(env, email, "reset");
    const link = new URL(request.url).origin + "/?reset=" + token;
    const sent = await sendMail(env, {
      to: email,
      subject: "Réinitialisez votre mot de passe — Entre nous",
      html: `<p>Bonjour,</p><p>Réinitialisez votre mot de passe en cliquant sur ce lien (valable 1 h) :</p><p><a href="${link}">${link}</a></p><p>Si vous n'avez pas demandé cette réinitialisation, ignorez cet e-mail.</p>`,
    });
    if (!sent.ok) return json({ error: "email_not_deliverable", message: EMAIL_NOT_DELIVERABLE_MESSAGE, detail: sent.error }, 502);
    return json({ ok: true });
  }
  if (path === "/api/auth/reset-password" && method === "POST") {
    const input = await body(request);
    const token = String(input.token || "");
    const newPassword = String(input.newPassword || "");
    await ensureEmailTokensMigration(env);
    if (!await checkRateLimit(env, "reset-password:" + clientIp(request), 10)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessayez dans 15 minutes." }, 429);
    if (!token || newPassword.length < 10) return json({ error: "invalid_password_or_token", message: "Lien invalide ou mot de passe trop court (10 caractères minimum)." }, 400);
    const email = await consumeEmailToken(env, token, "reset");
    if (!email) return json({ error: "invalid_or_expired_token", message: "Ce lien de réinitialisation est invalide ou expiré." }, 400);
    const user = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>();
    if (!user) return json({ error: "invalid_or_expired_token", message: "Ce lien de réinitialisation est invalide ou expiré." }, 400);
    const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    const hash = await passwordHash(newPassword, salt);
    await env.DB.prepare("UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?").bind(salt, hash, user.id).run();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
    return json({ ok: true });
  }
  if (path === "/api/auth/me" && method === "GET") {
    const user = await currentUser(request, env);
    return user ? json({ user }) : json({ error: "authentication_required" }, 401);
  }
  if (path === "/api/auth/account" && method === "DELETE") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const memberships = ((await env.DB.prepare("SELECT r.id AS id, r.owner_id AS ownerId FROM room_members rm JOIN rooms r ON r.id = rm.room_id WHERE rm.user_id = ?").bind(user.id).all<{ id: string; ownerId: string }>()).results ?? []);
    for (const membership of memberships) {
      await env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").bind(membership.id, user.id).run();
      const remaining = await env.DB.prepare("SELECT user_id AS userId FROM room_members WHERE room_id = ? ORDER BY joined_at ASC LIMIT 1").bind(membership.id).first<{ userId: string }>();
      if (!remaining) {
        await env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(membership.id).run();
        await env.DB.prepare("DELETE FROM app_records WHERE room_id = ?").bind(membership.id).run();
        await env.DB.prepare("DELETE FROM invites WHERE room_id = ?").bind(membership.id).run();
      } else if (membership.ownerId === user.id) {
        await env.DB.prepare("UPDATE rooms SET owner_id = ? WHERE id = ?").bind(remaining.userId, membership.id).run();
      }
    }
    await env.DB.prepare("DELETE FROM app_records WHERE owner_id = ?").bind(user.id).run();
    await env.DB.prepare("DELETE FROM app_records WHERE json_extract(payload, '$.voterId') = ? OR json_extract(payload, '$.guesserId') = ? OR json_extract(payload, '$.targetId') = ? OR json_extract(payload, '$.toUserId') = ?").bind(user.id, user.id, user.id, user.id).run();
    await env.DB.prepare("DELETE FROM invites WHERE created_by = ?").bind(user.id).run();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
    return json({ ok: true });
  }
  if (path === "/api/auth/logout" && method === "POST") {
    const token = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await digest(token)).run();
    return json({ ok: true });
  }
  return null;
}
