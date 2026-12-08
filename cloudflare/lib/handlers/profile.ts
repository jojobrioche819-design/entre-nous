import type { Env } from "../types.ts";
import { body, json } from "../http.ts";
import { currentUser, ensureEmailTokensMigration, ensureOnboardingColumns, ensureProfileColumns } from "../db.ts";

// Symboles d'avatar autorisés (lot UX2). Doit rester identique à
// AVATAR_SYMBOLS dans archive/appdeploy/src/onboarding-logic.ts — le test
// ux2.test.ts vérifie que le serveur accepte exactement ces symboles-là.
const AVATAR_SYMBOLS = ["★", "♥", "☾", "✿", "♪", "♦"];

// Profil de l'utilisateur courant : lecture et mise à jour (bio, couleur,
// avatar, embarquement). Renvoie null quand la route ne relève pas de ce domaine.
//
// Embarquement (lot UX2) : `onboarded` vaut true sauf 0 explicite — un compte
// créé avant la colonne (ligne sans valeur, ou migration pas encore passée)
// est donc déjà embarqué et ne verra jamais l'onboarding. Seul un compte
// inscrit après la fonctionnalité (onboarded = 0) le voit, jusqu'à ce que
// la fin de l'onboarding renvoie onboarded = true via PUT.
export async function handleProfile(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  if (path === "/api/profile" && method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    await ensureProfileColumns(env);
    await ensureOnboardingColumns(env);
    await ensureEmailTokensMigration(env);
    const profile = await env.DB.prepare("SELECT bio, color, onboarded, avatar_symbol, email_verified FROM users WHERE id = ?").bind(user.id).first<{ bio: string; color: string; onboarded: number; avatar_symbol: string; email_verified: number }>();
    return json({ user: { userId: user.id, name: user.name, email: user.email, bio: profile?.bio ?? "", color: profile?.color ?? "", onboarded: profile?.onboarded !== 0, avatar: profile?.avatar_symbol ?? "", email_verified: Boolean(profile?.email_verified) } });
  }
  if (path === "/api/profile" && method === "PUT") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    await ensureProfileColumns(env);
    await ensureOnboardingColumns(env);
    const input = await body(request);
    const bio = typeof input.bio === "string" ? input.bio.trim() : undefined;
    const color = typeof input.color === "string" ? input.color.trim() : undefined;
    const avatar = typeof input.avatar === "string" ? input.avatar.trim() : undefined;
    const onboarded = typeof input.onboarded === "boolean" ? input.onboarded : undefined;
    if (bio !== undefined && bio.length > 160) return json({ error: "invalid_bio", message: "La bio doit contenir au maximum 160 caractères." }, 400);
    const allowedColors = ["lime", "violet", "coral"];
    if (color !== undefined && color !== "" && !allowedColors.includes(color) && !/^#[0-9a-fA-F]{6}$/.test(color)) return json({ error: "invalid_color", message: "Couleur invalide." }, 400);
    if (avatar !== undefined && avatar !== "" && !AVATAR_SYMBOLS.includes(avatar)) return json({ error: "invalid_avatar", message: "Symbole d'avatar invalide." }, 400);
    if (bio !== undefined) await env.DB.prepare("UPDATE users SET bio = ? WHERE id = ?").bind(bio, user.id).run();
    if (color !== undefined) await env.DB.prepare("UPDATE users SET color = ? WHERE id = ?").bind(color, user.id).run();
    if (avatar !== undefined) await env.DB.prepare("UPDATE users SET avatar_symbol = ? WHERE id = ?").bind(avatar, user.id).run();
    if (onboarded !== undefined) await env.DB.prepare("UPDATE users SET onboarded = ? WHERE id = ?").bind(onboarded ? 1 : 0, user.id).run();
    await ensureEmailTokensMigration(env);
    const profile = await env.DB.prepare("SELECT bio, color, onboarded, avatar_symbol, email_verified FROM users WHERE id = ?").bind(user.id).first<{ bio: string; color: string; onboarded: number; avatar_symbol: string; email_verified: number }>();
    return json({ user: { userId: user.id, name: user.name, email: user.email, bio: profile?.bio ?? "", color: profile?.color ?? "", onboarded: profile?.onboarded !== 0, avatar: profile?.avatar_symbol ?? "", email_verified: Boolean(profile?.email_verified) } });
  }
  return null;
}
