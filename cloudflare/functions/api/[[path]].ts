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


  if (path === "/api/rooms" && method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const result = await env.DB.prepare(
      "SELECT r.id, r.title, r.owner_id AS ownerId, r.created_at AS createdAt, COUNT(DISTINCT m.user_id) AS memberCount, COUNT(DISTINCT p.id) AS interactionCount FROM rooms r JOIN room_members mine ON mine.room_id = r.id AND mine.user_id = ? LEFT JOIN room_members m ON m.room_id = r.id LEFT JOIN app_records p ON p.room_id = r.id AND p.table_name = 'room_posts' GROUP BY r.id ORDER BY r.created_at DESC"
    ).bind(user.id).all();
    return json({ rooms: result.results || [] });
  }

  if (path === "/api/rooms" && method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const input = await body(request);
    const title = String(input.title || "").trim().slice(0, 40);
    const displayName = String(input.displayName || user.name || "Hôte").trim().slice(0, 24);
    if (!title) return json({ error: "room_title_required" }, 400);
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    const inviteCode = bytesToHex(crypto.getRandomValues(new Uint8Array(4)).buffer).slice(0, 8).toUpperCase();
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO rooms (id,title,owner_id,created_at) VALUES (?,?,?,?)").bind(id,title,user.id,createdAt),
        env.DB.prepare("INSERT INTO room_members (id,room_id,user_id,name,joined_at) VALUES (?,?,?,?,?)").bind(crypto.randomUUID(),id,user.id,displayName,createdAt),
        env.DB.prepare("INSERT INTO invites (code,room_id,created_by,created_at,expires_at) VALUES (?,?,?,?,?)").bind(inviteCode,id,user.id,createdAt,createdAt + 30 * 24 * 60 * 60 * 1000)
      ]);
    } catch {
      return json({ error: "room_create_failed" }, 500);
    }
    return json({ room: { id, title, ownerId: user.id, createdAt, memberCount: 1, interactionCount: 0 }, inviteCode }, 201);
  }

  const roomMatch = path.match(/^\/api\/rooms\/([^/]+)$/);
  if (roomMatch && method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent(roomMatch[1]);
    const membership = await env.DB.prepare("SELECT name, joined_at AS joinedAt FROM room_members WHERE room_id = ? AND user_id = ?")
      .bind(roomId,user.id).first<{name:string;joinedAt:number}>();
    if (!membership) return json({ error: "room_not_found" }, 404);
    const room = await env.DB.prepare("SELECT id,title,owner_id AS ownerId,created_at AS createdAt FROM rooms WHERE id = ?")
      .bind(roomId).first<{id:string;title:string;ownerId:string;createdAt:number}>();
    if (!room) return json({ error: "room_not_found" }, 404);
    const [memberRows, postRows, reactionRows, commentRows] = await Promise.all([
      env.DB.prepare("SELECT user_id AS userId,name,joined_at AS joinedAt FROM room_members WHERE room_id = ? ORDER BY joined_at").bind(roomId).all(),
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_posts' ORDER BY created_at").bind(roomId).all<{payload:string}>(),
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_post_reactions' ORDER BY created_at").bind(roomId).all<{payload:string}>(),
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_post_comments' ORDER BY created_at").bind(roomId).all<{payload:string}>()
    ]);
    const parse = (rows: {payload:string}[] | undefined) => (rows || []).map(row => { try { return JSON.parse(row.payload); } catch { return null; } }).filter(Boolean);
    return json({ room, members: memberRows.results || [], posts: parse(postRows.results), reactions: parse(reactionRows.results), comments: parse(commentRows.results) });
  }

  // All application endpoints are intentionally gated until their complete,
  // permission-checked Cloudflare implementation is ported. Never fake success.
  if (path.startsWith("/api/")) {
    if (!await currentUser(request,env)) return json({ error:"authentication_required" },401);
    return json({ error:"migration_in_progress", message:"Cette fonctionnalité est en cours de transfert et reste disponible sur l'ancien site." },501);
  }
  return new Response("Not found", { status:404 });
};
