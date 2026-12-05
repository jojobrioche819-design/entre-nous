import type { Env } from "../../types.ts";
import { body, json } from "../../http.ts";
import { currentUser, isRoomMember } from "../../db.ts";

// Santé et compatibilité : contrôle de santé de la base et abonnements temps réel (compatibilité).
// Renvoie null quand la route ne relève pas de ce domaine.
export async function handleMisc(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  if (path === "/api/_healthcheck" && method === "GET") {
    try {
      await env.DB.prepare("SELECT 1").first();
      return json({ message: "Success", platform: "cloudflare", database: "connected" });
    } catch {
      return json({ message: "Database not configured" }, 503);
    }
  }
  // Realtime subscription endpoints are accepted for compatibility.
  if ((path === "/api/subscriptions" || path === "/api/subscriptions/remove") && method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const input = await body(request);
    if (input.entity_type !== "room" || !input.entity_id || !await isRoomMember(env, String(input.entity_id), user.id)) return json({ error: "invalid_subscription" }, 400);
    return json({ ok: true });
  }
  return null;
}
