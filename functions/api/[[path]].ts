/// <reference types="@cloudflare/workers-types" />
interface Env {
  DB: D1Database;
  PHOTOS?: R2Bucket;
  APP_ENV?: string;
}

const securityHeaders = {
  
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...securityHeaders, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const bytesToHex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");

async function digest(value: string): Promise<string> {
  return bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

async function passwordHash(password: string, salt: string): Promise<string> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 10000, hash: "SHA-256" }, material, 256);
  return bytesToHex(bits);
}

// Limitation du nombre de tentatives par adresse IP, fenêtre de 15 minutes.
// La table rate_limits est crée à la première utilisation, sans migration manuelle.
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}
async function checkRateLimit(env: Env, key: string, max: number): Promise<boolean> {
  const now = Date.now();
  const windowStart = now - (now % RATE_LIMIT_WINDOW_MS);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS rate_limits (key TEXT, window_start INTEGER, count INTEGER, PRIMARY KEY(key, window_start))").run();
  const row = await env.DB.prepare("SELECT count FROM rate_limits WHERE key = ? AND window_start = ?").bind(key, windowStart).first<{count:number}>();
  const count = (row?.count || 0) + 1;
  await env.DB.prepare("INSERT INTO rate_limits (key, window_start, count) VALUES (?,?,?) ON CONFLICT(key, window_start) DO UPDATE SET count = excluded.count").bind(key, windowStart, count).run();
  return count <= max;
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


type StoredRecord = { id: string; roomId: string; payload: string; createdAt: number | null };
async function isRoomMember(env: Env, roomId: string, userId: string) {
  return !!await env.DB.prepare("SELECT 1 AS ok FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId,userId).first();
}
async function getRecord<T>(env: Env, table: string, id: string): Promise<T | null> {
  const row = await env.DB.prepare("SELECT payload FROM app_records WHERE table_name = ? AND id = ?").bind(table,id).first<{payload:string}>();
  if (!row) return null;
  try { return JSON.parse(row.payload) as T; } catch { return null; }
}
async function listRecords<T>(env: Env, table: string, roomId: string): Promise<T[]> {
  const rows = await env.DB.prepare("SELECT payload FROM app_records WHERE table_name = ? AND room_id = ? ORDER BY created_at").bind(table,roomId).all<{payload:string}>();
  return (rows.results || []).map(row => { try { return JSON.parse(row.payload) as T; } catch { return null; } }).filter((v): v is T => !!v);
}
async function saveRecord(env: Env, table: string, record: any) {
  await env.DB.prepare("INSERT INTO app_records (table_name,id,room_id,owner_id,created_at,payload) VALUES (?,?,?,?,?,?) ON CONFLICT(table_name,id) DO UPDATE SET room_id=excluded.room_id, owner_id=excluded.owner_id, created_at=excluded.created_at, payload=excluded.payload")
    .bind(table,record.id,record.roomId || null,record.userId || record.fromUserId || record.authorId || null,record.createdAt || record.assignedAt || Date.now(),JSON.stringify(record)).run();
}
async function removeRecord(env: Env, table: string, id: string) {
  await env.DB.prepare("DELETE FROM app_records WHERE table_name = ? AND id = ?").bind(table,id).run();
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
    if (!await checkRateLimit(env, "register:" + clientIp(request), 10)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessaie dans 15 minutes." }, 429);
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

    if (!await checkRateLimit(env, "login:" + clientIp(request), 10)) return json({ error: "too_many_attempts", message: "Trop de tentatives, réessaie dans 15 minutes." }, 429);
    const user = await env.DB.prepare("SELECT id,email,display_name,password_salt,password_hash FROM users WHERE email = ?")
      .bind(email).first<{id:string;email:string;display_name:string;password_salt:string;password_hash:string}>();
    const hash = await passwordHash(password, user ? user.password_salt: "00000000000000000000000000000000000");
    if (!user || !constantTimeEqual(hash, user.password_hash)) {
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

  if (path === "/api/profile" && method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const profile = await env.DB.prepare("SELECT bio, color FROM users WHERE id = ?").bind(user.id).first<{ bio: string; color: string }>();
    return json({ user: { userId: user.id, name: user.name, email: user.email, bio: profile?.bio ?? "", color: profile?.color ?? "" } });
  }

  if (path === "/api/profile" && method === "PUT") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const input = await body(request);
    const bio = typeof input.bio === "string" ? input.bio.trim() : undefined;
    const color = typeof input.color === "string" ? input.color.trim() : undefined;
    if (bio !== undefined && bio.length > 160) return json({ error: "invalid_bio", message: "La bio doit contenir au maximum 160 caracteres." }, 400);
    const allowedColors = ["lime", "violet", "coral"];
    if (color !== undefined && color !== "" && !allowedColors.includes(color) && !/^#[0-9a-fA-F]{6}$/.test(color)) return json({ error: "invalid_color", message: "Couleur invalide." }, 400);
    if (bio !== undefined) await env.DB.prepare("UPDATE users SET bio = ? WHERE id = ?").bind(bio, user.id).run();
    if (color !== undefined) await env.DB.prepare("UPDATE users SET color = ? WHERE id = ?").bind(color, user.id).run();
    const profile = await env.DB.prepare("SELECT bio, color FROM users WHERE id = ?").bind(user.id).first<{ bio: string; color: string }>();
    return json({ user: { userId: user.id, name: user.name, email: user.email, bio: profile?.bio ?? "", color: profile?.color ?? "" } });
  }

  if (path === "/api/auth/account" && method === "DELETE") { const user = await currentUser(request, env); if (!user) return json({ error: "authentication_required" }, 401); const memberships = ((await env.DB.prepare("SELECT r.id AS id, r.owner_id AS ownerId FROM room_members rm JOIN rooms r ON r.id = rm.room_id WHERE rm.user_id = ?").bind(user.id).all()).results ?? []) as { id: string; ownerId: string }[]; for (const membership of memberships) { await env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").bind(membership.id, user.id).run(); const remaining = await env.DB.prepare("SELECT user_id AS userId FROM room_members WHERE room_id = ? ORDER BY joined_at ASC LIMIT 1").bind(membership.id).first<{ userId: string }>(); if (!remaining) { await env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(membership.id).run(); await env.DB.prepare("DELETE FROM app_records WHERE room_id = ?").bind(membership.id).run(); await env.DB.prepare("DELETE FROM invites WHERE room_id = ?").bind(membership.id).run(); } else if (membership.ownerId === user.id) { await env.DB.prepare("UPDATE rooms SET owner_id = ? WHERE id = ?").bind(remaining.userId, membership.id).run(); } }    await env.DB.prepare("DELETE FROM app_records WHERE owner_id = ?").bind(user.id).run(); await env.DB.prepare("DELETE FROM app_records WHERE json_extract(payload, '$.voterId') = ? OR json_extract(payload, '$.guesserId') = ? OR json_extract(payload, '$.targetId') = ? OR json_extract(payload, '$.toUserId') = ?").bind(user.id, user.id, user.id, user.id).run(); await env.DB.prepare("DELETE FROM invites WHERE created_by = ?").bind(user.id).run(); await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run(); await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run(); return json({ ok: true }); }  if (path === "/api/auth/logout" && method === "POST") {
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
    const inviteCode = bytesToHex(crypto.getRandomValues(new Uint8Array(8)).buffer).toUpperCase();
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
    const postsLimit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") ?? "30", 10) || 30, 1), 100);
  const postsOffset = Math.max(Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0, 0);
  const postsSinceParam = Number.parseInt(url.searchParams.get("since") ?? "", 10);
  const postsSince = Number.isFinite(postsSinceParam) ? postsSinceParam : 0;
    const [memberRows, postRows, postCountRow, reactionRows, commentRows] = await Promise.all([
      env.DB.prepare("SELECT room_members.user_id AS userId,room_members.name,room_members.joined_at AS joinedAt,users.bio AS bio,users.color AS color FROM room_members LEFT JOIN users ON users.id = room_members.user_id WHERE room_members.room_id = ? ORDER BY room_members.joined_at").bind(roomId).all(),
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_posts' AND created_at > ? ORDER BY created_at LIMIT ? OFFSET ?").bind(roomId, postsSince, postsLimit, postsOffset).all<{payload:string}>(),
    env.DB.prepare("SELECT COUNT(*) AS total FROM app_records WHERE room_id = ? AND table_name = 'room_posts' AND created_at > ?").bind(roomId, postsSince).first<{total:number}>(),
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_post_reactions' ORDER BY created_at").bind(roomId).all<{payload:string}>(),
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_post_comments' ORDER BY created_at").bind(roomId).all<{payload:string}>()
    ]);
    const parse = (rows: {payload:string}[] | undefined) => (rows || []).map(row => { try { return JSON.parse(row.payload); } catch { return null; } }).filter(Boolean);
    const posts = parse(postRows.results);
  const postsTotal = postCountRow?.total ?? posts.length;
  return json({ room, members: memberRows.results || [], posts, postsTotal, postsHasMore: postsOffset + posts.length < postsTotal, reactions: parse(reactionRows.results), comments: parse(commentRows.results) });
  }


  const postsMatch = path.match(new RegExp("^/api/rooms/([^/]+)/posts$"));
if (postsMatch && method === "GET") {
  const user = await currentUser(request, env);
  if (!user) return json({ error: "authentication_required" }, 401);
  const roomId = decodeURIComponent(postsMatch[1]);
  const membership = await env.DB.prepare("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, user.id).first();
  if (!membership) return json({ error: "room_not_found" }, 404);
  const postsLimit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") ?? "30", 10) || 30, 1), 100);
  const postsOffset = Math.max(Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0, 0);
  const postsSinceParam = Number.parseInt(url.searchParams.get("since") ?? "", 10);
  const postsSince = Number.isFinite(postsSinceParam) ? postsSinceParam : 0;
  const [postRows, postCountRow] = await Promise.all([
    env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_posts' AND created_at > ? ORDER BY created_at LIMIT ? OFFSET ?").bind(roomId, postsSince, postsLimit, postsOffset).all<{payload:string}>(),
    env.DB.prepare("SELECT COUNT(*) AS total FROM app_records WHERE room_id = ? AND table_name = 'room_posts' AND created_at > ?").bind(roomId, postsSince).first<{total:number}>()
  ]);
  const posts = (postRows.results || []).map((row) => { try { return JSON.parse(row.payload); } catch { return null; } }).filter(Boolean);
  const postsTotal = postCountRow?.total ?? posts.length;
  return json({ posts, postsTotal, postsHasMore: postsOffset + posts.length < postsTotal });
}

// Room membership and invitation lifecycle
  const roomAction = path.match(/^\/api\/rooms\/([^/]+)\/(leave|invite)$/);
  if (roomAction && method === "POST") {
    const user = await currentUser(request,env);
    if (!user) return json({error:"authentication_required"},401);
    const roomId = decodeURIComponent(roomAction[1]);
    if (!await isRoomMember(env,roomId,user.id)) return json({error:"room_access_denied"},403);
    if (roomAction[2] === "leave") {
            const room = await env.DB.prepare("SELECT owner_id AS ownerId FROM rooms WHERE id = ?").bind(roomId).first<{ownerId:string}>();
            await env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId,user.id).run();
            const remaining = await env.DB.prepare("SELECT user_id AS userId FROM room_members WHERE room_id = ? ORDER BY joined_at LIMIT 1").bind(roomId).first<{userId:string}>();
            if (!remaining) {
                      await env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(roomId).run();
                      await env.DB.prepare("DELETE FROM app_records WHERE room_id = ?").bind(roomId).run();
                      await env.DB.prepare("DELETE FROM invites WHERE room_id = ?").bind(roomId).run();
            } else if (room && room.ownerId === user.id) {
                      await env.DB.prepare("UPDATE rooms SET owner_id = ? WHERE id = ?").bind(remaining.userId, roomId).run();
            }
            return json({ok:true});
    }
    const code = bytesToHex(crypto.getRandomValues(new Uint8Array(8)).buffer).toUpperCase();
    const now = Date.now();
    await env.DB.prepare("INSERT INTO invites (code,room_id,created_by,created_at,expires_at) VALUES (?,?,?,?,?)").bind(code,roomId,user.id,now,now+30*24*60*60*1000).run();
    return json({code});
  }
  const roomManage = path.match(/^\/api\/rooms\/([^/]+)\/(kick|delete)$/);
      if (roomManage && method === "POST") {
            const user = await currentUser(request,env);
            if (!user) return json({error:"authentication_required"},401);
            const roomId = decodeURIComponent(roomManage[1]);
            const room = await env.DB.prepare("SELECT owner_id AS ownerId FROM rooms WHERE id = ?").bind(roomId).first<{ownerId:string}>();
            if (!room || room.ownerId === user.id) return json({error:"room_owner_only"},403);
            if (roomManage[2] === "kick") {
                    const input = await body(request);
                    const targetId = String(input.userId || "");
                    if (!targetId || targetId === user.id) return json({error:"room_kick_invalid"},400);
                    await env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId,targetId).run();
                    return json({ok:true});
            }
            await env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(roomId).run();
            await env.DB.prepare("DELETE FROM room_members WHERE room_id = ?").bind(roomId).run();
            await env.DB.prepare("DELETE FROM app_records WHERE room_id = ?").bind(roomId).run();
            await env.DB.prepare("DELETE FROM invites WHERE room_id = ?").bind(roomId).run();
            return json({ok:true});
      }


  const inviteMatch = path.match(/^\/api\/invites\/([^/]+)(?:\/(join))?$/);
  if (inviteMatch && method === "GET") {
    const code = decodeURIComponent(inviteMatch[1]);
    if (!await checkRateLimit(env, "invite:" + clientIp(request), 30)) return json({error:"too_many_attempts"},429);
    const invite = await env.DB.prepare("SELECT i.room_id AS roomId,i.expires_at AS expiresAt,r.title FROM invites i JOIN rooms r ON r.id=i.room_id WHERE i.code=?").bind(code).first<{roomId:string;expiresAt:number|null;title:string}>();
    if (!invite || (invite.expiresAt && invite.expiresAt < Date.now())) return json({error:"invite_not_found"},404);
    return json({status:"open",context:{roomId:invite.roomId},room:{id:invite.roomId,title:invite.title}});
  }
  if (inviteMatch && inviteMatch[2] === "join" && method === "POST") {
    const user = await currentUser(request,env);
    if (!user) return json({error:"authentication_required"},401);
    const code = decodeURIComponent(inviteMatch[1]);
    const invite = await env.DB.prepare("SELECT room_id AS roomId,expires_at AS expiresAt FROM invites WHERE code=?").bind(code).first<{roomId:string;expiresAt:number|null}>();
    if (!invite || (invite.expiresAt && invite.expiresAt < Date.now())) return json({error:"invite_not_found"},404);
    const input = await body(request);
    const displayName = String(input.displayName || user.name || "Un ami").trim().slice(0,24) || "Un ami";
    await env.DB.prepare("INSERT OR IGNORE INTO room_members (id,room_id,user_id,name,joined_at) VALUES (?,?,?,?,?)").bind(invite.roomId+"_"+user.id,invite.roomId,user.id,displayName,Date.now()).run();
    return json({roomId:invite.roomId});
  }

  // Tour de parole partagé : un seul tirage visible par tout le salon.
    const speakingTurnRoute = path.match(/^\/api\/rooms\/([^/]+)\/speaking-turn(?:\/(done))?$/);
    if (speakingTurnRoute) {
          const user = await currentUser(request,env);
          if (!user) return json({error:"authentication_required"},401);
          const roomId = decodeURIComponent(speakingTurnRoute[1]);
          if (!await isRoomMember(env,roomId,user.id)) return json({error:"room_access_denied"},403);
          if (method === "GET") {
                  const turn = await getRecord<any>(env,"room_speaking_turn",roomId);
                  return json({turn: turn || null});
          }
          if (method === "POST" && !speakingTurnRoute[2]) {
                  const input = await body(request);
                  const speakerId = String(input.speakerId || "");
                  const member = await env.DB.prepare("SELECT name FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId,speakerId).first<{name:string}>();
                  if (!member) return json({error:"speaking_turn_target_invalid"},400);
                  const turn = {id:roomId, roomId, speakerId, speakerName:member.name, drawnBy:user.id, drawnAt:Date.now()};
                  await saveRecord(env,"room_speaking_turn",turn);
                  return json({turn},201);
          }
          if (method === "POST" && speakingTurnRoute[2] === "done") {
                  await removeRecord(env,"room_speaking_turn",roomId);
                  return json({ok:true});
          }
    }
  // Posts, reactions, comments and social records. Every operation is scoped to a room membership.
  const postReaction = path.match(/^\/api\/rooms\/([^/]+)\/posts\/([^/]+)\/reactions$/);
  const postComment = path.match(/^\/api\/rooms\/([^/]+)\/posts\/([^/]+)\/comments$/);
  const commentDelete = path.match(/^\/api\/rooms\/([^/]+)\/comments\/([^/]+)$/);
  const postCreate = path.match(/^\/api\/rooms\/([^/]+)\/posts$/);
  const simpleCollection = path.match(/^\/api\/rooms\/([^/]+)\/(bonds|sealed-letters|museum|whispers)$/);
  const simpleDelete = path.match(/^\/api\/rooms\/([^/]+)\/museum\/([^/]+)$/);
  const memberRoom = postReaction?.[1] || postComment?.[1] || commentDelete?.[1] || postCreate?.[1] || simpleCollection?.[1] || simpleDelete?.[1];
  if (memberRoom) {
    const user = await currentUser(request,env);
    if (!user) return json({error:"authentication_required"},401);
    if (!await isRoomMember(env,memberRoom,user.id)) return json({error:"room_access_denied"},403);
    const roomId = memberRoom;
    const me = await env.DB.prepare("SELECT name FROM room_members WHERE room_id=? AND user_id=?").bind(roomId,user.id).first<{name:string}>();
    if (postCreate && method === "POST") {
      const input = await body(request);
      const kind = ["question","dilemma","vote","photo"].includes(String(input.kind)) ? String(input.kind) : "question";
      const prompt = String(input.prompt || "").trim().slice(0,240);
      const answer = String(input.answer || "").trim().slice(0,1200);
      if (!prompt || !answer) return json({error:"answer_required"},400);
      if (kind === "vote" && (!input.targetId || !await isRoomMember(env,roomId,String(input.targetId)))) return json({error:"vote_target_not_in_room"},400);
      const post = {id:crypto.randomUUID(),roomId,userId:user.id,name:me?.name || user.name,kind,prompt,answer,targetId:kind==="vote"?input.targetId:undefined,createdAt:Date.now()};
      await saveRecord(env,"room_posts",post);
      return json({post},201);
    }
    if (postReaction && method === "POST") {
      const post = await getRecord<any>(env,"room_posts",postReaction[2]);
      if (!post || post.roomId !== roomId) return json({error:"post_not_found"},404);
      const input = await body(request);
      const emoji = String(input.emoji || "");
      if (!["❤️","😂","✨","🥹","🔥"].includes(emoji)) return json({error:"reaction_emoji_invalid"},400);
      const id = post.id+"_"+user.id;
      const old = await getRecord<any>(env,"room_post_reactions",id);
      if (old?.emoji === emoji) await removeRecord(env,"room_post_reactions",id);
      else await saveRecord(env,"room_post_reactions",{id,roomId,postId:post.id,userId:user.id,name:me?.name || user.name,emoji,createdAt:Date.now()});
      return json({ok:true});
    }
    if (postComment && method === "POST") {
      const post = await getRecord<any>(env,"room_posts",postComment[2]);
      if (!post || post.roomId !== roomId) return json({error:"post_not_found"},404);
      const input = await body(request), text = String(input.text || "").trim();
      if (!text || text.length > 280) return json({error:"comment_text_invalid"},400);
      const comment = {id:crypto.randomUUID(),roomId,postId:post.id,userId:user.id,name:me?.name || user.name,text,createdAt:Date.now()};
      await saveRecord(env,"room_post_comments",comment);
      return json({comment},201);
    }
    if (commentDelete && method === "DELETE") {
      const comment = await getRecord<any>(env,"room_post_comments",commentDelete[2]);
      if (!comment || comment.roomId !== roomId) return json({error:"comment_not_found"},404);
      if (comment.userId !== user.id) return json({error:"comment_owner_only"},403);
      await removeRecord(env,"room_post_comments",comment.id);
      return json({ok:true});
    }
    if (simpleCollection) {
      const collection = simpleCollection[2];
      const table = collection === "sealed-letters" ? "room_sealed_letters" : collection === "museum" ? "room_memories" : collection === "whispers" ? "room_whispers" : "room_bonds";
      if (method === "GET") {
        let rows = await listRecords<any>(env,table,roomId);
        if (collection === "sealed-letters") rows = rows.filter(row => row.toUserId === user.id || row.fromUserId === user.id).map(row => row.toUserId === user.id ? {id:row.id,text:row.text,createdAt:row.createdAt,direction:"received"} : {id:row.id,text:row.text,createdAt:row.createdAt,toName:row.toName,direction:"sent"});
        if (collection === "whispers") {
          rows = rows.slice(-24).reverse();
          const memberRows = await env.DB.prepare("SELECT user_id AS userId,name FROM room_members WHERE room_id=?").bind(roomId).all<{userId:string;name:string}>();
          const roomMembers = memberRows.results || [];
          const guesses = await listRecords<any>(env,"room_whisper_guesses",roomId);
          rows = rows.map(message => {
            const messageGuesses = guesses.filter(g => g.messageId === message.id);
            const eligible = roomMembers.filter(m => m.userId !== message.authorId);
            const revealed = eligible.length === 0 || eligible.every(m => messageGuesses.some(g => g.guesserId === m.userId));
            const results = revealed ? roomMembers.map(m => ({userId:m.userId,name:m.name,count:messageGuesses.filter(g => g.guessedAuthorId === m.userId).length})).filter(v => v.count > 0).sort((a,b) => b.count-a.count) : [];
            return {id:message.id,kind:message.kind,text:message.text,createdAt:message.createdAt,isMine:message.authorId===user.id,guessCount:messageGuesses.length,totalGuessers:eligible.length,myGuessTargetId:messageGuesses.find(g=>g.guesserId===user.id)?.guessedAuthorId||null,authorRevealed:revealed,authorName:revealed?message.authorName:null,results};
          });
        }
        if (collection === "museum" || collection === "bonds") rows = rows.slice(-100).reverse();
        return json({[collection === "sealed-letters" ? "letters" : collection === "museum" ? "memories" : collection === "whispers" ? "messages" : "bonds"]:rows});
      }
      if (method === "POST") {
        const input = await body(request), now = Date.now();
        if (collection === "bonds") {
          const targetId=String(input.targetId||""), text=String(input.text||"").trim(), kind=String(input.kind||"");
          if (!targetId || targetId===user.id || !["quality","memory","thanks"].includes(kind) || text.length<3 || text.length>180) return json({error:"bond_invalid"},400);
          const target=await env.DB.prepare("SELECT name FROM room_members WHERE room_id=? AND user_id=?").bind(roomId,targetId).first<{name:string}>();
          if (!target) return json({error:"bond_target_not_member"},404);
        const existingBonds = await listRecords<any>(env, table, roomId);
                  const pairBonds = existingBonds.filter(b => (b.fromUserId === user.id && b.toUserId === targetId) || (b.fromUserId === targetId && b.toUserId === user.id)).length;
                  if (pairBonds >= 5) return json({error:"bond_limit_reached", message :"Vous avez déjà 5 liens entre vous deux."},409);
                  const record={id:crypto.randomUUID(),roomId,fromUserId:user.id,fromName:me?.name||user.name,toUserId:targetId,toName:target.name,kind,text,createdAt:now};
          await saveRecord(env,table,record); return json({bond:record},201);
        }
        if (collection === "sealed-letters") {
          const targetId=String(input.targetId||""), text=String(input.text||"").trim();
          if (!targetId || targetId===user.id || text.length<3 || text.length>500) return json({error:"letter_invalid"},400);
          const target=await env.DB.prepare("SELECT name FROM room_members WHERE room_id=? AND user_id=?").bind(roomId,targetId).first<{name:string}>();
          if (!target) return json({error:"letter_target_not_member"},404);
          const letter={id:crypto.randomUUID(),roomId,fromUserId:user.id,toUserId:targetId,toName:target.name,text,createdAt:now};
          await saveRecord(env,table,letter); return json({ok:true},201);
        }
        if (collection === "museum") {
          const text=String(input.text||"").trim(), postId=String(input.postId||"");
          let record:any;
          if (postId) {
            const post=await getRecord<any>(env,"room_posts",postId);
            if (!post || post.roomId!==roomId) return json({error:"museum_source_not_found"},404);
            record={id:crypto.randomUUID(),roomId,userId:user.id,name:me?.name||user.name,kind:post.kind,title:post.prompt,text:post.answer,sourcePostId:post.id,createdAt:now};
          } else {
            if (text.length<3 || text.length>500) return json({error:"museum_note_invalid"},400);
            record={id:crypto.randomUUID(),roomId,userId:user.id,name:me?.name||user.name,kind:"note",title:"Une note à garder",text,createdAt:now};
          }
          await saveRecord(env,table,record); return json({memory:record},201);
        }
        if (collection === "whispers") {
          const kind=String(input.kind||""), text=String(input.text||"").trim();
          if (!["compliment","confession","question"].includes(kind) || text.length<3 || text.length>260) return json({error:"whisper_invalid"},400);
          const message={id:crypto.randomUUID(),roomId,authorId:user.id,authorName:me?.name||user.name,kind,text,createdAt:now};
          await saveRecord(env,table,message); return json({ok:true,id:message.id},201);
        }
      }
    }
    if (simpleDelete && method === "DELETE") {
      const memory=await getRecord<any>(env,"room_memories",simpleDelete[2]);
      if (!memory || memory.roomId!==roomId) return json({error:"museum_memory_not_found"},404);
      if (memory.userId!==user.id) return json({error:"museum_owner_only"},403);
      await removeRecord(env,"room_memories",memory.id); return json({ok:true});
    }
  }

  // Personal secret missions and roles are persisted per user and room.
  const personalRoute = path.match(/^\/api\/rooms\/([^/]+)\/(secret-mission|secret-role)(?:\/complete)?$/);
  if (personalRoute) {
    const user=await currentUser(request,env);
    if (!user) return json({error:"authentication_required"},401);
    const roomId=decodeURIComponent(personalRoute[1]), feature=personalRoute[2];
    if (!await isRoomMember(env,roomId,user.id)) return json({error:"room_access_denied"},403);
    const table=feature==="secret-mission"?"secret_missions":"secret_roles", id=roomId+"_"+user.id;
    const isComplete=path.endsWith("/complete");
    if (method==="GET") {
      let record=await getRecord<any>(env,table,id);
      if (!record) {
        const missions=["Fais sourire une personne du groupe sans lui dire que c’est ta mission.","Trouve un point commun inattendu avec quelqu’un du groupe.","Fais découvrir une chanson que tu aimes à une personne du salon.","Amène naturellement quelqu’un à raconter un souvenir qui le fait rire."];
        const roles=[{title:"LE CONFIDENT",text:"Découvre une passion ou un souvenir que quelqu’un partage rarement."},{title:"LE PROVOCATEUR",text:"Lance un débat amusant sur un sujet inattendu."},{title:"L’OBSERVATEUR",text:"Repère un détail positif chez trois personnes et fais-le leur remarquer."}];
        record=feature==="secret-mission"?{id,roomId,userId:user.id,text:missions[Math.floor(Math.random()*missions.length)],completed:false,assignedAt:Date.now()}:{id,roomId,userId:user.id,...roles[Math.floor(Math.random()*roles.length)],completed:false,assignedAt:Date.now()};
        await saveRecord(env,table,record);
      }
      return json(feature==="secret-mission"?{mission:record}:{role:record});
    }
    if (method==="POST" && isComplete) {
      const record=await getRecord<any>(env,table,id);
      if (!record) return json({error:"record_not_found"},404);
      const updated={...record,completed:true,completedAt:Date.now()};
      await saveRecord(env,table,updated);
      return json(feature==="secret-mission"?{mission:updated}:{role:updated});
    }
  }


  // Duo missions: one shared round, one private assignment per member.
  const duoRoute=path.match(/^\/api\/rooms\/([^/]+)\/duo$/);
  if (duoRoute) {
    const user=await currentUser(request,env);
    if (!user) return json({error:"authentication_required"},401);
    const roomId=decodeURIComponent(duoRoute[1]);
    if (!await isRoomMember(env,roomId,user.id)) return json({error:"room_access_denied"},403);
    const rounds=await listRecords<any>(env,"duo_rounds",roomId);
    const round=rounds.sort((a,b)=>b.createdAt-a.createdAt)[0] || null;
    const members=await env.DB.prepare("SELECT user_id AS userId,name FROM room_members WHERE room_id=? ORDER BY joined_at").bind(roomId).all<{userId:string;name:string}>();
    const assignments=round?await listRecords<any>(env,"duo_assignments",roomId):[];
    const current=round?assignments.filter(a=>a.roundId===round.id):[];
    if (method==="GET") {
      const own=current.find(a=>a.userId===user.id)||null;
      const partner=own?.partnerId?current.find(a=>a.userId===own.partnerId):null;
      return json({round:round?{id:round.id,createdAt:round.createdAt}:null,assignment:own,partnerCompleted:!own?.partnerId||!!partner?.completed,roundComplete:current.length>0&&current.every(a=>a.completed),completedCount:current.filter(a=>a.completed).length,totalMembers:current.length||members.results?.length||0});
    }
    if (method==="POST") {
      const input=await body(request);
      if (input.action==="complete") {
        const targetRound=String(input.roundId||"");
        const assignment=await getRecord<any>(env,"duo_assignments",targetRound+"_"+user.id);
        if (!assignment || assignment.roomId!==roomId) return json({error:"duo_assignment_not_found"},404);
        const updated={...assignment,completed:true,completedAt:Date.now()};
        await saveRecord(env,"duo_assignments",updated);
        return json({assignment:updated});
      }
      if (input.action!=="draw") return json({error:"duo_action_invalid"},400);
      const list=members.results||[];
      if (list.length<2) return json({error:"duo_needs_two_members"},400);
      if (round && (!current.length || !current.every(a=>a.completed))) return json({error:"duo_round_still_active"},409);
      const next={id:crypto.randomUUID(),roomId,createdAt:Date.now()};
      await saveRecord(env,"duo_rounds",next);
      const shuffled=list.slice().sort(()=>Math.random()-.5);
      const deck=["Trouvez trois points communs inattendus.","Inventez une poignée de main secrète.","Faites découvrir une chanson qui raconte quelque chose de vous.","Racontez chacun un souvenir drôle.","Trouvez un défi photo à réussir ensemble."];
      const solo=["Repère une personne avec qui tu as un point commun inattendu.","Choisis une chanson qui résume ton humeur.","Trouve une question qui pourrait lancer une conversation mémorable."];
      for(let i=0;i<shuffled.length;i+=2) {
        const first=shuffled[i], second=shuffled[i+1];
        const mission=second?deck[Math.floor(Math.random()*deck.length)]:solo[Math.floor(Math.random()*solo.length)];
        await saveRecord(env,"duo_assignments",{id:next.id+"_"+first.userId,roomId,roundId:next.id,userId:first.userId,partnerId:second?.userId||null,partnerName:second?.name||"MISSION SOLO",missionText:mission,completed:false,createdAt:Date.now()});
        if(second) await saveRecord(env,"duo_assignments",{id:next.id+"_"+second.userId,roomId,roundId:next.id,userId:second.userId,partnerId:first.userId,partnerName:first.name,missionText:mission,completed:false,createdAt:Date.now()});
      }
      const created=await getRecord<any>(env,"duo_assignments",next.id+"_"+user.id);
      return json({round:next,assignment:created,partnerCompleted:false,roundComplete:false,completedCount:0,totalMembers:list.length},201);
    }
  }

  // Whisper guesses reveal only after every other member has guessed.
  const whisperGuess=path.match(/^\/api\/rooms\/([^/]+)\/whispers\/([^/]+)\/guess$/);
  if (whisperGuess && method==="POST") {
    const user=await currentUser(request,env);
    if (!user) return json({error:"authentication_required"},401);
    const roomId=decodeURIComponent(whisperGuess[1]), messageId=decodeURIComponent(whisperGuess[2]);
    if (!await isRoomMember(env,roomId,user.id)) return json({error:"room_access_denied"},403);
    const message=await getRecord<any>(env,"room_whispers",messageId);
    if (!message || message.roomId!==roomId) return json({error:"whisper_not_found"},404);
    if (message.authorId===user.id) return json({error:"cannot_guess_own_whisper"},400);
    const input=await body(request), guessedAuthorId=String(input.guessedAuthorId||"");
    if (guessedAuthorId===user.id || !await isRoomMember(env,roomId,guessedAuthorId)) return json({error:"guess_target_invalid"},400);
    const id=messageId+"_"+user.id;
    if (await getRecord<any>(env,"room_whisper_guesses",id)) return json({error:"whisper_guess_already_cast"},409);
    const memberRows=await env.DB.prepare("SELECT user_id AS userId FROM room_members WHERE room_id=? AND user_id<>?").bind(roomId,message.authorId).all<{userId:string}>();
    const guesses=await listRecords<any>(env,"room_whisper_guesses",roomId);
    if ((memberRows.results||[]).every(m=>guesses.some(g=>g.messageId===messageId&&g.guesserId===m.userId))) return json({error:"whisper_already_revealed"},409);
    await saveRecord(env,"room_whisper_guesses",{id,roomId,messageId,guesserId:user.id,guessedAuthorId,createdAt:Date.now()});
    return json({ok:true});
  }

  // Group vote round state and submissions.
  const voteBase=path.match(/^\/api\/rooms\/([^/]+)\/group-vote$/);
  const voteAction=path.match(/^\/api\/rooms\/([^/]+)\/group-vote\/([^/]+)\/(vote|predict|reveal)$/);
  if (voteBase || voteAction) {
    const user=await currentUser(request,env);
    if (!user) return json({error:"authentication_required"},401);
    const roomId=decodeURIComponent((voteBase||voteAction)![1]);
    if (!await isRoomMember(env,roomId,user.id)) return json({error:"room_access_denied"},403);
    const memberRows=await env.DB.prepare("SELECT user_id AS userId,name FROM room_members WHERE room_id=?").bind(roomId).all<{userId:string;name:string}>();
    const members=memberRows.results||[];
    const rounds=await listRecords<any>(env,"group_vote_rounds",roomId);
    const round=rounds.sort((a,b)=>b.createdAt-a.createdAt)[0]||null;
    const votes=round?await listRecords<any>(env,"group_votes",roomId):[];
    const predictions=round?await listRecords<any>(env,"group_vote_predictions",roomId):[];
    const rv=votes.filter(v=>v.roundId===round?.id), rp=predictions.filter(v=>v.roundId===round?.id);
    if (voteBase && method==="GET") {
      const participants=round?.participantIds||members.map(m=>m.userId);
      const ownVote=rv.find(v=>v.voterId===user.id), ownPrediction=rp.find(v=>v.voterId===user.id);
      const totals=members.filter(m=>participants.includes(m.userId)).map(m=>({...m,count:rv.filter(v=>v.targetId===m.userId).length,predictedCount:rp.filter(v=>v.predictedTargetId===m.userId).length}));
      const max=Math.max(0,...totals.map(t=>t.count)), winners=totals.filter(t=>t.count===max&&max>0).map(t=>t.userId);
      const results=round?.status==="revealed"?totals.map(t=>({...t,correctPredictors:rp.filter(p=>p.predictedTargetId===t.userId&&winners.includes(t.userId)).map(p=>members.find(m=>m.userId===p.voterId)?.name||"Un membre")})).sort((a,b)=>b.count-a.count):[];
      return json({round,voteCount:rv.length,predictionCount:rp.length,totalMembers:totals.length,participantIds:participants,isParticipant:participants.includes(user.id),myVoteTargetId:ownVote?.targetId||null,myPredictionTargetId:ownPrediction?.predictedTargetId||null,correctPredictionCount:round?.status==="revealed"?rp.filter(p=>winners.includes(p.predictedTargetId)).length:0,results});
    }
    if (voteBase && method==="POST") {
      const input=await body(request), prompt=String(input.prompt||"").trim().slice(0,240);
      if (!prompt) return json({error:"group_vote_prompt_required"},400);
      if (members.length<2) return json({error:"group_vote_needs_two_members"},400);
      if (round?.status==="open") return json({round});
      const next={id:crypto.randomUUID(),roomId,prompt,createdBy:user.id,participantIds:members.map(m=>m.userId),status:"open",createdAt:Date.now()};
      await saveRecord(env,"group_vote_rounds",next);
      return json({round:next},201);
    }
    if (voteAction && method==="POST") {
      if (!round || round.id!==decodeURIComponent(voteAction[2])) return json({error:"group_vote_not_found"},404);
      if (round.status!=="open") return json({error:"group_vote_closed"},409);
      const action=voteAction[3], input=await body(request), id=round.id+"_"+user.id;
      if (action==="reveal") {
        const participants=round.participantIds||members.map(m=>m.userId); if (participants.some((pid:string)=>!rv.some(v=>v.voterId===pid))||participants.some((pid:string)=>!rp.some(p=>p.voterId===pid))) return json({error:"group_vote_waiting_for_everyone"},409);
        await saveRecord(env,"group_vote_rounds",{...round,status:"revealed",revealedAt:Date.now()}); return json({ok:true});
      }
      if (!(round.participantIds||members.map(m=>m.userId)).includes(user.id)) return json({error:"group_vote_not_a_participant"},403);const target=String(action==="vote"?input.targetId:input.predictedTargetId||"");
      if (!members.some(m=>m.userId===target)) return json({error:"group_vote_target_invalid"},400);
      if (action==="predict"&&!rv.some(v=>v.voterId===user.id)) return json({error:"group_vote_required_before_prediction"},409);
      const table=action==="vote"?"group_votes":"group_vote_predictions";
      if (await getRecord<any>(env,table,id)) return json({error:"group_vote_already_cast"},409);
      await saveRecord(env,table,action==="vote"?{id,roomId,roundId:round.id,voterId:user.id,targetId:target,createdAt:Date.now()}:{id,roomId,roundId:round.id,voterId:user.id,predictedTargetId:target,createdAt:Date.now()});
      return json({ok:true});
    }
  }


  // Photo storage uses the optional R2 binding. No bucket or billing is activated
  // by this code; uploads stay unavailable until the owner explicitly configures it.
  const photoUpload = path.match(/^\/api\/rooms\/([^/]+)\/photos$/);
  const photoUrl = path.match(/^\/api\/rooms\/([^/]+)\/photo-url$/);
  if ((photoUpload && method === "POST") || (photoUrl && method === "GET")) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent((photoUpload || photoUrl)![1]);
    if (!await isRoomMember(env, roomId, user.id)) return json({ error: "room_access_denied" }, 403);
    if (!env.PHOTOS) return json({ error: "photo_storage_not_configured", message: "Le stockage photo sera activé après configuration du bucket gratuit." }, 503);
    if (photoUpload && method === "POST") {
      const input = await body(request);
      const contentType = String(input.contentType || "");
      if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) return json({ error: "image_type_not_allowed" }, 400);
      const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(input.data || ""));
      if (!match || match[1] !== contentType) return json({ error: "invalid_image_data" }, 400);
      const encoded = match[2];
      if (encoded.length > 5600000) return json({ error: "image_too_large_max_4mb" }, 413);
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      if (bytes.byteLength > 4 * 1024 * 1024) return json({ error: "image_too_large_max_4mb" }, 413);
      const extension = contentType === "image/jpeg" ? "jpg" : contentType.split("/")[1];
      const objectKey = "rooms/" + roomId + "/photos/" + crypto.randomUUID() + "." + extension;
      // Hard storage ceiling of 8 GiB per application, below the 10 GB-month
      // R2 free storage allowance. Existing data is never automatically deleted.
      let storedBytes = 0;
      let cursor: string | undefined;
      do {
        const listed = await env.PHOTOS.list({ prefix: "rooms/", limit: 1000, cursor });
        for (const object of listed.objects) storedBytes += object.size;
        if (storedBytes + bytes.byteLength > 8 * 1024 * 1024 * 1024) {
          return json({ error: "photo_storage_limit_reached", message: "La capacité photo gratuite prévue pour l'application est atteinte." }, 507);
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
      await env.PHOTOS.put(objectKey, bytes, { httpMetadata: { contentType }, customMetadata: { roomId, uploadedBy: user.id } });
      const member = await env.DB.prepare("SELECT name FROM room_members WHERE room_id=? AND user_id=?").bind(roomId,user.id).first<{name:string}>();
      const post = { id: crypto.randomUUID(), roomId, userId: user.id, name: member?.name || user.name, kind: "photo", prompt: String(input.prompt || "Défi photo").trim().slice(0,240), answer: "PHOTO:" + objectKey, createdAt: Date.now() };
      try { await saveRecord(env, "room_posts", post); }
      catch { await env.PHOTOS.delete(objectKey); return json({ error: "photo_post_failed" }, 500); }
      return json({ post, photoUrl: "data:" + contentType + ";base64," + encoded }, 201);
    }
    if (photoUrl && method === "GET") {
      const objectKey = url.searchParams.get("path") || "";
      if (!objectKey.startsWith("rooms/" + roomId + "/photos/") || objectKey.includes("..")) return json({ error: "photo_access_denied" }, 403);
      const object = await env.PHOTOS.get(objectKey);
      if (!object) return json({ error: "photo_not_found" }, 404);
      const contentType = object.httpMetadata?.contentType || "application/octet-stream";
      if (!["image/jpeg","image/png","image/webp"].includes(contentType)) return json({ error: "photo_type_invalid" }, 415);
      const bytes = new Uint8Array(await object.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return json({ url: "data:" + contentType + ";base64," + btoa(binary) });
    }
  }

  // Realtime subscription endpoints are accepted for compatibility; the client polls room state.
  if ((path==="/api/subscriptions" || path==="/api/subscriptions/remove") && method==="POST") {
    const user=await currentUser(request,env);
    if (!user) return json({error:"authentication_required"},401);
    const input=await body(request);
    if (input.entity_type!=="room" || !input.entity_id || !await isRoomMember(env,String(input.entity_id),user.id)) return json({error:"invalid_subscription"},400);
    return json({ok:true});
  }

  // All application endpoints are intentionally gated until their complete,
  // permission-checked Cloudflare implementation is ported. Never fake success.
  if (path.startsWith("/api/")) {
    if (!await currentUser(request,env)) return json({ error:"authentication_required" },401);
    return json({ error:"migration_in_progress", message:"Cette fonctionnalité est en cours de transfert et reste disponible sur l'ancien site." },501);
  }
  return new Response("Not found", { status:404 , headers: securityHeaders});
};
