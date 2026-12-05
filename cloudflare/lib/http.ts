// En-têtes de sécurité appliqués à chaque réponse de l'API.
export const securityHeaders = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

// Réponse JSON avec les en-têtes de sécurité.
export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...securityHeaders },
  });
}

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
