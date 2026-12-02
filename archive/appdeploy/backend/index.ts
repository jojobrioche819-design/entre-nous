import {
  router,
  json,
  error,
  db,
  storage,
  requireAuth,
  invites,
  isInviteError,
} from '@appdeploy/sdk';
import {
  notifySubscribers,
  addSubscription,
  removeSubscriptions,
} from './realtime-subscribers';

type RoomRecord = {
  id: string;
  title: string;
  ownerId: string;
  createdAt: number;
};
type MemberRecord = {
  id: string;
  roomId: string;
  userId: string;
  name: string;
  joinedAt: number;
};
type PostRecord = {
  id: string;
  roomId: string;
  userId: string;
  name: string;
  kind: string;
  prompt: string;
  answer: string;
  targetId?: string;
  createdAt: number;
};
type PostReactionRecord = {
  id: string;
  roomId: string;
  postId: string;
  userId: string;
  name: string;
  emoji: string;
  createdAt: number;
};
type PostCommentRecord = {
  id: string;
  roomId: string;
  postId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: number;
};
type MuseumMemoryRecord = { id: string; roomId: string; userId: string; name: string; kind: string; title: string; text: string; sourcePostId?: string; photoPath?: string; createdAt: number };
type BondRecord = {
  id: string;
  roomId: string;
  fromUserId: string;
  fromName: string;
  toUserId: string;
  toName: string;
  kind: 'quality' | 'memory' | 'thanks';
  text: string;
  createdAt: number;
};
type SealedLetterRecord = {
  id: string;
  roomId: string;
  fromUserId: string;
  toUserId: string;
  toName: string;
  text: string;
  createdAt: number;
};
type SecretMissionRecord = {
  id: string;
  roomId: string;
  userId: string;
  text: string;
  completed: boolean;
  assignedAt: number;
  completedAt?: number;
};
type GroupVoteRoundRecord = {
  id: string;
  roomId: string;
  prompt: string;
  createdBy: string;
  participantIds?: string[];
  status: 'open' | 'revealed';
  createdAt: number;
  revealedAt?: number;
};
type GroupVoteRecord = {
  id: string;
  roomId: string;
  roundId: string;
  voterId: string;
  targetId: string;
  createdAt: number;
};
type GroupVotePredictionRecord = {
  id: string;
  roomId: string;
  roundId: string;
  voterId: string;
  predictedTargetId: string;
  createdAt: number;
};
type SecretRoleRecord = {
  id: string;
  roomId: string;
  userId: string;
  title: string;
  text: string;
  completed: boolean;
  assignedAt: number;
  completedAt?: number;
};
type WhisperRecord = { id: string; roomId: string; authorId: string; authorName: string; kind: 'compliment' | 'confession' | 'question'; text: string; createdAt: number };
type WhisperGuessRecord = { id: string; roomId: string; messageId: string; guesserId: string; guessedAuthorId: string; createdAt: number };
type DuoRoundRecord = { id: string; roomId: string; createdAt: number };
type DuoAssignmentRecord = { id: string; roomId: string; roundId: string; userId: string; partnerId: string | null; partnerName: string; missionText: string; completed: boolean; createdAt: number; completedAt?: number };


const duoMissionDeck = [
  'Trouvez trois points communs inattendus.',
  'Inventez une poignée de main secrète et faites-la adopter au groupe.',
  'Faites découvrir à l’autre une chanson qui raconte quelque chose de vous.',
  'Imaginez le titre et la pochette de l’album qui raconterait votre duo.',
  'Racontez chacun un souvenir drôle que l’autre ne connaît pas.',
  'Faites deviner au groupe une chose que vous avez tous les deux en commun.',
  'Trouvez un défi photo que vous pouvez réussir ensemble sans pression.',
  'Écrivez chacun une question que vous n’avez jamais osé poser à l’autre.'
];
const soloDuoMissionDeck = [
  'Repère une personne avec qui tu as un point commun inattendu.',
  'Choisis une chanson qui résume ton humeur et explique ton choix.',
  'Trouve une question qui pourrait lancer une conversation mémorable.',
  'Fais un compliment précis à quelqu’un, sans attendre de retour.'
];

const secretRoleDeck = [
  { title: 'LE PROVOCATEUR', text: 'Lance un débat amusant sur un sujet inattendu et fais parler au moins trois personnes.' },
  { title: 'LE CONFIDENT', text: 'Découvre une passion ou un souvenir que quelqu’un partage rarement.' },
  { title: 'LE CAMÉLÉON', text: 'Fais adopter au groupe une petite idée de ton choix, sans annoncer que c’est ton objectif.' },
  { title: 'LE COMÉDIEN', text: 'Déclenche deux vrais fous rires pendant la soirée.' },
  { title: 'LE PSYCHOLOGUE', text: 'Devine l’humeur d’une personne et demande-lui si tu as vu juste.' },
  { title: 'LE DIPLOMATE', text: 'Trouve un point d’accord entre deux personnes qui ne sont pas du même avis.' },
  { title: 'LE METTEUR EN SCÈNE', text: 'Organise un mini-moment collectif qui mérite une photo souvenir.' },
  { title: 'L’OBSERVATEUR', text: 'Repère un détail positif chez trois personnes et fais-le leur remarquer.' }
];

const secretMissionDeck = [
  'Fais sourire une personne du groupe sans lui dire que c’est ta mission.',
  'Amène naturellement quelqu’un à raconter un souvenir qui le fait rire.',
  'Glisse un compliment sincère dans la conversation, sans en faire tout un événement.',
  'Réussis à faire prononcer le mot « hasard » à quelqu’un.',
  'Fais découvrir une chanson que tu aimes à une personne du salon.',
  'Trouve un point commun inattendu avec quelqu’un du groupe.',
  'Fais raconter à quelqu’un une petite victoire dont il est fier.',
  'Obtiens un fou rire collectif, même bref.',
  'Demande à une personne quel endroit elle aimerait absolument visiter.',
  'Fais parler quelqu’un d’une passion qu’il partage rarement.',
  'Lance une mini danse de trois secondes sans expliquer pourquoi.',
  'Fais deviner ton humeur avec trois mots, sans la nommer directement.',
  'Amène le groupe à inventer un surnom drôle et bienveillant pour un objet présent.',
  'Demande à quelqu’un quel talent inutile il aimerait maîtriser.',
  'Fais raconter à une personne une rencontre qui l’a marqué positivement.',
  'Réussis à faire trinquer le groupe à quelque chose de complètement banal.',
  'Fais choisir à quelqu’un une musique qui résume sa semaine.',
  'Découvre une chose que tu ignores encore sur une personne que tu connais déjà.'
];

