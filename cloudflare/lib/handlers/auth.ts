import type { Env } from "../../types.ts";
import { body, clientIp, json } from "../../http.ts";
import { checkRateLimit, currentUser } from "../../db.ts";
import { bytesToHex, constantTimeEqual, digest, passwordHash } from "../../crypto.ts";

// Authentification : inscription, connexion, session courante, déconnexion, suppression de compte.
// Renvoie null quand la route ne relève pas de ce domaine.
export async function handleAuth(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  if (path === "/api/auth/register" && method === "POST") {
    const input = await body(request);
    if (!await checkRateLimit(env, "register:" + clientIp(request), 10)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessayez dans 15 minutes." }, 429);
    const email = String(input.email || "").trim().toLowerCase();
    const name = String(input.name || "").trim().slice(0, 24);
    const password = String(input.password || "");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name || password.length < 10) {
      return json({ error: "email_name_or_password_invalid", message: "Nom, adresse e-mail valide et mot de passe de 10 caractères minimum requis." }, 400);
    }
    const id = crypto.randomUUID();
    const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    const hash = await passwordHash(password, salt);
    try {
      await env.DB.prepare("INSERT INTO users (id,email,display_name,password_salt,password_hash,created_at) VALUES (?,?,?,?,?,?)").bind(id, email, name, salt, hash, Date.now()).run();
    } catch {
      return json({ error: "email_already_registered" }, 409);
    }
    const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)).buffer);
    await env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)").bind(await digest(token), id, Date.now() + 1000 * 60 * 60 * 24 * 30, Date.now()).run();
    return json({ user: { userId: id, name, email }, token }, 201);
  }
  if (path === "/api/auth/login" && method === "POST") {
    const input = await body(request);
    const email = String(input.email || "").trim().toLowerCase();
    const password = String(input.password || "");
    if (!await checkRateLimit(env, "login:" + clientIp(request), 10)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessayez dans 15 minutes." }, 429);
    const user = await env.DB.prepare("SELECT id,email,display_name,password_salt,password_hash FROM users WHERE email = ?").bind(email).first<{ id: string; email: string; display_name: string; password_salt: string; password_hash: string }>();
    const hash = await passwordHash(password, user ? user.password_salt : "00000000000000000000000000000000");
    if (!user || !constantTimeEqual(hash, user.password_hash)) {
      return json({ error: "invalid_credentials", message: "Adresse e-mail ou mot de passe incorrect." }, 401);
    }
    const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)).buffer);
    await env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)").bind(await digest(token), user.id, Date.now() + 30 * 24 * 60 * 60 * 1000, Date.now()).run();
    return json({ user: { userId: user.id, name: user.display_name, email: user.email }, token });
  }
  if (path === "/api/auth/me" && method === "GET") {
    const user = await currentUser(request, env);
    return user ? json({ user }) : json({ error: "authentication_required" }, 401);
  }
  if (path === "/api/auth/account" && method === "DELETE") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const memberships = ((await env.DB.prepare("SELECT r.id AS id, r.owner_id AS ownerId FROM room_members rm JOIN rooms r ON r.id = rm.room_id WHERE rm.user_id = ?").bind(user.id).all()).results ?? []) as { id: string; ownerId: string }[];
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
