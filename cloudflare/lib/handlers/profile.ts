import type { Env } from "../types.ts";
import { body, json } from "../http.ts";
import { currentUser, ensureEmailTokensMigration, ensureProfileColumns } from "../db.ts";

// Profil de l'utilisateur courant : lecture et mise à jour (bio, couleur).
// Renvoie null quand la route ne relève pas de ce domaine.
export async function handleProfile(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  if (path === "/api/profile" && method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    await ensureProfileColumns(env);
    await ensureEmailTokensMigration(env);
    const profile = await env.DB.prepare("SELECT bio, color, email_verified FROM users WHERE id = ?").bind(user.id).first<{ bio: string; color: string; email_verified: number }>();
    return json({ user: { userId: user.id, name: user.name, email: user.email, bio: profile?.bio ?? "", color: profile?.color ?? "", email_verified: Boolean(profile?.email_verified) } });
  }
  if (path === "/api/profile" && method === "PUT") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    await ensureProfileColumns(env);
    const input = await body(request);
    const bio = typeof input.bio === "string" ? input.bio.trim() : undefined;
    const color = typeof input.color === "string" ? input.color.trim() : undefined;
    if (bio !== undefined && bio.length > 160) return json({ error: "invalid_bio", message: "La bio doit contenir au maximum 160 caractères." }, 400);
    const allowedColors = ["lime", "violet", "coral"];
    if (color !== undefined && color !== "" && !allowedColors.includes(color) && !/^#[0-9a-fA-F]{6}$/.test(color)) return json({ error: "invalid_color", message: "Couleur invalide." }, 400);
    if (bio !== undefined) await env.DB.prepare("UPDATE users SET bio = ? WHERE id = ?").bind(bio, user.id).run();
    if (color !== undefined) await env.DB.prepare("UPDATE users SET color = ? WHERE id = ?").bind(color, user.id).run();
    await ensureEmailTokensMigration(env);
    const profile = await env.DB.prepare("SELECT bio, color, email_verified FROM users WHERE id = ?").bind(user.id).first<{ bio: string; color: string; email_verified: number }>();
    return json({ user: { userId: user.id, name: user.name, email: user.email, bio: profile?.bio ?? "", color: profile?.color ?? "", email_verified: Boolean(profile?.email_verified) } });
  }
  return null;
}
