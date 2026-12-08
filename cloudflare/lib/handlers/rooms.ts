import type { Env } from "../types.ts";
import { body, clientIp, json } from "../http.ts";
import { checkRateLimit, currentUser, ensureProfileColumns, isRoomMember } from "../db.ts";
import { bytesToHex } from "../crypto.ts";

// Salons et invitations : liste, création, lecture, publications paginées, départ/invitation,
// exclusion/suppression, et adhésion par code d'invitation.
// Renvoie null quand la route ne relève pas de ce domaine.
export async function handleRooms(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  if (path === "/api/rooms" && method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const result = await env.DB.prepare("SELECT r.id, r.title, r.owner_id AS ownerId, r.created_at AS createdAt, COUNT(DISTINCT m.user_id) AS memberCount, COUNT(DISTINCT p.id) AS interactionCount FROM rooms r JOIN room_members mine ON mine.room_id = r.id AND mine.user_id = ? LEFT JOIN room_members m ON m.room_id = r.id LEFT JOIN app_records p ON p.room_id = r.id AND p.table_name = 'room_posts' GROUP BY r.id ORDER BY r.created_at DESC").bind(user.id).all();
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
        env.DB.prepare("INSERT INTO rooms (id,title,owner_id,created_at) VALUES (?,?,?,?)").bind(id, title, user.id, createdAt),
        env.DB.prepare("INSERT INTO room_members (id,room_id,user_id,name,joined_at) VALUES (?,?,?,?,?)").bind(crypto.randomUUID(), id, user.id, displayName, createdAt),
        env.DB.prepare("INSERT INTO invites (code,room_id,created_by,created_at,expires_at) VALUES (?,?,?,?,?)").bind(inviteCode, id, user.id, createdAt, createdAt + 30 * 24 * 60 * 60 * 1000),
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
    const membership = await env.DB.prepare("SELECT name, joined_at AS joinedAt FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, user.id).first<{ name: string; joinedAt: number }>();
    if (!membership) return json({ error: "room_not_found" }, 404);
    const room = await env.DB.prepare("SELECT id,title,owner_id AS ownerId,created_at AS createdAt FROM rooms WHERE id = ?").bind(roomId).first<{ id: string; title: string; ownerId: string; createdAt: number }>();
    if (!room) return json({ error: "room_not_found" }, 404);
    await ensureProfileColumns(env);
    const url = new URL(request.url);
    const postsLimit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") ?? "30", 10) || 30, 1), 100);
    const postsOffset = Math.max(Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0, 0);
    const postsSinceParam = Number.parseInt(url.searchParams.get("since") ?? "", 10);
    const postsSince = Number.isFinite(postsSinceParam) ? postsSinceParam : 0;
    const [memberRows, postRows, postCountRow, reactionRows, commentRows] = await Promise.all([
      env.DB.prepare("SELECT room_members.user_id AS userId, room_members.name, room_members.joined_at AS joinedAt, users.bio AS bio, users.color AS color FROM room_members LEFT JOIN users ON users.id = room_members.user_id WHERE room_members.room_id = ? ORDER BY room_members.joined_at").bind(roomId).all(),
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_posts' AND created_at > ? ORDER BY created_at LIMIT ? OFFSET ?").bind(roomId, postsSince, postsLimit, postsOffset).all<{ payload: string }>(),
      env.DB.prepare("SELECT COUNT(*) AS total FROM app_records WHERE room_id = ? AND table_name = 'room_posts' AND created_at > ?").bind(roomId, postsSince).first<{ total: number }>(),
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_post_reactions' ORDER BY created_at").bind(roomId).all<{ payload: string }>(),
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_post_comments' ORDER BY created_at").bind(roomId).all<{ payload: string }>(),
    ]);
    const parse = (rows: { payload: string }[] | undefined) => (rows || []).map((row) => { try { return JSON.parse(row.payload); } catch { return null; } }).filter(Boolean);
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
    const url = new URL(request.url);
    const postsLimit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") ?? "30", 10) || 30, 1), 100);
    const postsOffset = Math.max(Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0, 0);
    const postsSinceParam = Number.parseInt(url.searchParams.get("since") ?? "", 10);
    const postsSince = Number.isFinite(postsSinceParam) ? postsSinceParam : 0;
    const [postRows, postCountRow] = await Promise.all([
      env.DB.prepare("SELECT payload FROM app_records WHERE room_id = ? AND table_name = 'room_posts' AND created_at > ? ORDER BY created_at LIMIT ? OFFSET ?").bind(roomId, postsSince, postsLimit, postsOffset).all<{ payload: string }>(),
      env.DB.prepare("SELECT COUNT(*) AS total FROM app_records WHERE room_id = ? AND table_name = 'room_posts' AND created_at > ?").bind(roomId, postsSince).first<{ total: number }>(),
    ]);
    const posts = (postRows.results || []).map((row) => { try { return JSON.parse(row.payload); } catch { return null; } }).filter(Boolean);
    const postsTotal = postCountRow?.total ?? posts.length;
    return json({ posts, postsTotal, postsHasMore: postsOffset + posts.length < postsTotal });
  }
  // Room membership and invitation lifecycle
  const roomAction = path.match(/^\/api\/rooms\/([^/]+)\/(leave|invite)$/);
  if (roomAction && method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent(roomAction[1]);
    if (!await isRoomMember(env, roomId, user.id)) return json({ error: "room_access_denied" }, 403);
    if (roomAction[2] === "leave") {
      const room = await env.DB.prepare("SELECT owner_id AS ownerId FROM rooms WHERE id = ?").bind(roomId).first<{ ownerId: string }>();
      await env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, user.id).run();
      const remaining = await env.DB.prepare("SELECT user_id AS userId FROM room_members WHERE room_id = ? ORDER BY joined_at LIMIT 1").bind(roomId).first<{ userId: string }>();
      if (!remaining) {
        await env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(roomId).run();
        await env.DB.prepare("DELETE FROM app_records WHERE room_id = ?").bind(roomId).run();
        await env.DB.prepare("DELETE FROM room_custom_questions WHERE room_id = ?").bind(roomId).run();
        await env.DB.prepare("DELETE FROM invites WHERE room_id = ?").bind(roomId).run();
      } else if (room && room.ownerId === user.id) {
        await env.DB.prepare("UPDATE rooms SET owner_id = ? WHERE id = ?").bind(remaining.userId, roomId).run();
      }
      return json({ ok: true });
    }
    const code = bytesToHex(crypto.getRandomValues(new Uint8Array(8)).buffer).toUpperCase();
    const now = Date.now();
    await env.DB.prepare("INSERT INTO invites (code,room_id,created_by,created_at,expires_at) VALUES (?,?,?,?,?)").bind(code, roomId, user.id, now, now + 30 * 24 * 60 * 60 * 1000).run();
    return json({ code });
  }
  const roomManage = path.match(/^\/api\/rooms\/([^/]+)\/(kick|delete)$/);
  if (roomManage && method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent(roomManage[1]);
    const room = await env.DB.prepare("SELECT owner_id AS ownerId FROM rooms WHERE id = ?").bind(roomId).first<{ ownerId: string }>();
    if (!room || room.ownerId !== user.id) return json({ error: "room_owner_only" }, 403);
    if (roomManage[2] === "kick") {
      const input = await body(request);
      const targetId = String(input.userId || "");
      if (!targetId || targetId === user.id) return json({ error: "room_kick_invalid" }, 400);
      await env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, targetId).run();
      return json({ ok: true });
    }
    await env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(roomId).run();
    await env.DB.prepare("DELETE FROM room_members WHERE room_id = ?").bind(roomId).run();
    await env.DB.prepare("DELETE FROM app_records WHERE room_id = ?").bind(roomId).run();
    await env.DB.prepare("DELETE FROM room_custom_questions WHERE room_id = ?").bind(roomId).run();
    await env.DB.prepare("DELETE FROM invites WHERE room_id = ?").bind(roomId).run();
    return json({ ok: true });
  }
  const inviteMatch = path.match(/^\/api\/invites\/([^/]+)(?:\/(join))?$/);
  if (inviteMatch && method === "GET") {
    const code = decodeURIComponent(inviteMatch[1]);
    if (!await checkRateLimit(env, "invite:" + clientIp(request), 30)) return json({ error: "too_many_attempts" }, 429);
    const invite = await env.DB.prepare("SELECT i.room_id AS roomId,i.expires_at AS expiresAt,r.title FROM invites i JOIN rooms r ON r.id=i.room_id WHERE i.code=?").bind(code).first<{ roomId: string; expiresAt: number | null; title: string }>();
    if (!invite || (invite.expiresAt && invite.expiresAt < Date.now())) return json({ error: "invite_not_found" }, 404);
    return json({ status: "open", context: { roomId: invite.roomId }, room: { id: invite.roomId, title: invite.title } });
  }
  if (inviteMatch && inviteMatch[2] === "join" && method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const code = decodeURIComponent(inviteMatch[1]);
    const invite = await env.DB.prepare("SELECT room_id AS roomId,expires_at AS expiresAt FROM invites WHERE code=?").bind(code).first<{ roomId: string; expiresAt: number | null }>();
    if (!invite || (invite.expiresAt && invite.expiresAt < Date.now())) return json({ error: "invite_not_found" }, 404);
    const input = await body(request);
    const displayName = String(input.displayName || user.name || "Un ami").trim().slice(0, 24) || "Un ami";
    await env.DB.prepare("INSERT OR IGNORE INTO room_members (id,room_id,user_id,name,joined_at) VALUES (?,?,?,?,?)").bind(invite.roomId + "_" + user.id, invite.roomId, user.id, displayName, Date.now()).run();
    return json({ roomId: invite.roomId });
  }
  return null;
}
