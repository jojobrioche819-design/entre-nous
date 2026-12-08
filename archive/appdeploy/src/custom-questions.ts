/**
 * Paquet « Notre groupe » — génération dynamique des questions personnalisées (lot G).
 *
 * Aucun prénom n'est écrit en dur : Kirito ne fournit pas les prénoms du groupe.
 * Les questions sont des modèles stockés en base (table `room_custom_questions`)
 * qui contiennent des emplacements {prénom} (la forme [Prénom] est aussi acceptée).
 * Au moment du tirage, chaque emplacement est rempli avec le pseudo d'un membre
 * du salon tel qu'il est inscrit sur le site — jamais un nom inventé.
 *
 * Règles de tirage :
 * - 1 emplacement → 1 membre ; 2 emplacements ou plus → 2 membres distincts
 *   (les emplacements suivants réutilisent ces deux membres en alternance).
 * - Tirage sans remise : chaque emplacement vise un membre différent.
 *   La personne qui tire la carte est exclue des candidats quand c'est
 *   possible — mais à 2 membres avec 2 emplacements, l'exclure ne laisserait
 *   qu'un seul candidat qui sortirait deux fois : on tire alors sur tout le
 *   salon, pour que les deux emplacements visent deux membres différents.
 * - Le tirage est équilibré : l'ordre des membres est mélangé avec une graine
 *   dérivée du salon, de la question et de sa position dans le paquet — on ne
 *   retombe donc pas toujours sur le premier membre ni sur le propriétaire.
 * - La personne qui tire la carte est exclue des candidats quand c'est possible
 *   (on vise quelqu'un d'autre, pas soi-même).
 * - Salon à un seul membre : repli gracieux sur « quelqu'un du groupe », sans
 *   casser l'affichage ni le tirage.
 *
 * Fonctions pures (aucun accès DOM ni réseau) : elles sont testées directement
 * dans src/api-e2e.test.ts, y compris à deux comptes de test.
 */

export type CustomQuestion = {
  id: string;
  roomId: string;
  authorId: string;
  authorName: string;
  text: string;
  createdAt: number;
};

export type CustomQuestionMember = { userId: string; name: string };

// Emplacements acceptés : {prénom} (forme canonique, affichée dans l'interface)
// et [Prénom] (forme historique). Insensible à la casse, accent ou non.
const PLACEHOLDER_PATTERN = /\{(?:prénom|prenom)\}|\[(?:prénom|prenom)\]/gi;

// Formulation générique quand le salon n'a pas assez de membres pour viser quelqu'un.
export const GENERIC_MEMBER = 'quelqu’un du groupe';

// Graine FNV-1a : un simple hachage de chaîne, déterministe, sans dépendance.
function hashSeed(key: string): number {
  let seed = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    seed ^= key.charCodeAt(i);
    seed = Math.imul(seed, 16777619) >>> 0;
  }
  return seed;
}

// Mélange de Fisher-Yates avec un générateur congruentiel linéaire (même famille
// que shuffleForGroup dans App.tsx) : le tirage dépend de la graine, pas de
// l'ordre d'arrivée des membres — le premier membre (souvent le propriétaire)
// n'a donc aucun avantage.
export function pickMembers<T>(members: T[], count: number, seedKey: string): T[] {
  const shuffled = [...members];
  let seed = hashSeed(seedKey);
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    // Bits hauts du générateur : les bits bas d'un LCG ont une période très
    // courte et biaisent le tirage (le dernier membre n'était presque jamais
    // choisi) ; les bits hauts donnent un tirage équilibré entre les membres.
    const j = (seed >>> 16) % (i + 1);
    const temporary = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = temporary;
  }
  return shuffled.slice(0, Math.max(0, Math.min(count, shuffled.length)));
}

// Remplit les emplacements {prénom} / [Prénom] d'une question modèle.
// - Aucun emplacement : la question est renvoyée telle quelle.
// - Moins de 2 membres dans le salon : tous les emplacements deviennent
//   « quelqu'un du groupe ».
// - Sinon : tirage sans remise — 1 membre différent par emplacement
//   (2 membres distincts maximum, en alternance quand il y a plus de
//   2 emplacements). La personne qui tire est exclue quand c'est possible ;
//   à 2 membres avec 2 emplacements, on tire sur tout le salon pour que
//   chaque emplacement vise un membre différent.
export function resolveCustomPrompt(
  text: string,
  members: CustomQuestionMember[],
  seedKey: string,
  currentUserId?: string,
): string {
  const placeholderCount = (text.match(PLACEHOLDER_PATTERN) || []).length;
  if (placeholderCount === 0) return text;
  if (members.length < 2) return text.replace(PLACEHOLDER_PATTERN, GENERIC_MEMBER);
  const candidates = currentUserId
    ? members.filter((member) => member.userId !== currentUserId)
    : members;
  const needed = Math.min(placeholderCount, 2);
  const pool = candidates.length >= needed ? candidates : members;
  const picked = pickMembers(pool, needed, seedKey);
  let occurrence = 0;
  return text.replace(PLACEHOLDER_PATTERN, () => picked[occurrence++ % picked.length].name);
}

// Construit le paquet « Notre groupe » prêt à tirer : les questions modèles sont
// mélangées (graine = salon) puis chaque emplacement {prénom} est rempli avec
// les pseudos des membres. La graine inclut la position dans le paquet pour que
// deux questions identiques ne visent pas forcément le même membre.
export function buildCustomDeck(
  questions: Pick<CustomQuestion, 'id' | 'text'>[],
  members: CustomQuestionMember[],
  roomId: string,
  currentUserId?: string,
): string[] {
  const shuffled = pickMembers(questions, questions.length, roomId + ':custom');
  return shuffled.map((question, index) =>
    resolveCustomPrompt(question.text, members, roomId + ':' + question.id + ':' + index, currentUserId),
  );
}
