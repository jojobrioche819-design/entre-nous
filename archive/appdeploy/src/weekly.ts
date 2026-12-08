// Rituel hebdo léger, DANS L'APPLI (lot UX5).
//
// - Une « question de la semaine » déterministe : la même pour tout le
//   groupe, basée sur le numéro de semaine ISO, tirée des paquets existants
//   (classiques + profonds, jamais Spicy — le groupe choisit son intensité
//   ailleurs). Le paquet est fourni par l'appelant (App.tsx construit le
//   mélange à partir de `decks` + `deepDecks`) : ce module ne connaît que
//   des entrées { text, kind }, il ne crée aucun nouveau paquet.
// - Un « moment fort de la semaine » : la publication la plus réagie de la
//   semaine écoulée, calculée côté client à partir des publications et
//   réactions déjà chargées — aucune nouvelle route serveur.
// - Rien d'obligatoire, rien qui ressemble à une soirée guidée : une carte
//   qu'on peut jouer ou ignorer, un moment fort qu'on peut consulter.
// - Aucun e-mail : le récap hebdo par e-mail est hors périmètre (Resend
//   gratuit ne livre qu'à l'adresse du compte sans domaine vérifié).
//
// Fonctions pures (aucun accès DOM ni réseau), testées dans src/ux5.test.ts.
// Les semaines sont ISO 8601 : lundi-dimanche, la semaine 1 est celle qui
// contient le premier jeudi de l'année.

export type WeeklyPoolEntry = { text: string; kind: string };

// Sous-ensemble des champs de Post utilisés par le moment fort.
export type WeeklyPost = {
  id: string;
  createdAt: number;
  name: string;
  kind: string;
  prompt: string;
  answer: string;
};

// Sous-ensemble des champs de PostReaction utilisés par le moment fort.
export type WeeklyReaction = { postId: string; createdAt?: number };

export type IsoWeek = { year: number; week: number };

// Numéro de semaine ISO 8601 de la date donnée (heure ignorée).
// Règle : on se déplace au jeudi de la semaine courante, puis on compte
// les semaines depuis le lundi de la semaine 1 (celle du 4 janvier).
export function isoWeek(input: Date): IsoWeek {
  const date = new Date(input.getFullYear(), input.getMonth(), input.getDate());
  const dayFromMonday = (date.getDay() + 6) % 7; // 0 = lundi … 6 = dimanche
  date.setDate(date.getDate() - dayFromMonday + 3); // jeudi de cette semaine
  const year = date.getFullYear();
  const jan4 = new Date(year, 0, 4);
  const jan4FromMonday = (jan4.getDay() + 6) % 7;
  const week1Monday = new Date(year, 0, 4 - jan4FromMonday);
  const week = 1 + Math.round((date.getTime() - week1Monday.getTime()) / (7 * 86400000));
  return { year, week };
}

// Bornes locales de la semaine ISO donnée : lundi 00:00:00 → dimanche 23:59:59.
// `week` est supposé valide (1 à 52 ou 53 selon l'année).
export function weekBounds(year: number, week: number): { start: Date; end: Date } {
  const jan4 = new Date(year, 0, 4);
  const jan4FromMonday = (jan4.getDay() + 6) % 7;
  const monday = new Date(year, 0, 4 - jan4FromMonday + (week - 1) * 7);
  const start = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 0, 0, 0, 0);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999);
  return { start, end };
}

// Semaine ISO qui précède celle de la date donnée (bornes d'année incluses :
// la semaine avant 2026-W01 est 2025-W52).
export function previousIsoWeek(input: Date): IsoWeek {
  const current = isoWeek(input);
  const { start } = weekBounds(current.year, current.week);
  return isoWeek(new Date(start.getTime() - 86400000));
}

// Hachage FNV-1a (même famille que custom-questions.ts) : un simple hachage
// de chaîne, déterministe, sans dépendance.
function hashWeek(year: number, week: number): number {
  const key = year + '-W' + week;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

// Question de la semaine : index déterministe dans le paquet, dérivé de la
// semaine ISO uniquement — même semaine ⇒ même question pour tout le groupe,
// quel que soit le membre, l'appareil ou l'heure. null si le paquet est vide.
export function pickWeeklyQuestion(
  pool: ReadonlyArray<WeeklyPoolEntry>,
  year: number,
  week: number,
): WeeklyPoolEntry | null {
  if (pool.length === 0) return null;
  return pool[hashWeek(year, week) % pool.length];
}

// Question de la semaine pour une date donnée, avec son numéro de semaine.
export function weeklyQuestion(
  pool: ReadonlyArray<WeeklyPoolEntry>,
  date: Date = new Date(),
): { entry: WeeklyPoolEntry; year: number; week: number } | null {
  const { year, week } = isoWeek(date);
  const entry = pickWeeklyQuestion(pool, year, week);
  return entry ? { entry, year, week } : null;
}

// Libellé français de la semaine : « du 7 au 13 décembre »,
// « du 29 novembre au 5 décembre » quand elle chevauche deux mois.
export function formatWeekRange(year: number, week: number): string {
  const { start, end } = weekBounds(year, week);
  const sameMonth = start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();
  const month = (d: Date) => d.toLocaleDateString('fr-FR', { month: 'long' });
  if (sameMonth) return 'du ' + start.getDate() + ' au ' + end.getDate() + ' ' + month(end);
  return 'du ' + start.getDate() + ' ' + month(start) + ' au ' + end.getDate() + ' ' + month(end);
}

export type WeeklyHighlight = {
  post: WeeklyPost;
  reactionCount: number;
  year: number;
  week: number;
};

// Moment fort de la semaine écoulée : parmi les publications créées pendant
// la semaine ISO précédente, celle qui a reçu le plus de réactions.
// Départage déterministe : plus ancienne publication d'abord, puis plus
// petit identifiant. Les réactions sont comptées quel que soit leur moment
// (elles arrivent en général juste après la publication) ; une réaction qui
// vise une publication inconnue est ignorée. null quand la semaine écoulée
// n'a aucune publication — sans erreur.
export function highlightOfWeek(
  posts: ReadonlyArray<WeeklyPost>,
  reactions: ReadonlyArray<WeeklyReaction>,
  referenceDate: Date = new Date(),
): WeeklyHighlight | null {
  const { year, week } = previousIsoWeek(referenceDate);
  const { start, end } = weekBounds(year, week);
  const startMs = start.getTime();
  const endMs = end.getTime();
  const counts = new Map<string, number>();
  for (const reaction of reactions) {
    counts.set(reaction.postId, (counts.get(reaction.postId) || 0) + 1);
  }
  let best: WeeklyPost | null = null;
  let bestCount = -1;
  for (const post of posts) {
    if (post.createdAt < startMs || post.createdAt > endMs) continue;
    const count = counts.get(post.id) || 0;
    if (
      best === null ||
      count > bestCount ||
      (count === bestCount && post.createdAt < best.createdAt) ||
      (count === bestCount && post.createdAt === best.createdAt && post.id < best.id)
    ) {
      best = post;
      bestCount = count;
    }
  }
  return best ? { post: best, reactionCount: bestCount, year, week } : null;
}
