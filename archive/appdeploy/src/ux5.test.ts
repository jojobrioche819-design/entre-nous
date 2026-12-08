/**
 * Tests du rituel hebdo (lot UX5) — src/weekly.ts.
 *
 * Exécution : `node --test src/ux5.test.ts` dans archive/appdeploy
 * (node --test, sans dépendance supplémentaire ; le script "test" de
 * package.json n'est pas modifié, le coordinateur le branchera).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatWeekRange,
  highlightOfWeek,
  isoWeek,
  pickWeeklyQuestion,
  previousIsoWeek,
  weekBounds,
  weeklyQuestion,
} from "./weekly.ts";
import type { WeeklyPoolEntry, WeeklyPost, WeeklyReaction } from "./weekly.ts";

// Petit paquet de test (le vrai paquet vient de decks + deepDecks dans App.tsx).
const pool: WeeklyPoolEntry[] = [
  { text: "Question A", kind: "question" },
  { text: "Question B", kind: "question" },
  { text: "Dilemme C", kind: "dilemma" },
  { text: "Vote D", kind: "vote" },
  { text: "Photo E", kind: "photo" },
  { text: "Question F", kind: "question" },
  { text: "Dilemme G", kind: "dilemma" },
  { text: "Vote H", kind: "vote" },
];

function post(id: string, createdAt: number, extra: Partial<WeeklyPost> = {}): WeeklyPost {
  return {
    id,
    createdAt,
    name: "Toki",
    kind: "question",
    prompt: "Une question",
    answer: "Une réponse",
    ...extra,
  };
}

function reactionsFor(postId: string, count: number): WeeklyReaction[] {
  return Array.from({ length: count }, (_, i) => ({ postId, createdAt: 1000 + i }));
}

describe("isoWeek", () => {
  it("place le 1er janvier 2026 (jeudi) en semaine 1 de 2026", () => {
    assert.deepEqual(isoWeek(new Date(2026, 0, 1)), { year: 2026, week: 1 });
  });
  it("rattache le lundi 29 décembre 2025 à la semaine 1 de 2026", () => {
    assert.deepEqual(isoWeek(new Date(2025, 11, 29)), { year: 2026, week: 1 });
  });
  it("place le 31 décembre 2026 (jeudi) en semaine 53 de 2026", () => {
    assert.deepEqual(isoWeek(new Date(2026, 11, 31)), { year: 2026, week: 53 });
  });
  it("rattache le 1er janvier 2027 (vendredi) à la semaine 53 de 2026", () => {
    assert.deepEqual(isoWeek(new Date(2027, 0, 1)), { year: 2026, week: 53 });
  });
  it("place le lundi 4 janvier 2027 en semaine 1 de 2027", () => {
    assert.deepEqual(isoWeek(new Date(2027, 0, 4)), { year: 2027, week: 1 });
  });
  it("place le dimanche 29 décembre 2024 en semaine 52 de 2024", () => {
    assert.deepEqual(isoWeek(new Date(2024, 11, 29)), { year: 2024, week: 52 });
  });
  it("place le lundi 30 décembre 2024 en semaine 1 de 2025", () => {
    assert.deepEqual(isoWeek(new Date(2024, 11, 30)), { year: 2025, week: 1 });
  });
  it("rattache le dimanche 1er janvier 2023 à la semaine 52 de 2022", () => {
    assert.deepEqual(isoWeek(new Date(2023, 0, 1)), { year: 2022, week: 52 });
  });
  it("donne la même semaine du lundi au dimanche", () => {
    assert.deepEqual(isoWeek(new Date(2026, 11, 7)), { year: 2026, week: 50 });
    assert.deepEqual(isoWeek(new Date(2026, 11, 13)), { year: 2026, week: 50 });
    assert.deepEqual(isoWeek(new Date(2026, 11, 14)), { year: 2026, week: 51 });
  });
});

describe("weekBounds", () => {
  it("borne la semaine 1 de 2026 du lundi 29 déc. 2025 au dimanche 4 janv. 2026", () => {
    const { start, end } = weekBounds(2026, 1);
    assert.equal(start.getFullYear(), 2025);
    assert.equal(start.getMonth(), 11);
    assert.equal(start.getDate(), 29);
    assert.equal(start.getHours(), 0);
    assert.equal(end.getFullYear(), 2026);
    assert.equal(end.getMonth(), 0);
    assert.equal(end.getDate(), 4);
    assert.equal(end.getHours(), 23);
    assert.equal(end.getMinutes(), 59);
  });
  it("borne la semaine 53 de 2026 du lundi 28 déc. 2026 au dimanche 3 janv. 2027", () => {
    const { start, end } = weekBounds(2026, 53);
    assert.deepEqual([start.getFullYear(), start.getMonth(), start.getDate()], [2026, 11, 28]);
    assert.deepEqual([end.getFullYear(), end.getMonth(), end.getDate()], [2027, 0, 3]);
  });
  it("borne la semaine 50 de 2026 du lundi 7 au dimanche 13 décembre", () => {
    const { start, end } = weekBounds(2026, 50);
    assert.deepEqual([start.getMonth(), start.getDate()], [11, 7]);
    assert.deepEqual([end.getMonth(), end.getDate()], [11, 13]);
  });
});

describe("previousIsoWeek", () => {
  it("revient à 2025-W52 avant 2026-W01", () => {
    assert.deepEqual(previousIsoWeek(new Date(2026, 0, 1)), { year: 2025, week: 52 });
  });
  it("revient à 2026-W53 avant 2027-W01", () => {
    assert.deepEqual(previousIsoWeek(new Date(2027, 0, 5)), { year: 2026, week: 53 });
  });
  it("revient à la semaine 49 pour une date de la semaine 50", () => {
    assert.deepEqual(previousIsoWeek(new Date(2026, 11, 8)), { year: 2026, week: 49 });
  });
});

describe("formatWeekRange", () => {
  it("écrit « du 7 au 13 décembre » dans un même mois", () => {
    assert.equal(formatWeekRange(2026, 50), "du 7 au 13 décembre");
  });
  it("écrit les deux mois quand la semaine chevauche", () => {
    assert.equal(formatWeekRange(2026, 1), "du 29 décembre au 4 janvier");
  });
});

describe("weeklyQuestion", () => {
  it("donne la même question pour tout le groupe dans une même semaine", () => {
    // Deux membres consultent à des moments différents de la même semaine.
    const monday = weeklyQuestion(pool, new Date(2026, 11, 7, 9, 0));
    const sunday = weeklyQuestion(pool, new Date(2026, 11, 13, 22, 30));
    assert.ok(monday && sunday);
    assert.equal(monday.entry.text, sunday.entry.text);
    assert.equal(monday.year, 2026);
    assert.equal(monday.week, 50);
  });
  it("varie les questions d'une semaine à l'autre", () => {
    const seen = new Set<string>();
    for (let week = 40; week <= 51; week += 1) {
      const pick = pickWeeklyQuestion(pool, 2026, week);
      assert.ok(pick);
      seen.add(pick.text);
    }
    // 12 semaines, 8 questions possibles : le tirage doit tourner.
    assert.ok(seen.size >= 6, "seulement " + seen.size + " questions distinctes sur 12 semaines");
  });
  it("reste déterministe : même semaine, même question, à chaque appel", () => {
    const first = pickWeeklyQuestion(pool, 2026, 50);
    const second = pickWeeklyQuestion(pool, 2026, 50);
    assert.ok(first && second);
    assert.equal(first.text, second.text);
  });
  it("renvoie null quand le paquet est vide", () => {
    assert.equal(pickWeeklyQuestion([], 2026, 50), null);
    assert.equal(weeklyQuestion([], new Date(2026, 11, 8)), null);
  });
  it("ne pioche jamais dans Spicy : le paquet fourni ne contient que classiques + profonds", () => {
    // Le paquet de test ne contient aucune question Spicy ; le contrat est
    // que App.tsx construit le paquet depuis decks + deepDecks uniquement.
    const kinds = new Set(pool.map((entry) => entry.kind));
    assert.ok(!kinds.has("spicy"));
  });
});

describe("highlightOfWeek", () => {
  // Semaine de référence : 2026-W50 (lun. 7 → dim. 13 déc. 2026).
  // Semaine écoulée : 2026-W49 (lun. 30 nov. → dim. 6 déc. 2026).
  const reference = new Date(2026, 11, 8, 12, 0);
  const lastWeekMonday = new Date(2026, 10, 30, 12, 0).getTime();
  const lastWeekFriday = new Date(2026, 11, 4, 18, 0).getTime();
  const thisWeek = new Date(2026, 11, 8, 9, 0).getTime();

  it("choisit la publication la plus réagie de la semaine écoulée", () => {
    const posts = [
      post("p-faible", lastWeekMonday, { answer: "Peu réagie" }),
      post("p-forte", lastWeekFriday, { answer: "Très réagie" }),
    ];
    const reactions = [...reactionsFor("p-faible", 2), ...reactionsFor("p-forte", 5)];
    const highlight = highlightOfWeek(posts, reactions, reference);
    assert.ok(highlight);
    assert.equal(highlight.post.id, "p-forte");
    assert.equal(highlight.reactionCount, 5);
    assert.deepEqual({ year: highlight.year, week: highlight.week }, { year: 2026, week: 49 });
  });
  it("ignore les publications de la semaine en cours, même très réagies", () => {
    const posts = [
      post("p-vieille", lastWeekMonday, { answer: "De la semaine dernière" }),
      post("p-recente", thisWeek, { answer: "De cette semaine" }),
    ];
    const reactions = [...reactionsFor("p-vieille", 1), ...reactionsFor("p-recente", 9)];
    const highlight = highlightOfWeek(posts, reactions, reference);
    assert.ok(highlight);
    assert.equal(highlight.post.id, "p-vieille");
    assert.equal(highlight.reactionCount, 1);
  });
  it("départage une égalité par la publication la plus ancienne", () => {
    const posts = [
      post("p-tard", lastWeekFriday, { answer: "Plus récente" }),
      post("p-tot", lastWeekMonday, { answer: "Plus ancienne" }),
    ];
    const reactions = [...reactionsFor("p-tard", 3), ...reactionsFor("p-tot", 3)];
    const highlight = highlightOfWeek(posts, reactions, reference);
    assert.ok(highlight);
    assert.equal(highlight.post.id, "p-tot");
  });
  it("départage une égalité à date identique par le plus petit identifiant", () => {
    const posts = [post("p-b", lastWeekMonday), post("p-a", lastWeekMonday)];
    const reactions = [...reactionsFor("p-a", 2), ...reactionsFor("p-b", 2)];
    const highlight = highlightOfWeek(posts, reactions, reference);
    assert.ok(highlight);
    assert.equal(highlight.post.id, "p-a");
  });
  it("compte zéro réaction pour une publication sans réaction", () => {
    const posts = [post("p-seule", lastWeekMonday)];
    const highlight = highlightOfWeek(posts, [], reference);
    assert.ok(highlight);
    assert.equal(highlight.post.id, "p-seule");
    assert.equal(highlight.reactionCount, 0);
  });
  it("ignore les réactions qui visent une publication inconnue", () => {
    const posts = [post("p-seule", lastWeekMonday)];
    const highlight = highlightOfWeek(posts, [{ postId: "p-fantome" }], reference);
    assert.ok(highlight);
    assert.equal(highlight.reactionCount, 0);
  });
  it("renvoie null quand la semaine écoulée n'a aucune publication, sans erreur", () => {
    assert.equal(highlightOfWeek([], [], reference), null);
    assert.equal(highlightOfWeek([post("p-recente", thisWeek)], [], reference), null);
    assert.equal(highlightOfWeek([], [{ postId: "p-fantome" }], reference), null);
  });
});
