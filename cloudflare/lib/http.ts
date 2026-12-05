// En-têtes de sécurité appliqués à chaque réponse de l'API.
export const securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

// Réponse JSON avec les en-têtes de sécurité.
export const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...securityHeaders, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

// Corps JSON d'une requête, ou un objet vide quand il est absent ou invalide.
export async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

// Adresse IP du client (en-tête Cloudflare), ou « unknown ».
export function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}
