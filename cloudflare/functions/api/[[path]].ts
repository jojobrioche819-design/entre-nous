interface Env {
  DB: D1Database;
  PHOTOS: R2Bucket;
  APP_ENV?: string;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const bytesToHex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");

async function digest(value: string): Promise<string> {
  return bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function passwordHash(password: string, salt: string): Promise<string> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 310000, hash: "SHA-256" }, material, 256);
  return bytesToHex(bits);
}

async function body(request: Request): Promise<Record<string, unknown>> {
  try { return await request.json() as Record<string, unknown>; } catch { return {}; }
}

async function currentUser(request: Request, env: Env) {
  const authorization = request.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) return null;
  const tokenHash = await digest(token);
  const row = await env.DB.prepare(
    "SELECT users.id, users.email, users.display_name AS name FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ?"
  ).bind(tokenHash, Date.now()).first<{id:string;email:string;name:string}>();
  return row || null;
}

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  if (path === "/api/_healthcheck" && method === "GET") {
    try {
      await env.DB.prepare("SELECT 1").first();
      return json({ message: "Success", platform: "cloudflare", database: "connected" });
    } catch {
      return json({ message: "Database not configured" }, 503);
    }
  }

  if (path === "/api/auth/register" && method === "POST") {
    const input = await body(request);
    const email = String(input.email || "").trim().toLowerCase();
    const name = String(input.name || "").trim().slice(0, 24);
    const password = String(input.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name || password.length < 10) {
      return json({ error: "email_name_or_password_invalid", message: "Nom, adresse e-mail valide et mot de passe de 10 caractères minimum requis." }, 400);
    }
    const id = crypto.randomUUID();
    const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    const hash = await passwordHash(password, salt);
    try {
      await env.DB.prepare("INSERT INTO users (id,email,display_name,password_salt,password_hash,created_at) VALUES (?,?,?,?,?,?)")
        .bind(id,email,name,salt,hash,Date.now()).run();
    } catch {
      return json({ error: "email_already_registered" }, 409);
    }
    const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)).buffer);
    await env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)")
      .bind(await digest(token),id,Date.now()+30*24*60*60*1000,Date.now()).run();
    return json({ user: { userId:id, name, email }, token }, 201);
  }

  if (path === "/api/auth/login" && method === "POST") {
    const input = await body(request);
    const email = String(input.email || "").trim().toLowerCase();
    const password = String(input.password || "");
    const user = await env.DB.prepare("SELECT id,email,display_name,password_salt,password_hash FROM users WHERE email = ?")
      .bind(email).first<{id:string;email:string;display_name:string;password_salt:string;password_hash:string}>();
    if (!user || await passwordHash(password,user.password_salt) !== user.password_hash) {
      return json({ error: "invalid_credentials", message: "Adresse e-mail ou mot de passe incorrect." }, 401);
    }
    const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)).buffer);
    await env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)")
      .bind(await digest(token),user.id,Date.now()+30*24*60*60*1000,Date.now()).run();
    return json({ user: { userId:user.id, name:user.display_name, email:user.email }, token });
  }

  if (path === "/api/auth/me" && method === "GET") {
    const user = await currentUser(request,env);
    return user ? json({ user }) : json({ error:"authentication_required" },401);
  }

  if (path === "/api/auth/logout" && method === "POST") {
    const token = (request.headers.get("authorization") || "").replace(/^Bearer /,"");
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await digest(token)).run();
    return json({ ok:true });
  }

  // All application endpoints are intentionally gated until their complete,
  // permission-checked Cloudflare implementation is ported. Never fake success.
  if (path.startsWith("/api/")) {
    if (!await currentUser(request,env)) return json({ error:"authentication_required" },401);
    return json({ error:"migration_in_progress", message:"Cette fonctionnalité est en cours de transfert et reste disponible sur l'ancien site." },501);
  }
  return new Response("Not found", { status:404 });
};
