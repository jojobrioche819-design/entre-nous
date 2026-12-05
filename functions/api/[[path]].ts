import type { PagesFunction } from "@cloudflare/workers-types";
import type { Env } from "../../cloudflare/lib/types.ts";
import { json, securityHeaders } from "../../cloudflare/lib/http.ts";
import { currentUser } from "../../cloudflare/lib/db.ts";
import { handleAuth } from "../../cloudflare/lib/handlers/auth.ts";
import { handleProfile } from "../../cloudflare/lib/handlers/profile.ts";
import { handleRooms } from "../../cloudflare/lib/handlers/rooms.ts";
import { handleSocial } from "../../cloudflare/lib/handlers/social.ts";
import { handleMisc } from "../../cloudflare/lib/handlers/misc.ts";

// Aiguilleur fin de l'API : chaque domaine est géré par un module de cloudflare/lib/handlers.
// Toute la logique (routes, SQL, messages d'erreur) vit dans ces modules ; ce fichier ne fait
// que distribuer les requêtes puis appliquer le repli pour les chemins /api/* inconnus.
export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  for (const handler of [handleMisc, handleAuth, handleProfile, handleRooms, handleSocial]) {
    const response = await handler(request, env, path, method);
    if (response) return response;
  }
  // All application endpoints are intentionally gated until their complete,
  // permission-checked Cloudflare implementation is ported. Never fake success.
  if (path.startsWith("/api/")) {
    if (!(await currentUser(request, env))) return json({ error: "authentication_required" }, 401);
    return json({ error: "migration_in_progress", message: "Cette fonctionnalité est en cours de transfert et reste disponible sur l'ancien site." }, 501);
  }
  return new Response("Not found", { status: 404, headers: securityHeaders });
};