function memberKey(roomId: string, userId: string) {  return roomId + '_' + userId;
}

async function getMember(roomId: string, userId: string) {
  const [member] = await db.get<MemberRecord>('room_members', [
    memberKey(roomId, userId),
  ]);
  return member;
}

async function addMember(roomId: string, userId: string, name: string) {
  const key = memberKey(roomId, userId);
  const existing = await getMember(roomId, userId);
  if (existing) return existing;
  const member: MemberRecord = {
    id: key,
    roomId,
    userId,
    name: name.slice(0, 24) || 'Un ami',
    joinedAt: Date.now(),
  };
  const [created] = await db.tx.add('room_members', [member]);
  if (!created) {
    const raced = await getMember(roomId, userId);
    if (raced) return raced;
    throw new Error('Impossible de créer la participation.');
  }
  return member;
}

async function ensureMember(roomId: string, userId: string) {
  const member = await getMember(roomId, userId);
  if (!member) return null;
  return member;
}

export const handler = router({
  'GET /api/_healthcheck': [async () => json({ message: 'Success' })],

  'GET /api/rooms': [
    requireAuth(),
    async ctx => {
      const page = await db.list<MemberRecord>('room_members', { limit: 1000 });
      const memberships = page.items.filter(
        item => item.userId === ctx.user!.userId
      );
      const ids = memberships.map(item => item.roomId);
      if (ids.length === 0) return json({ rooms: [] });
      const records = await db.get<RoomRecord>('rooms', ids);
      const rooms = records.filter((room): room is RoomRecord => Boolean(room));
      const memberCounts = new Map<string, number>();
      for (const item of page.items) {
        if (ids.includes(item.roomId)) memberCounts.set(item.roomId, (memberCounts.get(item.roomId) || 0) + 1);
      }
      const postPage = await db.list<PostRecord>('room_posts', { limit: 1000 });
      const interactionCounts = new Map<string, number>();
      for (const post of postPage.items) {
        if (ids.includes(post.roomId)) interactionCounts.set(post.roomId, (interactionCounts.get(post.roomId) || 0) + 1);
      }
      return json({ rooms: rooms.map(room => ({ ...room, memberCount: memberCounts.get(room.id) || 1, interactionCount: interactionCounts.get(room.id) || 0 })) });
    },
  ],

  'POST /api/rooms': [
    requireAuth(),
    async ctx => {
      const body = (ctx.body || {}) as { title?: string; displayName?: string };
      const title = (body.title || '').trim().slice(0, 40);
      if (!title) return error('room_title_required', 400);
      const roomId = crypto.randomUUID();
      const room: RoomRecord = {
        id: roomId,
        title,
        ownerId: ctx.user!.userId,
        createdAt: Date.now(),
      };
      const [created] = await db.tx.add('rooms', [room]);
      if (!created) return error('room_create_failed', 500);
      await addMember(
        roomId,
        ctx.user!.userId,
        (body.displayName || ctx.user!.name || 'Hôte').trim()
      );
      try {
        const invite = await invites.create({
          resourceType: 'entre_nous_room',
          authMode: 'required',
          actor: ctx.user!,
          context: { roomId },
        });
        return json({ room, inviteCode: invite.code }, 201);
      } catch (err) {
        if (isInviteError(err)) return error(err.code, 400);
        throw err;
      }
    },
  ],

  'GET /api/rooms/:id': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      const [room] = await db.get<RoomRecord>('rooms', [roomId]);
      if (!room) return error('room_not_found', 404);
      const memberPage = await db.list<MemberRecord>('room_members', {
        limit: 1000,
      });
      const members = memberPage.items
        .filter(item => item.roomId === roomId)
        .map(item => ({
          userId: item.userId,
          name: item.name,
          joinedAt: item.joinedAt,
        }));
      const postPage = await db.list<PostRecord>('room_posts', { limit: 100 });
      const posts = postPage.items
        .filter(item => item.roomId === roomId)
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-60)
        .map(item => ({
          id: item.id,
          roomId: item.roomId,
          userId: item.userId,
          name: item.name,
          kind: item.kind,
          prompt: item.prompt,
          answer: item.answer,
          targetId: item.targetId,
          createdAt: item.createdAt,
        }));
      const reactionPage = await db.list<PostReactionRecord>('room_post_reactions', { limit: 1000 });
      const postIds = new Set(posts.map(post => post.id));
      const reactions = reactionPage.items
        .filter(item => item.roomId === roomId && postIds.has(item.postId))
        .map(item => ({ id: item.id, postId: item.postId, userId: item.userId, name: item.name, emoji: item.emoji, createdAt: item.createdAt }));
      const commentPage = await db.list<PostCommentRecord>('room_post_comments', { limit: 1000 });
      const commentsByPost: Record<string, PostCommentRecord[]> = {};
      commentPage.items.filter(item => item.roomId === roomId && postIds.has(item.postId)).sort((a, b) => a.createdAt - b.createdAt).forEach(comment => {
        if (!commentsByPost[comment.postId]) commentsByPost[comment.postId] = [];
        commentsByPost[comment.postId].push(comment);
      });
      const comments = Object.keys(commentsByPost).flatMap(postId => commentsByPost[postId].slice(-12).map(comment => ({
        id: comment.id, postId: comment.postId, userId: comment.userId, name: comment.name, text: comment.text, createdAt: comment.createdAt,
      })));
      return json({ room, members, posts, reactions, comments });
    },
  ],

  'POST /api/rooms/:id/leave': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      await db.tx.delete('room_members', [memberKey(roomId, ctx.user!.userId)]);
      await removeSubscriptions('room', roomId, ctx.user!.userId);
      return json({ ok: true });
    },
  ],

  'POST /api/rooms/:id/invite': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      try {
        const invite = await invites.create({
          resourceType: 'entre_nous_room',
          authMode: 'required',
          actor: ctx.user!,
          context: { roomId },
        });
        return json({ code: invite.code });
      } catch (err) {
        if (isInviteError(err)) return error(err.code, 400);
        throw err;
      }    },
  ],

  'GET /api/invites/:code': [
    async ctx => {
      try {
        const resolved = await invites.resolve({ code: ctx.params.code });
        return json(resolved);
      } catch (err) {
        if (isInviteError(err)) return error(err.code, 400);
        throw err;
      }
    },
  ],

  'POST /api/invites/:code/join': [
    requireAuth(),
    async ctx => {
      const body = (ctx.body || {}) as { displayName?: string };
      try {
        const joined = await invites.join({
          code: ctx.params.code,
          actor: ctx.user!,
        });
        const roomId = String(joined.context?.roomId || '');
        if (!roomId) return error('invite_room_missing', 400);
        const [room] = await db.get<RoomRecord>('rooms', [roomId]);
        if (!room) return error('room_not_found', 404);
        await addMember(
          roomId,
          ctx.user!.userId,
          (body.displayName || ctx.user!.name || 'Un ami').trim()
        );
        await notifySubscribers('room', roomId, { type: 'member' });
        return json({ roomId });
      } catch (err) {
        if (isInviteError(err)) return error(err.code, 400);
        throw err;
      }
    },
  ],

  'GET /api/rooms/:id/duo': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      if (!await ensureMember(roomId, userId)) return error('room_access_denied', 403);
      const membersPage = await db.list<MemberRecord>('room_members', { limit: 1000 });
      const members = membersPage.items.filter(item => item.roomId === roomId);
      const roundsPage = await db.list<DuoRoundRecord>('duo_rounds', { limit: 1000 });
      const round = roundsPage.items.filter(item => item.roomId === roomId).sort((a, b) => b.createdAt - a.createdAt)[0] || null;
      if (!round) return json({ round: null, assignment: null, partnerCompleted: false, roundComplete: false, completedCount: 0, totalMembers: members.length });
      const page = await db.list<DuoAssignmentRecord>('duo_assignments', { limit: 1000 });
      const assignments = page.items.filter(item => item.roomId === roomId && item.roundId === round.id);
      const own = assignments.find(item => item.userId === userId) || null;
      const partner = own?.partnerId ? assignments.find(item => item.userId === own.partnerId) : null;
      return json({
        round: { id: round.id, createdAt: round.createdAt }, assignment: own,
        partnerCompleted: !own?.partnerId || !!partner?.completed,
        roundComplete: assignments.length > 0 && assignments.every(item => item.completed),
        completedCount: assignments.filter(item => item.completed).length, totalMembers: assignments.length,
      });
    },
  ],
  'POST /api/rooms/:id/duo': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      if (!await ensureMember(roomId, userId)) return error('room_access_denied', 403);
      const body = (ctx.body || {}) as { action?: string; roundId?: string };
      if (body.action === 'complete') {
        const assignmentId = (body.roundId || '') + '_' + userId;
        const [assignment] = await db.get<DuoAssignmentRecord>('duo_assignments', [assignmentId], { consistent: true });
        if (!assignment || assignment.roomId !== roomId || assignment.userId !== userId) return error('duo_assignment_not_found', 404);
        if (assignment.completed) return json({ assignment });
        const completedAt = Date.now();
        const [updated] = await db.tx.update('duo_assignments', [{ id: assignmentId, record: { completed: true, completedAt }, if: { roomId, userId, completed: false } }], { patch: true });
        if (!updated) return error('duo_assignment_update_failed', 409);
        await notifySubscribers('room', roomId, { type: 'duo' });
        return json({ assignment: { ...assignment, completed: true, completedAt } });
      }
      if (body.action !== 'draw') return error('duo_action_invalid', 400);
      const membersPage = await db.list<MemberRecord>('room_members', { limit: 1000 });
      const members = membersPage.items.filter(item => item.roomId === roomId);
      if (members.length < 2) return error('duo_needs_two_members', 400);
      const roundsPage = await db.list<DuoRoundRecord>('duo_rounds', { limit: 1000 });
      const previous = roundsPage.items.filter(item => item.roomId === roomId).sort((a, b) => b.createdAt - a.createdAt)[0];
      if (previous) {
        const page = await db.list<DuoAssignmentRecord>('duo_assignments', { limit: 1000 });
        const old = page.items.filter(item => item.roomId === roomId && item.roundId === previous.id);
        if (!old.length || !old.every(entry => entry.completed)) return error('duo_round_still_active', 409);
      }
      const round: DuoRoundRecord = { id: crypto.randomUUID(), roomId, createdAt: Date.now() };
      const [created] = await db.tx.add('duo_rounds', [round]);
      if (!created) return error('duo_round_create_failed', 500);
      const shuffled = members.slice().sort(() => Math.random() - 0.5);
      const assignments: DuoAssignmentRecord[] = [];
      let index = 0;
      while (index < shuffled.length) {
        const first = shuffled[index];
        const second = shuffled[index + 1];
        if (second) {
          const missionText = duoMissionDeck[Math.floor(Math.random() * duoMissionDeck.length)];
          assignments.push({ id: round.id + '_' + first.userId, roomId, roundId: round.id, userId: first.userId, partnerId: second.userId, partnerName: second.name, missionText, completed: false, createdAt: Date.now() });
          assignments.push({ id: round.id + '_' + second.userId, roomId, roundId: round.id, userId: second.userId, partnerId: first.userId, partnerName: first.name, missionText, completed: false, createdAt: Date.now() });
          index += 2;
        } else {
          assignments.push({ id: round.id + '_' + first.userId, roomId, roundId: round.id, userId: first.userId, partnerId: null, partnerName: 'MISSION SOLO', missionText: soloDuoMissionDeck[Math.floor(Math.random() * soloDuoMissionDeck.length)], completed: false, createdAt: Date.now() });
          index++;
        }
      }
      const [firstAssignment] = await db.tx.add('duo_assignments', assignments);
      if (!firstAssignment) return error('duo_assignments_create_failed', 500);
      await notifySubscribers('room', roomId, { type: 'duo' });
      return json({ round: { id: round.id, createdAt: round.createdAt }, assignment: assignments.find(item => item.userId === userId) || null, partnerCompleted: false, roundComplete: false, completedCount: 0, totalMembers: members.length }, 201);
    },
  ],

  'GET /api/rooms/:id/secret-mission': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const missionId = roomId + '_' + userId;
      const [existing] = await db.get<SecretMissionRecord>('secret_missions', [missionId], { consistent: true });
      if (existing) return json({ mission: existing });
      const text = secretMissionDeck[Math.floor(Math.random() * secretMissionDeck.length)];
      const mission: SecretMissionRecord = {
        id: missionId,
        roomId,
        userId,
        text,
        completed: false,
        assignedAt: Date.now(),
      };
      const [created] = await db.tx.add('secret_missions', [mission]);
      if (created) return json({ mission }, 201);
      const [raced] = await db.get<SecretMissionRecord>('secret_missions', [missionId], { consistent: true });
      if (!raced) return error('secret_mission_unavailable', 503);
      return json({ mission: raced });
    },
  ],

  'POST /api/rooms/:id/secret-mission/complete': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const missionId = roomId + '_' + userId;
      const [mission] = await db.get<SecretMissionRecord>('secret_missions', [missionId], { consistent: true });
      if (!mission || mission.userId !== userId || mission.roomId !== roomId)
        return error('secret_mission_not_found', 404);
      if (mission.completed) return json({ mission });
      const completedAt = Date.now();
      const [updated] = await db.tx.update('secret_missions', [{
        id: missionId,
        record: { completed: true, completedAt },
        if: { userId, roomId, completed: false },
      }], { patch: true });
      if (!updated) {
        const [latest] = await db.get<SecretMissionRecord>('secret_missions', [missionId], { consistent: true });
        if (!latest || latest.userId !== userId) return error('secret_mission_not_found', 404);
        return json({ mission: latest });
      }
      return json({ mission: { ...mission, completed: true, completedAt } });
    },
  ],

  'GET /api/rooms/:id/group-vote': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);      if (!member) return error('room_access_denied', 403);
      const memberPage = await db.list<MemberRecord>('room_members', { limit: 1000 });
      const currentMembers = memberPage.items.filter(item => item.roomId === roomId);
      const roundPage = await db.list<GroupVoteRoundRecord>('group_vote_rounds', { limit: 1000 });
      const round = roundPage.items.filter(item => item.roomId === roomId)
        .sort((a, b) => b.createdAt - a.createdAt)[0] || null;
      if (!round) return json({ round: null, voteCount: 0, totalMembers: currentMembers.length, participantIds: currentMembers.map(item => item.userId), isParticipant: true, myVoteTargetId: null, results: [] });
      const participantIds = round.participantIds || currentMembers.map(item => item.userId);
      const members = currentMembers.filter(item => participantIds.includes(item.userId));
      const votePage = await db.list<GroupVoteRecord>('group_votes', { limit: 1000 });
      const votes = votePage.items.filter(item => item.roomId === roomId && item.roundId === round.id && participantIds.includes(item.voterId));
      const predictionPage = await db.list<GroupVotePredictionRecord>('group_vote_predictions', { limit: 1000 });
      const predictions = predictionPage.items.filter(item => item.roomId === roomId && item.roundId === round.id && participantIds.includes(item.voterId));
      const ownVote = votes.find(item => item.voterId === userId);
      const ownPrediction = predictions.find(item => item.voterId === userId);
      const winningCount = Math.max(0, ...members.map(item => votes.filter(vote => vote.targetId === item.userId).length));
      const winners = members.filter(item => votes.filter(vote => vote.targetId === item.userId).length === winningCount && winningCount > 0).map(item => item.userId);
      const results = round.status === 'revealed' ? members.map(item => ({
        userId: item.userId,
        name: item.name,
        count: votes.filter(vote => vote.targetId === item.userId).length,
        predictedCount: predictions.filter(prediction => prediction.predictedTargetId === item.userId).length,
        correctPredictors: predictions.filter(prediction => prediction.predictedTargetId === item.userId && winners.includes(item.userId)).map(prediction => members.find(memberItem => memberItem.userId === prediction.voterId)?.name || 'Un membre'),
      })).sort((a, b) => b.count - a.count) : [];
      const correctPredictionCount = round.status === 'revealed' ? predictions.filter(prediction => winners.includes(prediction.predictedTargetId)).length : 0;
      return json({ round, voteCount: votes.length, predictionCount: predictions.length, totalMembers: members.length, participantIds, isParticipant: participantIds.includes(userId), myVoteTargetId: ownVote?.targetId || null, myPredictionTargetId: ownPrediction?.predictedTargetId || null, correctPredictionCount, results });
    },
  ],

  'POST /api/rooms/:id/group-vote': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const body = (ctx.body || {}) as { prompt?: string };
      const prompt = (body.prompt || '').trim().slice(0, 240);
      if (!prompt) return error('group_vote_prompt_required', 400);
      const memberPage = await db.list<MemberRecord>('room_members', { limit: 1000 });
      if (memberPage.items.filter(item => item.roomId === roomId).length < 2)
        return error('group_vote_needs_two_members', 400);
      const roundPage = await db.list<GroupVoteRoundRecord>('group_vote_rounds', { limit: 1000 });
      const active = roundPage.items.filter(item => item.roomId === roomId && item.status === 'open')
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (active) return json({ round: active });
      const currentRoundId = roomId + '_current';
      const [currentRound] = await db.get<GroupVoteRoundRecord>('group_vote_rounds', [currentRoundId], { consistent: true });
      if (currentRound?.status === 'open') return json({ round: currentRound });
      const round: GroupVoteRoundRecord = {
        id: currentRoundId, roomId, prompt, createdBy: userId,
        participantIds: memberPage.items.filter(item => item.roomId === roomId).map(item => item.userId),
        status: 'open', createdAt: Date.now(),
      };
      let created = false;
      if (currentRound) {
        const [updated] = await db.tx.update('group_vote_rounds', [{
          id: currentRoundId,
          record: round,
          if: { roomId, status: 'revealed' },
        }], { patch: false });
        created = Boolean(updated);
      } else {
        const [inserted] = await db.tx.add('group_vote_rounds', [round]);
        created = Boolean(inserted);
      }
      if (!created) {
        const [racedRound] = await db.get<GroupVoteRoundRecord>('group_vote_rounds', [currentRoundId], { consistent: true });
        if (racedRound?.status === 'open') return json({ round: racedRound });
        return error('group_vote_create_failed', 409);
      }
      await notifySubscribers('room', roomId, { type: 'group_vote' });
      return json({ round }, 201);
    },
  ],

  'POST /api/rooms/:id/group-vote/:roundId/vote': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const [round] = await db.get<GroupVoteRoundRecord>('group_vote_rounds', [ctx.params.roundId]);
      if (!round || round.roomId !== roomId) return error('group_vote_not_found', 404);
      if (round.status !== 'open') return error('group_vote_closed', 409);
      const memberPage = await db.list<MemberRecord>('room_members', { limit: 1000 });
      const participantIds = round.participantIds || memberPage.items.filter(item => item.roomId === roomId).map(item => item.userId);
      if (!participantIds.includes(userId)) return error('group_vote_not_a_participant', 403);
      const body = (ctx.body || {}) as { targetId?: string };
      const targetId = (body.targetId || '').trim();
      const target = await getMember(roomId, targetId);
      if (!target || !participantIds.includes(targetId)) return error('group_vote_target_invalid', 400);
      const voteId = round.id + '_' + userId;
      const [existing] = await db.get<GroupVoteRecord>('group_votes', [voteId]);
      if (existing) return error('group_vote_already_cast', 409);
      const vote: GroupVoteRecord = { id: voteId, roomId, roundId: round.id, voterId: userId, targetId, createdAt: Date.now() };
      const [created] = await db.tx.add('group_votes', [vote]);
      if (!created) return error('group_vote_already_cast', 409);
      await notifySubscribers('room', roomId, { type: 'group_vote' });
      return json({ ok: true });
    },
  ],

  'POST /api/rooms/:id/group-vote/:roundId/predict': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const [round] = await db.get<GroupVoteRoundRecord>('group_vote_rounds', [ctx.params.roundId]);
      if (!round || round.roomId !== roomId) return error('group_vote_not_found', 404);
      if (round.status !== 'open') return error('group_vote_closed', 409);
      const memberPage = await db.list<MemberRecord>('room_members', { limit: 1000 });
      const participantIds = round.participantIds || memberPage.items.filter(item => item.roomId === roomId).map(item => item.userId);
      if (!participantIds.includes(userId)) return error('group_vote_not_a_participant', 403);
      const body = (ctx.body || {}) as { predictedTargetId?: string };
      const predictedTargetId = (body.predictedTargetId || '').trim();
      const target = await getMember(roomId, predictedTargetId);
      if (!target || !participantIds.includes(predictedTargetId)) return error('group_vote_prediction_target_invalid', 400);
      const voteId = round.id + '_' + userId;
      const [ownVote] = await db.get<GroupVoteRecord>('group_votes', [voteId]);
      if (!ownVote) return error('group_vote_required_before_prediction', 409);
      const predictionId = round.id + '_' + userId;
      const [existing] = await db.get<GroupVotePredictionRecord>('group_vote_predictions', [predictionId]);
      if (existing) return error('group_vote_prediction_already_cast', 409);
      const prediction: GroupVotePredictionRecord = { id: predictionId, roomId, roundId: round.id, voterId: userId, predictedTargetId, createdAt: Date.now() };
      const [created] = await db.tx.add('group_vote_predictions', [prediction]);
      if (!created) return error('group_vote_prediction_already_cast', 409);
      await notifySubscribers('room', roomId, { type: 'group_vote' });
      return json({ ok: true });
    },
  ],

  'POST /api/rooms/:id/group-vote/:roundId/reveal': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const [round] = await db.get<GroupVoteRoundRecord>('group_vote_rounds', [ctx.params.roundId]);
      if (!round || round.roomId !== roomId) return error('group_vote_not_found', 404);
      if (round.status === 'revealed') return json({ ok: true });
      const memberPage = await db.list<MemberRecord>('room_members', { limit: 1000 });
      const currentMembers = memberPage.items.filter(item => item.roomId === roomId);
      const participantIds = round.participantIds || currentMembers.map(item => item.userId);
      if (!participantIds.includes(userId)) return error('group_vote_not_a_participant', 403);
      const members = currentMembers.filter(item => participantIds.includes(item.userId));
      const votePage = await db.list<GroupVoteRecord>('group_votes', { limit: 1000 });
      const votes = votePage.items.filter(item => item.roomId === roomId && item.roundId === round.id);
      const predictionPage = await db.list<GroupVotePredictionRecord>('group_vote_predictions', { limit: 1000 });
      const predictions = predictionPage.items.filter(item => item.roomId === roomId && item.roundId === round.id);
      if (members.length < 2 || members.some(item => !votes.some(vote => vote.voterId === item.userId)) || members.some(item => !predictions.some(prediction => prediction.voterId === item.userId)))
        return error('group_vote_waiting_for_everyone', 409);
      const revealedAt = Date.now();
      const [updated] = await db.tx.update('group_vote_rounds', [{
        id: round.id,
        record: { status: 'revealed', revealedAt },
        if: { roomId, status: 'open' },
      }], { patch: true });
      if (!updated) return error('group_vote_reveal_failed', 409);
      await notifySubscribers('room', roomId, { type: 'group_vote' });
      return json({ ok: true });
    },
  ],

  'GET /api/rooms/:id/secret-role': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const roleId = roomId + '_' + userId;
      const [existing] = await db.get<SecretRoleRecord>('secret_roles', [roleId], { consistent: true });
      if (existing) return json({ role: existing });
      const chosen = secretRoleDeck[Math.floor(Math.random() * secretRoleDeck.length)];
      const role: SecretRoleRecord = { id: roleId, roomId, userId, title: chosen.title, text: chosen.text, completed: false, assignedAt: Date.now() };      const [created] = await db.tx.add('secret_roles', [role]);
      if (created) return json({ role }, 201);
      const [raced] = await db.get<SecretRoleRecord>('secret_roles', [roleId], { consistent: true });
      if (!raced) return error('secret_role_unavailable', 503);
      return json({ role: raced });
    },
  ],

  'POST /api/rooms/:id/secret-role/complete': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const roleId = roomId + '_' + userId;
      const [role] = await db.get<SecretRoleRecord>('secret_roles', [roleId], { consistent: true });
      if (!role || role.userId !== userId || role.roomId !== roomId) return error('secret_role_not_found', 404);
      if (role.completed) return json({ role });
      const completedAt = Date.now();
      const [updated] = await db.tx.update('secret_roles', [{ id: roleId, record: { completed: true, completedAt }, if: { userId, roomId, completed: false } }], { patch: true });
      if (!updated) {
        const [latest] = await db.get<SecretRoleRecord>('secret_roles', [roleId], { consistent: true });
        if (!latest || latest.userId !== userId) return error('secret_role_not_found', 404);
        return json({ role: latest });
      }
      return json({ role: { ...role, completed: true, completedAt } });
    },
  ],

  'GET /api/rooms/:id/whispers': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const memberPage = await db.list<MemberRecord>('room_members', { limit: 1000 });
      const members = memberPage.items.filter(item => item.roomId === roomId);
      const messagePage = await db.list<WhisperRecord>('room_whispers', { limit: 1000 });
      const messages = messagePage.items.filter(item => item.roomId === roomId).sort((a, b) => b.createdAt - a.createdAt).slice(0, 24);
      const guessPage = await db.list<WhisperGuessRecord>('room_whisper_guesses', { limit: 1000 });
      const roomGuesses = guessPage.items.filter(item => item.roomId === roomId);
      return json({ messages: messages.map(message => {
        const guesses = roomGuesses.filter(item => item.messageId === message.id);
        const eligible = members.filter(item => item.userId !== message.authorId);
        const revealed = eligible.length === 0 || eligible.every(item => guesses.some(guess => guess.guesserId === item.userId));
        const results = revealed ? members.map(item => ({
          userId: item.userId, name: item.name,
          count: guesses.filter(guess => guess.guessedAuthorId === item.userId).length,
        })).filter(item => item.count > 0).sort((a, b) => b.count - a.count) : [];
        return {
          id: message.id, kind: message.kind, text: message.text, createdAt: message.createdAt,
          isMine: message.authorId === userId, guessCount: guesses.length, totalGuessers: eligible.length,
          myGuessTargetId: guesses.find(item => item.guesserId === userId)?.guessedAuthorId || null,
          authorRevealed: revealed, authorName: revealed ? message.authorName : null, results,
        };
      })});
    },
  ],

  'POST /api/rooms/:id/whispers': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const body = (ctx.body || {}) as { kind?: string; text?: string };
      const kind = body.kind || '';
      const text = (body.text || '').trim();
      if (!['compliment', 'confession', 'question'].includes(kind)) return error('whisper_kind_invalid', 400);
      if (text.length < 3 || text.length > 260) return error('whisper_text_invalid', 400);
      const message: WhisperRecord = {
        id: crypto.randomUUID(), roomId, authorId: userId, authorName: member.name,
        kind: kind as WhisperRecord['kind'], text, createdAt: Date.now(),
      };
      const [created] = await db.tx.add('room_whispers', [message]);
      if (!created) return error('whisper_create_failed', 500);
      await notifySubscribers('room', roomId, { type: 'whisper' });
      return json({ ok: true, id: message.id }, 201);
    },
  ],

  'POST /api/rooms/:id/whispers/:messageId/guess': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const [message] = await db.get<WhisperRecord>('room_whispers', [ctx.params.messageId], { consistent: true });
      if (!message || message.roomId !== roomId) return error('whisper_not_found', 404);
      if (message.authorId === userId) return error('whisper_author_cannot_guess', 403);
      const body = (ctx.body || {}) as { guessedAuthorId?: string };
      const guessedAuthorId = (body.guessedAuthorId || '').trim();
      if (!await getMember(roomId, guessedAuthorId) || guessedAuthorId === userId) return error('whisper_guess_target_invalid', 400);
      const guessId = message.id + '_' + userId;
      const [existing] = await db.get<WhisperGuessRecord>('room_whisper_guesses', [guessId], { consistent: true });
      if (existing) return error('whisper_guess_already_cast', 409);
      const memberPage = await db.list<MemberRecord>('room_members', { limit: 1000 });
      const eligibleMembers = memberPage.items.filter(item => item.roomId === roomId && item.userId !== message.authorId);
      const guessPage = await db.list<WhisperGuessRecord>('room_whisper_guesses', { limit: 1000 });
      const previousGuesses = guessPage.items.filter(item => item.roomId === roomId && item.messageId === message.id);
      const alreadyRevealed = eligibleMembers.every(item => previousGuesses.some(guess => guess.guesserId === item.userId));
      if (alreadyRevealed) return error('whisper_already_revealed', 409);
      const guess: WhisperGuessRecord = { id: guessId, roomId, messageId: message.id, guesserId: userId, guessedAuthorId, createdAt: Date.now() };
      const [created] = await db.tx.add('room_whisper_guesses', [guess]);
      if (!created) return error('whisper_guess_already_cast', 409);
      await notifySubscribers('room', roomId, { type: 'whisper' });
      return json({ ok: true });
    },
  ],

  'POST /api/rooms/:id/photos': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      const body = (ctx.body || {}) as {
        data?: string;
        contentType?: string;
        prompt?: string;
      };
      const contentType = body.contentType || '';
      const allowed = ['image/jpeg', 'image/png', 'image/webp'];
      if (!allowed.includes(contentType)) return error('image_type_not_allowed', 400);
      const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(body.data || '');
      if (!match) return error('invalid_image_data', 400);
      const base64 = match[2];
      if (base64.length > 5_600_000) return error('image_too_large_max_4mb', 413);
      const extension = contentType === 'image/jpeg' ? 'jpg' : contentType.split('/')[1];
      const path = 'rooms/' + roomId + '/photos/' + crypto.randomUUID() + '.' + extension;
      const [saved] = await storage.write([{ path, content: base64, contentType }]);
      if (!saved) return error('photo_upload_failed', 500);
      const [signed] = await storage.url([path]);
      const post: PostRecord = {
        id: crypto.randomUUID(),
        roomId,
        userId: ctx.user!.userId,
        name: member.name,
        kind: 'photo',
        prompt: (body.prompt || 'Défi photo').slice(0, 240),
        answer: 'PHOTO:' + path,
        createdAt: Date.now(),
      };
      const [created] = await db.tx.add('room_posts', [post]);
      if (!created) {
        await storage.delete([path]);
        return error('photo_post_failed', 500);
      }
      await notifySubscribers('room', roomId, { type: 'post', post });
      return json({ post, photoUrl: signed?.url || '' }, 201);
    },
  ],

  'GET /api/rooms/:id/photo-url': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      const path = ctx.query.path || '';
      if (!path.startsWith('rooms/' + roomId + '/photos/')) return error('photo_access_denied', 403);
      const [file] = await storage.url([path]);
      if (!file?.url) return error('photo_not_found', 404);
      return json({ url: file.url });
    },
  ],

  'POST /api/rooms/:id/posts': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      const body = (ctx.body || {}) as {
        kind?: string;
        prompt?: string;        answer?: string;
        targetId?: string;
      };
      const allowedKinds = ['question', 'dilemma', 'vote', 'photo'];
      const kind = allowedKinds.includes(body.kind || '')
        ? body.kind!
        : 'question';
      const prompt = (body.prompt || '').trim().slice(0, 240);
      const answer = (body.answer || '').trim().slice(0, 1200);
      if (!prompt || !answer) return error('answer_required', 400);
      if (kind === 'vote') {
        if (!body.targetId) return error('vote_target_required', 400);
        const target = await ensureMember(roomId, body.targetId);
        if (!target) return error('vote_target_not_in_room', 400);
      }
      const post: PostRecord = {
        id: crypto.randomUUID(),
        roomId,
        userId: ctx.user!.userId,
        name: member.name,
        kind,
        prompt,
        answer,
        targetId: kind === 'vote' ? body.targetId : undefined,
        createdAt: Date.now(),
      };
      const [created] = await db.tx.add('room_posts', [post]);
      if (!created) return error('answer_save_failed', 500);
      await notifySubscribers('room', roomId, { type: 'post', post });
      return json({ post }, 201);
    },
  ],

  'POST /api/rooms/:id/posts/:postId/reactions': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const [post] = await db.get<PostRecord>('room_posts', [ctx.params.postId]);
      if (!post || post.roomId !== roomId) return error('post_not_found', 404);
      const body = (ctx.body || {}) as { emoji?: string };
      const allowedEmojis = ['❤️', '😂', '✨', '🥹', '🔥'];
      const emoji = (body.emoji || '').trim();
      if (!allowedEmojis.includes(emoji)) return error('reaction_emoji_invalid', 400);
      const reactionId = post.id + '_' + userId;
      const [existing] = await db.get<PostReactionRecord>('room_post_reactions', [reactionId], { consistent: true });
      if (existing && existing.emoji === emoji) {
        const [deleted] = await db.tx.delete('room_post_reactions', [reactionId]);
        if (!deleted) return error('reaction_update_failed', 409);
      } else if (existing) {
        const [updated] = await db.tx.update('room_post_reactions', [{
          id: reactionId,
          record: { emoji, name: member.name, createdAt: Date.now() },
          if: { roomId, postId: post.id, userId },
        }], { patch: true });
        if (!updated) return error('reaction_update_failed', 409);
      } else {
        const reaction: PostReactionRecord = {
          id: reactionId,
          roomId,
          postId: post.id,
          userId,
          name: member.name,
          emoji,
          createdAt: Date.now(),
        };
        const [created] = await db.tx.add('room_post_reactions', [reaction]);
        if (!created) return error('reaction_already_changed', 409);
      }
      await notifySubscribers('room', roomId, { type: 'reaction' });
      return json({ ok: true });
    },
  ],

  'POST /api/rooms/:id/posts/:postId/comments': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const [post] = await db.get<PostRecord>('room_posts', [ctx.params.postId], { consistent: true });
      if (!post || post.roomId !== roomId) return error('post_not_found', 404);
      const body = (ctx.body || {}) as { text?: string };
      const text = (body.text || '').trim();
      if (text.length < 1 || text.length > 280) return error('comment_text_invalid', 400);
      const comment: PostCommentRecord = {
        id: crypto.randomUUID(), roomId, postId: post.id, userId, name: member.name, text, createdAt: Date.now(),
      };
      const [created] = await db.tx.add('room_post_comments', [comment]);
      if (!created) return error('comment_create_failed', 500);
      await notifySubscribers('room', roomId, { type: 'comment', postId: post.id });
      return json({ comment }, 201);
    },
  ],

  'DELETE /api/rooms/:id/comments/:commentId': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const [comment] = await db.get<PostCommentRecord>('room_post_comments', [ctx.params.commentId], { consistent: true });
      if (!comment || comment.roomId !== roomId) return error('comment_not_found', 404);
      if (comment.userId !== userId) return error('comment_owner_only', 403);
      const [deleted] = await db.tx.delete('room_post_comments', [comment.id]);
      if (!deleted) return error('comment_delete_conflict', 409);
      await notifySubscribers('room', roomId, { type: 'comment', postId: comment.postId });
      return json({ ok: true });
    },
  ],

  'GET /api/rooms/:id/bonds': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      const page = await db.list<BondRecord>('room_bonds', { limit: 1000 });
      const bonds = page.items
        .filter(item => item.roomId === roomId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 80);
      return json({ bonds });
    },
  ],

  'POST /api/rooms/:id/bonds': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const body = (ctx.body || {}) as { targetId?: string; kind?: string; text?: string };
      const targetId = (body.targetId || '').trim();
      const text = (body.text || '').trim();
      const kind = body.kind || '';
      if (!targetId || targetId === userId) return error('bond_target_invalid', 400);
      if (!['quality', 'memory', 'thanks'].includes(kind)) return error('bond_kind_invalid', 400);
      if (text.length < 3 || text.length > 180) return error('bond_text_invalid', 400);
      const target = await getMember(roomId, targetId);
      if (!target) return error('bond_target_not_member', 404);
      const existing = await db.list<BondRecord>('room_bonds', { limit: 1000 });
      const pairCount = existing.items.filter(item =>
        item.roomId === roomId && item.fromUserId === userId && item.toUserId === targetId
      ).length;
      if (pairCount >= 5) return error('bond_pair_limit_reached', 409);
      const bond: BondRecord = {
        id: crypto.randomUUID(),
        roomId,
        fromUserId: userId,
        fromName: member.name,
        toUserId: target.userId,
        toName: target.name,
        kind: kind as BondRecord['kind'],
        text,
        createdAt: Date.now(),
      };
      const [created] = await db.tx.add('room_bonds', [bond]);
      if (!created) return error('bond_create_failed', 500);
      await notifySubscribers('room', roomId, { type: 'bond' });
      return json({ bond }, 201);
    },
  ],

  'GET /api/rooms/:id/sealed-letters': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const page = await db.list<SealedLetterRecord>('room_sealed_letters', { limit: 1000 });
      const letters = page.items
        .filter(item => item.roomId === roomId && (item.toUserId === userId || item.fromUserId === userId))
        .sort((a, b) => b.createdAt - a.createdAt)        .slice(0, 100)
        .map(item => item.toUserId === userId
          ? { id: item.id, text: item.text, createdAt: item.createdAt, direction: 'received' as const }
          : { id: item.id, text: item.text, createdAt: item.createdAt, toName: item.toName, direction: 'sent' as const });
      return json({ letters });
    },
  ],

  'POST /api/rooms/:id/sealed-letters': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const userId = ctx.user!.userId;
      const member = await ensureMember(roomId, userId);
      if (!member) return error('room_access_denied', 403);
      const body = (ctx.body || {}) as { targetId?: string; text?: string };
      const targetId = (body.targetId || '').trim();
      const text = (body.text || '').trim();
      if (!targetId || targetId === userId) return error('letter_target_invalid', 400);
      if (text.length < 3 || text.length > 500) return error('letter_text_invalid', 400);
      const target = await getMember(roomId, targetId);
      if (!target) return error('letter_target_not_member', 404);
      const existing = await db.list<SealedLetterRecord>('room_sealed_letters', { limit: 1000 });
      const sentCount = existing.items.filter(item => item.roomId === roomId && item.fromUserId === userId).length;
      if (sentCount >= 20) return error('letter_daily_limit_reached', 409);
      const letter: SealedLetterRecord = {
        id: crypto.randomUUID(),
        roomId,
        fromUserId: userId,
        toUserId: target.userId,
        toName: target.name,
        text,
        createdAt: Date.now(),
      };
      const [created] = await db.tx.add('room_sealed_letters', [letter]);
      if (!created) return error('letter_create_failed', 500);
      await notifySubscribers('room', roomId, { type: 'sealed_letter' });
      return json({ ok: true }, 201);
    },
  ],

  'GET /api/rooms/:id/museum': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      const page = await db.list<MuseumMemoryRecord>('room_memories', { limit: 1000 });
      const memories = page.items.filter(item => item.roomId === roomId).sort((a, b) => b.createdAt - a.createdAt).slice(0, 100);
      return json({ memories });
    },
  ],

  'POST /api/rooms/:id/museum': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      const body = (ctx.body || {}) as { postId?: string; text?: string };
      let memory: MuseumMemoryRecord;
      if (body.postId) {
        const [post] = await db.get<PostRecord>('room_posts', [body.postId], { consistent: true });
        if (!post || post.roomId !== roomId) return error('museum_source_not_found', 404);
        const page = await db.list<MuseumMemoryRecord>('room_memories', { limit: 1000 });
        if (page.items.some(item => item.roomId === roomId && item.sourcePostId === post.id)) return error('museum_memory_exists', 409);
        const photoPath = post.answer.startsWith('PHOTO:') ? post.answer.slice(6) : undefined;
        if (photoPath && !photoPath.startsWith('rooms/' + roomId + '/photos/')) return error('museum_photo_invalid', 400);
        memory = { id: crypto.randomUUID(), roomId, userId: ctx.user!.userId, name: member.name, kind: post.kind, title: post.prompt, text: photoPath ? 'Une photo de votre soirée.' : post.answer, sourcePostId: post.id, photoPath, createdAt: Date.now() };
      } else {
        const text = (body.text || '').trim();
        if (text.length < 3 || text.length > 500) return error('museum_note_invalid', 400);
        memory = { id: crypto.randomUUID(), roomId, userId: ctx.user!.userId, name: member.name, kind: 'note', title: 'Une note à garder', text, createdAt: Date.now() };
      }
      const [created] = await db.tx.add('room_memories', [memory]);
      if (!created) return error('museum_save_failed', 500);
      await notifySubscribers('room', roomId, { type: 'museum' });
      return json({ memory }, 201);
    },
  ],

  'DELETE /api/rooms/:id/museum/:memoryId': [
    requireAuth(),
    async ctx => {
      const roomId = ctx.params.id;
      const member = await ensureMember(roomId, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      const [memory] = await db.get<MuseumMemoryRecord>('room_memories', [ctx.params.memoryId], { consistent: true });
      if (!memory || memory.roomId !== roomId) return error('museum_memory_not_found', 404);
      if (memory.userId !== ctx.user!.userId) return error('museum_owner_only', 403);
      const [deleted] = await db.tx.delete('room_memories', [memory.id]);
      if (!deleted) return error('museum_delete_failed', 500);
      await notifySubscribers('room', roomId, { type: 'museum' });
      return json({ ok: true });
    },
  ],

  'POST /api/subscriptions': [
    requireAuth(),
    async ctx => {
      const body = (ctx.body || {}) as {
        entity_type?: string;
        entity_id?: string;
        connection_id?: string;
      };
      if (body.entity_type !== 'room' || !body.entity_id || !body.connection_id)
        return error('invalid_subscription', 400);
      const member = await ensureMember(body.entity_id, ctx.user!.userId);
      if (!member) return error('room_access_denied', 403);
      await addSubscription('room', body.entity_id, body.connection_id);
      return json({ ok: true });
    },
  ],

  'POST /api/subscriptions/remove': [
    requireAuth(),
    async ctx => {
      const body = (ctx.body || {}) as {
        entity_type?: string;
        entity_id?: string;
        connection_id?: string;
      };
      if (body.entity_type !== 'room' || !body.entity_id || !body.connection_id)
        return error('invalid_subscription', 400);
      await removeSubscriptions('room', body.entity_id, body.connection_id);
      return json({ ok: true });
    },
  ],
});
