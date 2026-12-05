import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { islandGrowthLevel, momentsToNextLevel } from "./island.ts";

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
