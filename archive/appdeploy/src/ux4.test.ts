/**
 * Tests du lot UX4 (groupe vivant) : comptage « X/Y ont répondu » et seuil
 * de présence (~5 min). Logique pure de ./presence.ts — aucune donnée
 * inventée, aucun accès réseau.
 *
 * Exécution : `node --test src/ux4.test.ts` depuis archive/appdeploy.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  PRESENCE_THRESHOLD_MS,
  countAnsweredForPrompt,
  countOnline,
  isOnline,
} from "./presence.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const MEMBERS = [
  { userId: "u-toki", name: "Toki" },
  { userId: "u-alex", name: "Alex" },
  { userId: "u-sam", name: "Sam" },
  { userId: "u-lea", name: "Léa" },
  { userId: "u-max", name: "Max" },
];

const PROMPT = "Quelle petite chose peut instantanément te mettre de bonne humeur ?";
const OTHER_PROMPT = "De quoi es-tu secrètement très fier ou fière ?";

describe("compteur X/Y ont répondu", () => {
  test("0 réponse : 0/5", () => {
    const result = countAnsweredForPrompt(MEMBERS, [], PROMPT);
    assert.equal(result.answered, 0);
    assert.equal(result.total, 5);
    assert.deepEqual(result.answeredIds, []);
  });

  test("partiel : 2/5, chaque membre ne compte qu'une fois", () => {
    const posts = [
      { userId: "u-toki", prompt: PROMPT },
      { userId: "u-alex", prompt: PROMPT },
      { userId: "u-toki", prompt: PROMPT },
    ];
    const result = countAnsweredForPrompt(MEMBERS, posts, PROMPT);
    assert.equal(result.answered, 2);
    assert.equal(result.total, 5);
    assert.deepEqual([...result.answeredIds].sort(), ["u-alex", "u-toki"]);
  });

  test("complet : 5/5", () => {
    const posts = MEMBERS.map((member) => ({ userId: member.userId, prompt: PROMPT }));
    const result = countAnsweredForPrompt(MEMBERS, posts, PROMPT);
    assert.equal(result.answered, 5);
    assert.equal(result.total, 5);
  });

  test("les réponses à une autre carte ne comptent pas", () => {
    const posts = [
      { userId: "u-toki", prompt: OTHER_PROMPT },
      { userId: "u-alex", prompt: OTHER_PROMPT },
      { userId: "u-sam", prompt: PROMPT },
    ];
    const result = countAnsweredForPrompt(MEMBERS, posts, PROMPT);
    assert.equal(result.answered, 1);
    assert.deepEqual(result.answeredIds, ["u-sam"]);
  });

  test("membre parti du salon exclu : ni au numérateur, ni au dénominateur", () => {
    const posts = [
      { userId: "u-toki", prompt: PROMPT },
      { userId: "u-parti", prompt: PROMPT },
    ];
    const currentMembers = MEMBERS.slice(0, 4);
    const result = countAnsweredForPrompt(currentMembers, posts, PROMPT);
    assert.equal(result.answered, 1);
    assert.equal(result.total, 4);
    assert.deepEqual(result.answeredIds, ["u-toki"]);
  });

  test("salon vide : 0/0, sans division par zéro côté affichage", () => {
    const result = countAnsweredForPrompt([], [], PROMPT);
    assert.equal(result.answered, 0);
    assert.equal(result.total, 0);
  });
});

describe("seuil de présence (~5 min)", () => {
  test("actif à 4 min", () => {
    assert.equal(isOnline(NOW - 4 * MIN, NOW), true);
  });

  test("inactif à 6 min", () => {
    assert.equal(isOnline(NOW - 6 * MIN, NOW), false);
  });

  test("à la limite exacte (5 min) encore en ligne, juste après non", () => {
    assert.equal(isOnline(NOW - PRESENCE_THRESHOLD_MS, NOW), true);
    assert.equal(isOnline(NOW - PRESENCE_THRESHOLD_MS - 1, NOW), false);
  });

  test("sans dernière activité connue : hors ligne", () => {
    assert.equal(isOnline(undefined, NOW), false);
    assert.equal(isOnline(null, NOW), false);
  });

  test("horodatage futur (décalage d'horloge) : en ligne, sans erreur", () => {
    assert.equal(isOnline(NOW + MIN, NOW), true);
  });

  test("countOnline agrège sans nommer personne", () => {
    const members = [
      { userId: "u-toki", lastSeenAt: NOW - 1 * MIN },
      { userId: "u-alex", lastSeenAt: NOW - 4 * MIN },
      { userId: "u-sam", lastSeenAt: NOW - 6 * MIN },
      { userId: "u-lea" },
    ];
    assert.equal(countOnline(members, NOW), 2);
  });
});
