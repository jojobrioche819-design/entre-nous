import type { Env } from "../types.ts";
import { body, json } from "../http.ts";
import { currentUser, ensureCustomQuestionsMigration, getRecord, isRoomMember, listRecords, removeRecord, saveRecord } from "../db.ts";

// Publications et interactions du salon : tour de parole, publications, réactions, commentaires,
// collections (liens, lettres scellées, musée, chuchotements), missions secrètes et duo, votes de groupe, photos.
// Renvoie null quand la route ne relève pas de ce domaine.
export async function handleSocial(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  // Tour de parole partagé : un seul tirage visible par tout le salon.
  const speakingTurnRoute = path.match(/^\/api\/rooms\/([^/]+)\/speaking-turn(?:\/(done))?$/);
  if (speakingTurnRoute) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent(speakingTurnRoute[1]);
    if (!await isRoomMember(env, roomId, user.id)) return json({ error: "room_access_denied" }, 403);
    if (method === "GET") {
      const turn = await getRecord<any>(env, "room_speaking_turn", roomId);
      return json({ turn: turn || null });
    }
    if (method === "POST" && !speakingTurnRoute[2]) {
      const input = await body(request);
      const speakerId = String(input.speakerId || "");
      const member = await env.DB.prepare("SELECT name FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, speakerId).first<{ name: string }>();
      if (!member) return json({ error: "speaking_turn_target_invalid" }, 400);
      const turn = { id: roomId, roomId, speakerId, speakerName: member.name, drawnBy: user.id, drawnAt: Date.now() };
      await saveRecord(env, "room_speaking_turn", turn);
      return json({ turn }, 201);
    }
    if (method === "POST" && speakingTurnRoute[2] === "done") {
      await removeRecord(env, "room_speaking_turn", roomId);
      return json({ ok: true });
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
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    if (!await isRoomMember(env, memberRoom, user.id)) return json({ error: "room_access_denied" }, 403);
    const roomId = memberRoom;
    const me = await env.DB.prepare("SELECT name FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, user.id).first<{ name: string }>();
    if (postCreate && method === "POST") {
      const input = await body(request);
      const kind = ["question", "dilemma", "vote", "photo"].includes(String(input.kind)) ? String(input.kind) : "question";
      const prompt = String(input.prompt || "").trim().slice(0, 240);
      const answer = String(input.answer || "").trim().slice(0, 1200); const photoData = kind === "photo" ? String(input.photoData || "") : ""; const photoMatch = photoData ? photoData.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/) : null; if (photoData && !photoMatch) return json({ error: "invalid_image_data" }, 400); if (photoMatch && photoMatch[2].length > 200000) return json({ error: "image_too_large_max_150kb" }, 413);
      if (!prompt || !answer) return json({ error: "answer_required" }, 400);
      if (kind === "vote" && (!input.targetId || !await isRoomMember(env, roomId, String(input.targetId)))) return json({ error: "vote_target_not_in_room" }, 400);
      const postId = crypto.randomUUID(); const post = { id: postId, roomId, userId: user.id, name: me?.name || user.name, kind, prompt, answer: photoMatch ? "PHOTO:" + postId : answer, targetId: kind === "vote" ? input.targetId : undefined, createdAt: Date.now() };
      await saveRecord(env, "room_posts", post); if (photoMatch) { await saveRecord(env, "room_photos", { id: postId, roomId, postId, contentType: photoMatch[1], data: photoMatch[2], createdAt: Date.now() }); } return json({ post }, 201);
    }
    if (postReaction && method === "POST") {
      const post = await getRecord<any>(env, "room_posts", postReaction[2]);
      if (!post || post.roomId !== roomId) return json({ error: "post_not_found" }, 404);
      const input = await body(request);
      const emoji = String(input.emoji || "");
      if (!["❤️", "😂", "✨", "🥹", "🔥"].includes(emoji)) return json({ error: "reaction_emoji_invalid" }, 400);
      const id = post.id + "_" + user.id;
      const old = await getRecord<any>(env, "room_post_reactions", id);
      if (old?.emoji === emoji) await removeRecord(env, "room_post_reactions", id);
      else await saveRecord(env, "room_post_reactions", { id, roomId, postId: post.id, userId: user.id, name: me?.name || user.name, emoji, createdAt: Date.now() });
      return json({ ok: true });
    }
    if (postComment && method === "POST") {
      const post = await getRecord<any>(env, "room_posts", postComment[2]);
      if (!post || post.roomId !== roomId) return json({ error: "post_not_found" }, 404);
      const input = await body(request), text = String(input.text || "").trim();
      if (!text || text.length > 280) return json({ error: "comment_text_invalid" }, 400);
      const comment = { id: crypto.randomUUID(), roomId, postId: post.id, userId: user.id, name: me?.name || user.name, text, createdAt: Date.now() };
      await saveRecord(env, "room_post_comments", comment);
      return json({ comment }, 201);
    }
    if (commentDelete && method === "DELETE") {
      const comment = await getRecord<any>(env, "room_post_comments", commentDelete[2]);
      if (!comment || comment.roomId !== roomId) return json({ error: "comment_not_found" }, 404);
      if (comment.userId !== user.id) return json({ error: "comment_owner_only" }, 403);
      await removeRecord(env, "room_post_comments", comment.id);
      return json({ ok: true });
    }
    if (simpleCollection) {
      const collection = simpleCollection[2];
      const table = collection === "sealed-letters" ? "room_sealed_letters" : collection === "museum" ? "room_memories" : collection === "whispers" ? "room_whispers" : "room_bonds";
      if (method === "GET") {
        let rows = await listRecords<any>(env, table, roomId);
        if (collection === "sealed-letters") rows = rows.filter(row => row.toUserId === user.id || row.fromUserId === user.id).map(row => row.toUserId === user.id ? { id: row.id, text: row.text, createdAt: row.createdAt, direction: "received" } : { id: row.id, text: row.text, createdAt: row.createdAt, toName: row.toName, direction: "sent" });
        if (collection === "whispers") {
          rows = rows.slice(-24).reverse();
          const memberRows = await env.DB.prepare("SELECT user_id AS userId,name FROM room_members WHERE room_id=?").bind(roomId).all<{ userId: string; name: string }>();
          const roomMembers = memberRows.results || [];
          const guesses = await listRecords<any>(env, "room_whisper_guesses", roomId);
          rows = rows.map(message => {
            const messageGuesses = guesses.filter(g => g.messageId === message.id);
            const eligible = roomMembers.filter(m => m.userId !== message.authorId);
            const revealed = eligible.length === 0 || eligible.every(m => messageGuesses.some(g => g.guesserId === m.userId));
            const results = revealed ? roomMembers.map(m => ({ userId: m.userId, name: m.name, count: messageGuesses.filter(g => g.guessedAuthorId === m.userId).length })).filter(v => v.count > 0).sort((a, b) => b.count - a.count) : [];
            return { id: message.id, kind: message.kind, text: message.text, createdAt: message.createdAt, isMine: message.authorId === user.id, guessCount: messageGuesses.length, totalGuessers: eligible.length, myGuessTargetId: messageGuesses.find(g => g.guesserId === user.id)?.guessedAuthorId || null, authorName: revealed ? message.authorName : null, results };
          });
        }
        if (collection === "museum" || collection === "bonds") rows = rows.slice(-100).reverse();
        return json({ [collection === "sealed-letters" ? "letters" : collection === "museum" ? "memories" : collection === "whispers" ? "messages" : "bonds"]: rows });
      }
      if (method === "POST") {
        const input = await body(request), now = Date.now();
        if (collection === "bonds") {
          const targetId = String(input.targetId || ""), text = String(input.text || "").trim(), kind = String(input.kind || "");
          if (!targetId || targetId === user.id || !["quality", "memory", "thanks"].includes(kind) || text.length < 3 || text.length > 180) return json({ error: "bond_invalid" }, 400);
          const target = await env.DB.prepare("SELECT name FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, targetId).first<{ name: string }>();
          if (!target) return json({ error: "bond_target_not_member" }, 404);
          const existingBonds = await listRecords<any>(env, table, roomId);
          const pairBonds = existingBonds.filter(b => (b.fromUserId === user.id && b.toUserId === targetId) || (b.fromUserId === targetId && b.toUserId === user.id)).length;
          if (pairBonds >= 5) return json({ error: "bond_limit_reached", message: "Vous avez déjà 5 liens entre vous deux." }, 409);
          const record = { id: crypto.randomUUID(), roomId, fromUserId: user.id, fromName: me?.name || user.name, toUserId: targetId, toName: target.name, kind, text, createdAt: now };
          await saveRecord(env, table, record);
          return json({ bond: record }, 201);
        }
        if (collection === "sealed-letters") {
          const targetId = String(input.targetId || ""), text = String(input.text || "").trim();
          if (!targetId || targetId === user.id || text.length < 3 || text.length > 500) return json({ error: "letter_invalid" }, 400);
          const target = await env.DB.prepare("SELECT name FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, targetId).first<{ name: string }>();
          if (!target) return json({ error: "letter_target_not_member" }, 404);
          const letter = { id: crypto.randomUUID(), roomId, fromUserId: user.id, toUserId: targetId, toName: target.name, text, createdAt: now };
          await saveRecord(env, table, letter);
          return json({ ok: true }, 201);
        }
        if (collection === "museum") {
          const text = String(input.text || "").trim(), postId = String(input.postId || "");
          let record: any;
          if (postId) {
            const post = await getRecord<any>(env, "room_posts", postId);
            if (!post || post.roomId !== roomId) return json({ error: "museum_source_not_found" }, 404);
            // Une photo conservée garde sa référence (lot A2) : sans elle, le
            // musée ne pouvait afficher l'image que si la publication source
            // était encore dans la page chargée, et affichait sinon un texte
            // de repli trompeur (« Photo partagée… ») au lieu de la photo.
            const photoPath = String(post.answer || "").startsWith("PHOTO:") ? String(post.answer).slice(6) : undefined;
            record = { id: crypto.randomUUID(), roomId, userId: user.id, name: me?.name || user.name, kind: post.kind, title: post.prompt, text: post.answer, sourcePostId: post.id, ...(photoPath ? { photoPath } : {}), createdAt: now };
          } else {
            if (text.length < 3 || text.length > 500) return json({ error: "museum_note_invalid" }, 400);
            record = { id: crypto.randomUUID(), roomId, userId: user.id, name: me?.name || user.name, kind: "note", title: "Une note à garder", text, createdAt: now };
          }
          await saveRecord(env, table, record);
          return json({ memory: record }, 201);
        }
        if (collection === "whispers") {
          const kind = String(input.kind || ""), text = String(input.text || "").trim();
          if (!["compliment", "confession", "question"].includes(kind) || text.length < 3 || text.length > 260) return json({ error: "whisper_invalid" }, 400);
          const message = { id: crypto.randomUUID(), roomId, authorId: user.id, authorName: me?.name || user.name, kind, text, createdAt: now };
          await saveRecord(env, table, message);
          return json({ ok: true, id: message.id }, 201);
        }
      }
    }
    if (simpleDelete && method === "DELETE") {
      const memory = await getRecord<any>(env, "room_memories", simpleDelete[2]);
      if (!memory || memory.roomId !== roomId) return json({ error: "museum_memory_not_found" }, 404);
      if (memory.userId !== user.id) return json({ error: "museum_owner_only" }, 403);
      await removeRecord(env, "room_memories", memory.id);
      return json({ ok: true });
    }
  }
  // Paquet « Notre groupe » (lot G) : questions personnalisées écrites par les
  // membres du salon, stockées en base (table room_custom_questions). Le texte
  // est un modèle : les emplacements {prénom} sont remplis à l'exécution côté
  // client avec les pseudos des membres du salon — aucun prénom n'est stocké
  // en dur. Suppression par l'auteur de la question ou par le propriétaire
  // du salon (modération).
  const customQuestionsRoute = path.match(/^\/api\/rooms\/([^/]+)\/custom-questions(?:\/([^/]+))?$/);
  if (customQuestionsRoute) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent(customQuestionsRoute[1]);
    if (!await isRoomMember(env, roomId, user.id)) return json({ error: "room_access_denied" }, 403);
    await ensureCustomQuestionsMigration(env);
    const questionId = customQuestionsRoute[2] ? decodeURIComponent(customQuestionsRoute[2]) : null;
    if (method === "GET" && !questionId) {
      const rows = await env.DB.prepare("SELECT id, room_id AS roomId, author_id AS authorId, author_name AS authorName, text, created_at AS createdAt FROM room_custom_questions WHERE room_id = ? ORDER BY created_at").bind(roomId).all<{ id: string; roomId: string; authorId: string; authorName: string; text: string; createdAt: number }>();
      return json({ questions: rows.results || [] });
    }
    if (method === "POST" && !questionId) {
      const input = await body(request);
      const text = String(input.text || "").trim();
      if (text.length < 3 || text.length > 240) return json({ error: "custom_question_invalid" }, 400);
      const me = await env.DB.prepare("SELECT name FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, user.id).first<{ name: string }>();
      const question = { id: crypto.randomUUID(), roomId, authorId: user.id, authorName: me?.name || user.name, text, createdAt: Date.now() };
      await env.DB.prepare("INSERT INTO room_custom_questions (id, room_id, author_id, author_name, text, created_at) VALUES (?,?,?,?,?,?)").bind(question.id, roomId, question.authorId, question.authorName, question.text, question.createdAt).run();
      return json({ question }, 201);
    }
    if (method === "DELETE" && questionId) {
      const row = await env.DB.prepare("SELECT id, room_id AS roomId, author_id AS authorId FROM room_custom_questions WHERE id = ? AND room_id = ?").bind(questionId, roomId).first<{ id: string; roomId: string; authorId: string }>();
      if (!row) return json({ error: "custom_question_not_found" }, 404);
      const room = await env.DB.prepare("SELECT owner_id AS ownerId FROM rooms WHERE id = ?").bind(roomId).first<{ ownerId: string }>();
      if (row.authorId !== user.id && room?.ownerId !== user.id) return json({ error: "custom_question_delete_denied" }, 403);
      await env.DB.prepare("DELETE FROM room_custom_questions WHERE id = ?").bind(questionId).run();
      return json({ ok: true });
    }
  }
  // Personal secret missions and roles are persisted per user and room.
  const personalRoute = path.match(/^\/api\/rooms\/([^/]+)\/(secret-mission|secret-role)(?:\/complete)?$/);
  if (personalRoute) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent(personalRoute[1]), feature = personalRoute[2];
    if (!await isRoomMember(env, roomId, user.id)) return json({ error: "room_access_denied" }, 403);
    const table = feature === "secret-mission" ? "secret_missions" : "secret_roles", id = roomId + "_" + user.id;
    const isComplete = path.endsWith("/complete");
    if (method === "GET") {
      let record = await getRecord<any>(env, table, id);
      if (!record) {
        const missions = ["Fais sourire une personne du groupe sans lui dire que c’est ta mission.", "Trouve un point commun inattendu avec quelqu’un du groupe.", "Fais découvrir une chanson que tu aimes à une personne du salon.", "Amène naturellement quelqu’un à raconter un souvenir qui le fait rire."];
        const roles = [{ title: "LE CONFIDENT", text: "Découvre une passion ou un souvenir que quelqu’un partage rarement." }, { title: "LE PROVOCATEUR", text: "Lance un débat amusant sur un sujet inattendu." }, { title: "L’OBSERVATEUR", text: "Repère un détail positif chez trois personnes et fais-le leur remarquer." }];
        record = feature === "secret-mission" ? { id, roomId, userId: user.id, text: missions[Math.floor(Math.random() * missions.length)], completed: false, assignedAt: Date.now() } : { id, roomId, userId: user.id, ...roles[Math.floor(Math.random() * roles.length)], completed: false, assignedAt: Date.now() };
        await saveRecord(env, table, record);
      }
      return json(feature === "secret-mission" ? { mission: record } : { role: record });
    }
    if (method === "POST" && isComplete) {
      const record = await getRecord<any>(env, table, id);
      if (!record) return json({ error: "record_not_found" }, 404);
      const updated = { ...record, completed: true, completedAt: Date.now() };
      await saveRecord(env, table, updated);
      return json(feature === "secret-mission" ? { mission: updated } : { role: updated });
    }
  }
  // Duo missions: one shared round, one private assignment per member.
  const duoRoute = path.match(/^\/api\/rooms\/([^/]+)\/duo$/);
  if (duoRoute) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent(duoRoute[1]);
    if (!await isRoomMember(env, roomId, user.id)) return json({ error: "room_access_denied" }, 403);
    const rounds = await listRecords<any>(env, "duo_rounds", roomId);
    const round = rounds.sort((a, b) => b.createdAt - a.createdAt)[0] || null;
    const members = await env.DB.prepare("SELECT user_id AS userId,name FROM room_members WHERE room_id=? ORDER BY joined_at").bind(roomId).all<{ userId: string; name: string }>();
    const assignments = round ? await listRecords<any>(env, "duo_assignments", roomId) : [];
    const current = round ? assignments.filter(a => a.roundId === round.id) : [];
    if (method === "GET") {
      const own = current.find(a => a.userId === user.id) || null;
      const partner = own?.partnerId ? current.find(a => a.userId === own.partnerId) : null;
      return json({ round: round ? { id: round.id, createdAt: round.createdAt } : null, assignment: own, partnerCompleted: !own?.partnerId || !partner?.completed, roundComplete: current.length > 0 && current.every(a => a.completed), completedCount: current.filter(a => a.completed).length, totalMembers: current.length || members.results?.length || 0 });
    }
    if (method === "POST") {
      const input = await body(request);
      if (input.action === "complete") {
        const targetRound = String(input.roundId || "");
        const assignment = await getRecord<any>(env, "duo_assignments", targetRound + "_" + user.id);
        if (!assignment || assignment.roomId !== roomId) return json({ error: "duo_assignment_not_found" }, 404);
        const updated = { ...assignment, completed: true, completedAt: Date.now() };
        await saveRecord(env, "duo_assignments", updated);
        return json({ assignment: updated });
      }
      if (input.action !== "draw") return json({ error: "duo_action_invalid" }, 400);
      const list = members.results || [];
      if (list.length < 2) return json({ error: "duo_needs_two_members" }, 400);
      if (round && (!current.length || !current.every(a => a.completed))) return json({ error: "duo_round_still_active" }, 409);
      const next = { id: crypto.randomUUID(), roomId, createdAt: Date.now() };
      await saveRecord(env, "duo_rounds", next);
      const shuffled = list.slice().sort(() => Math.random() - .5);
      const deck = ["Trouvez trois points communs inattendus.", "Inventez une poignée de main secrète.", "Faites découvrir une chanson qui raconte quelque chose de vous.", "Racontez chacun un souvenir drôle.", "Trouvez un défi photo à réussir ensemble."];
      const solo = ["Repère une personne avec qui tu as un point commun inattendu.", "Choisis une chanson qui résume ton humeur.", "Trouve une question qui pourrait lancer une conversation mémorable."];
      for (let i = 0; i < shuffled.length; i += 2) {
        const first = shuffled[i], second = shuffled[i + 1];
        const mission = second ? deck[Math.floor(Math.random() * deck.length)] : solo[Math.floor(Math.random() * solo.length)];
        await saveRecord(env, "duo_assignments", { id: next.id + "_" + first.userId, roomId, roundId: next.id, userId: first.userId, partnerId: second?.userId || null, partnerName: second?.name || "MISSION SOLO", missionText: mission, completed: false, createdAt: Date.now() });
        if (second) await saveRecord(env, "duo_assignments", { id: next.id + "_" + second.userId, roomId, roundId: next.id, userId: second.userId, partnerId: first.userId, partnerName: first.name, missionText: mission, completed: false, createdAt: Date.now() });
      }
      const created = await getRecord<any>(env, "duo_assignments", next.id + "_" + user.id);
      return json({ round: next, assignment: created, partnerCompleted: false, roundComplete: false, completedCount: 0, totalMembers: list.length }, 201);
    }
  }
  // Whisper guesses reveal only after every other member has guessed.
  const whisperGuess = path.match(/^\/api\/rooms\/([^/]+)\/whispers\/([^/]+)\/guess$/);
  if (whisperGuess && method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent(whisperGuess[1]), messageId = decodeURIComponent(whisperGuess[2]);
    if (!await isRoomMember(env, roomId, user.id)) return json({ error: "room_access_denied" }, 403);
    const message = await getRecord<any>(env, "room_whispers", messageId);
    if (!message || message.roomId !== roomId) return json({ error: "whisper_not_found" }, 404);
    if (message.authorId === user.id) return json({ error: "cannot_guess_own_whisper" }, 400);
    const input = await body(request), guessedAuthorId = String(input.guessedAuthorId || "");
    if (guessedAuthorId === user.id || !await isRoomMember(env, roomId, guessedAuthorId)) return json({ error: "guess_target_invalid" }, 400);
    const id = messageId + "_" + user.id;
    if (await getRecord(env, "room_whisper_guesses", id)) return json({ error: "whisper_guess_already_cast" }, 409);
    const memberRows = await env.DB.prepare("SELECT user_id AS userId FROM room_members WHERE room_id=? AND user_id<>?").bind(roomId, message.authorId).all<{ userId: string }>();
    const guesses = await listRecords<any>(env, "room_whisper_guesses", roomId);
    if ((memberRows.results || []).every(m => guesses.some(g => g.messageId === messageId && g.guesserId === m.userId))) return json({ error: "whisper_already_revealed" }, 409);
    await saveRecord(env, "room_whisper_guesses", { id, roomId, messageId, guesserId: user.id, guessedAuthorId, createdAt: Date.now() });
    return json({ ok: true });
  }
  // Group vote round state and submissions.
  const voteBase = path.match(/^\/api\/rooms\/([^/]+)\/group-vote$/);
  const voteAction = path.match(/^\/api\/rooms\/([^/]+)\/group-vote\/([^/]+)\/(vote|predict|reveal)$/);
  if (voteBase || voteAction) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent((voteBase || voteAction as RegExpMatchArray)[1]);
    if (!await isRoomMember(env, roomId, user.id)) return json({ error: "room_access_denied" }, 403);
    const memberRows = await env.DB.prepare("SELECT user_id AS userId,name FROM room_members WHERE room_id=?").bind(roomId).all<{ userId: string; name: string }>();
    const members = memberRows.results || [];
    const rounds = await listRecords<any>(env, "group_vote_rounds", roomId);
    const round = rounds.sort((a, b) => b.createdAt - a.createdAt)[0] || null;
    const votes = round ? await listRecords<any>(env, "group_votes", roomId) : [];
    const predictions = round ? await listRecords<any>(env, "group_vote_predictions", roomId) : [];
    const rv = votes.filter(v => v.roundId === round?.id), rp = predictions.filter(v => v.roundId === round?.id);
    if (voteBase && method === "GET") {
      const participants = round?.participantIds || members.map(m => m.userId);
      const ownVote = rv.find(v => v.voterId === user.id), ownPrediction = rp.find(v => v.voterId === user.id);
      const totals = members.filter(m => participants.includes(m.userId)).map(m => ({ ...m, count: rv.filter(v => v.targetId === m.userId).length, predictedCount: rp.filter(v => v.predictedTargetId === m.userId).length }));
      const max = Math.max(0, ...totals.map(t => t.count)), winners = totals.filter(t => t.count === max && max > 0).map(t => t.userId);
      const results = round?.status === "revealed" ? totals.map(t => ({ ...t, correctPredictors: rp.filter(p => p.predictedTargetId === t.userId && winners.includes(t.userId)).map(p => members.find(m => m.userId === p.voterId)?.name || "Un membre") })).sort((a, b) => b.count - a.count) : [];
      return json({ round, voteCount: rv.length, predictionCount: rp.length, totalMembers: totals.length, participantIds: participants, isParticipant: participants.includes(user.id), myVoteTargetId: ownVote?.targetId || null, myPredictionTargetId: ownPrediction?.predictedTargetId || null, correctPredictionCount: round?.status === "revealed" ? rp.filter(p => winners.includes(p.predictedTargetId)).length : 0, results });
    }
    if (voteBase && method === "POST") {
      const input = await body(request), prompt = String(input.prompt || "").trim().slice(0, 240);
      if (!prompt) return json({ error: "group_vote_prompt_required" }, 400);
      if (members.length < 2) return json({ error: "group_vote_needs_two_members" }, 400);
      if (round?.status === "open") return json({ round });
      const next = { id: crypto.randomUUID(), roomId, prompt, createdBy: user.id, participantIds: members.map(m => m.userId), status: "open", createdAt: Date.now() };
      await saveRecord(env, "group_vote_rounds", next);
      return json({ round: next }, 201);
    }
    if (voteAction && method === "POST") {
      if (!round || round.id !== decodeURIComponent(voteAction[2])) return json({ error: "group_vote_not_found" }, 404);
      if (round.status !== "open") return json({ error: "group_vote_closed" }, 409);
      const action = voteAction[3], input = await body(request), id = round.id + "_" + user.id;
      if (action === "reveal") {
        const participants = round.participantIds || members.map(m => m.userId);
        if (participants.some((pid: string) => !rv.some(v => v.voterId === pid)) || participants.some((pid: string) => !rp.some(p => p.voterId === pid))) return json({ error: "group_vote_waiting_for_everyone" }, 409);
        await saveRecord(env, "group_vote_rounds", { ...round, status: "revealed", revealedAt: Date.now() });
        return json({ ok: true });
      }
      if (!(round.participantIds || members.map(m => m.userId)).includes(user.id)) return json({ error: "group_vote_not_a_participant" }, 403);
      const target = String(action === "vote" ? input.targetId : input.predictedTargetId || "");
      if (!members.some(m => m.userId === target)) return json({ error: "group_vote_target_invalid" }, 400);
      if (action === "predict" && !rv.some(v => v.voterId === user.id)) return json({ error: "group_vote_required_before_prediction" }, 409);
      const table = action === "vote" ? "group_votes" : "group_vote_predictions";
      if (await getRecord(env, table, id)) return json({ error: "group_vote_already_cast" }, 409);
      await saveRecord(env, table, action === "vote" ? { id, roomId, roundId: round.id, voterId: user.id, targetId: target, createdAt: Date.now() } : { id, roomId, roundId: round.id, voterId: user.id, predictedTargetId: target, createdAt: Date.now() });
      return json({ ok: true });
    }
  }
  // Photos partagées : stockage gratuit dans la base D1 existante (base64).
  // Aucun service payant, aucun bucket R2 : les données sont lues depuis D1.
  const photoUpload = path.match(/^\/api\/rooms\/([^/]+)\/photos$/);
  const photoUrl = path.match(/^\/api\/rooms\/([^/]+)\/photo-url$/);
  if ((photoUpload && method === "POST") || (photoUrl && method === "GET")) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "authentication_required" }, 401);
    const roomId = decodeURIComponent((photoUpload || photoUrl as RegExpMatchArray)[1]);
    if (!await isRoomMember(env, roomId, user.id)) return json({ error: "room_access_denied" }, 403);
    // Les photos partagées sont stockées dans D1 : aucun bucket n'est requis.
    if (photoUpload && method === "POST") {
      const input = await body(request);
      const contentType = String(input.contentType || "");
      if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) return json({ error: "image_type_not_allowed" }, 400);
      const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(input.data || ""));
      if (!match || match[1] !== contentType) return json({ error: "invalid_image_data" }, 400);
      const encoded = match[2];
      if (encoded.length > 200000) return json({ error: "image_too_large_max_150kb" }, 413);
      // La photo partagée est stockée telle quelle en base64 dans D1.
      // Limite : ~150 Ko en base64 (JPEG 900 px, qualité 0,75 côté client).
      // (aucune conversion binaire : la photo reste en base64 dans D1)
      // D1 : une ligne par photo, liée à la publication par son identifiant.
      const postId = crypto.randomUUID();      const objectKey = "PHOTO:" + postId;      await saveRecord(env, "room_photos", { id: postId, roomId, postId, contentType, data: encoded, createdAt: Date.now() });
      const member = await env.DB.prepare("SELECT name FROM room_members WHERE room_id=? AND user_id=?").bind(roomId, user.id).first<{ name: string }>();
      const post = { id: postId, roomId, userId: user.id, name: member?.name || user.name, kind: "photo", prompt: String(input.prompt || "Défi photo").trim().slice(0, 240), answer: objectKey, createdAt: Date.now() };
      try {
        await saveRecord(env, "room_posts", post);
      } catch {
        await removeRecord(env, "room_photos", postId);
        return json({ error: "photo_post_failed" }, 500);
      }
      return json({ post, photoUrl: "data:" + contentType + ";base64," + encoded }, 201);
    }
    if (photoUrl && method === "GET") {
      const url = new URL(request.url);
      const key = url.searchParams.get("path") || "";
      if (key && !key.startsWith("rooms/")) {       const shared = await getRecord<any>(env, "room_photos", key);       if (!shared || shared.roomId !== roomId) return json({ error: "photo_not_found" }, 404);       return json({ url: "data:" + (shared.contentType || "image/jpeg") + ";base64," + shared.data });     }     if (!key.startsWith("rooms/" + roomId + "/photos/") || key.includes("..")) return json({ error: "photo_access_denied" }, 403);
      if (!env.PHOTOS) return json({ error: "photo_not_found" }, 404);    const object = await env.PHOTOS.get(key);
      if (!object) return json({ error: "photo_not_found" }, 404);
      const contentType = object.httpMetadata?.contentType || "application/octet-stream";
      if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) return json({ error: "photo_type_invalid" }, 415);
      const bytes = new Uint8Array(await object.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return json({ url: "data:" + contentType + ";base64," + btoa(binary) });
    }
  }
  return null;
}
