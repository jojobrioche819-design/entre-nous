/**
 * Groupe vivant (lot UX4) — logique pure, sans DOM ni réseau.
 *
 * - Compteur « X/Y ont répondu » : calculé uniquement à partir des réponses
 *   déjà chargées et des membres actuels du salon — aucune donnée inventée.
 *   Un membre parti du salon n'est plus compté (ni au numérateur, ni au
 *   dénominateur) : ses anciennes réponses ne gonflent pas le compteur.
 * - Présence : « en ligne » = dernière activité vue il y a moins de 5 minutes.
 *   Aucun horodatage n'est jamais affiché, aucun « vu à », aucune relance
 *   nominative : seule une pastille verte et un total agrégé « N en ligne ».
 */

export const PRESENCE_THRESHOLD_MS = 5 * 60 * 1000;

export type PresenceMember = {
  userId: string;
  name?: string;
  /** Horodatage (ms) de la dernière activité vue côté serveur, ou absent. */
  lastSeenAt?: number | null;
};

export type AnsweredPost = { userId: string; prompt: string };

/** Vrai si l'activité vue est assez récente pour compter comme « en ligne ». */
export function isOnline(
  lastSeenAt: number | null | undefined,
  now: number = Date.now(),
): boolean {
  if (typeof lastSeenAt !== 'number' || !Number.isFinite(lastSeenAt)) return false;
  return now - lastSeenAt <= PRESENCE_THRESHOLD_MS;
}

/** Nombre de membres actuellement en ligne (seuil ~5 min). */
export function countOnline(
  members: PresenceMember[],
  now: number = Date.now(),
): number {
  return members.filter((member) => isOnline(member.lastSeenAt, now)).length;
}

export type AnsweredCount = {
  /** Membres actuels du salon ayant répondu à cette carte. */
  answered: number;
  /** Membres actuels du salon. */
  total: number;
  /** Identifiants des membres ayant répondu (sans doublon). */
  answeredIds: string[];
};

/**
 * Compte les membres du salon ayant répondu à la carte en cours.
 * Une réponse compte quand sa publication porte exactement le texte de la
 * carte (`prompt`) — c'est le texte que le client envoie à la publication
 * (submitAnswer / uploadPhoto), quel que soit le paquet (classique, spécial,
 * rituel, « Notre groupe »). Chaque membre ne compte qu'une fois, même avec
 * plusieurs réponses à la même carte ; un membre qui a quitté le salon est
 * exclu, même si ses anciennes réponses sont encore chargées.
 */
export function countAnsweredForPrompt(
  members: PresenceMember[],
  posts: AnsweredPost[],
  prompt: string,
): AnsweredCount {
  const memberIds = new Set(members.map((member) => member.userId));
  const answeredIds = new Set<string>();
  for (const post of posts) {
    if (post.prompt !== prompt) continue;
    if (memberIds.has(post.userId)) answeredIds.add(post.userId);
  }
  return { answered: answeredIds.size, total: members.length, answeredIds: [...answeredIds] };
}
