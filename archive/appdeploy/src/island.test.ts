import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { islandGrowthLevel, momentsToNextLevel } from "./island.ts";
import { progressionStages, unlockedStageIds, nextLockedStage } from "./progression.ts";

describe("islandGrowthLevel", () => {
  it("reste a 0 avant 4 moments", () => {
    assert.equal(islandGrowthLevel(0), 0);
    assert.equal(islandGrowthLevel(3), 0);
  });
  it("monte dun niveau tous les 4 moments", () => {
    assert.equal(islandGrowthLevel(4), 1);
    assert.equal(islandGrowthLevel(8), 2);
    assert.equal(islandGrowthLevel(24), 6);
  });
  it("plafonne a 6", () => {
    assert.equal(islandGrowthLevel(100), 6);
  });
});

describe("momentsToNextLevel", () => {
  it("compte les moments restants", () => {
    assert.equal(momentsToNextLevel(0), 4);
    assert.equal(momentsToNextLevel(3), 1);
    assert.equal(momentsToNextLevel(4), 4);
  });
});

// Progression COLLECTIVE (lot B) : les déblocages dépendent uniquement des
// moments du groupe (answeredCount), jamais des publications d'un membre.
describe("progression collective", () => {
  it("rien n'est débloqué avant 3 moments du groupe", () => {
    assert.deepEqual(unlockedStageIds(0), []);
    assert.deepEqual(unlockedStageIds(2), []);
  });

  it("les découvertes s'échelonnent sur la soirée : 3 / 5 / 6 / 8 / 10 / 12", () => {
    assert.deepEqual(unlockedStageIds(3), ["votes"]);
    assert.deepEqual(unlockedStageIds(5), ["votes", "whispers"]);
    assert.deepEqual(unlockedStageIds(6), ["votes", "whispers", "museum"]);
    assert.deepEqual(unlockedStageIds(8), ["votes", "whispers", "museum", "bonds"]);
    assert.deepEqual(unlockedStageIds(10), ["votes", "whispers", "museum", "bonds", "duos"]);
    assert.deepEqual(unlockedStageIds(12), ["votes", "whispers", "museum", "bonds", "duos", "letters"]);
  });

  it("un membre qui n'a rien publié voit quand même les fonctionnalités débloquées par le groupe", () => {
    // Le compteur d'entrée est celui du groupe (12 moments partagés par les
    // autres) : le nombre de publications personnelles (0 ici) n'entre pas
    // dans le calcul — c'est exactement le bug corrigé par le lot B.
    const momentsPersonnels = 0;
    const momentsDuGroupe = 12;
    assert.equal(momentsPersonnels, 0);
    assert.deepEqual(
      unlockedStageIds(momentsDuGroupe),
      progressionStages.map(stage => stage.id),
    );
  });

  it("nextLockedStage désigne la prochaine découverte du groupe", () => {
    assert.equal(nextLockedStage(0)?.id, "votes");
    assert.equal(nextLockedStage(3)?.id, "whispers");
    assert.equal(nextLockedStage(6)?.id, "bonds");
    assert.equal(nextLockedStage(12), null);
  });
});
