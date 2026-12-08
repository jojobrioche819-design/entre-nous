import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "index.css"), "utf8");
const app = readFileSync(join(dir, "App.tsx"), "utf8");

// UX6 — Titre de la carte des îles coupé par le dôme de la carte.
// Cause racine : `.room-screen .island-exploration` avait un rayon vertical de
// 8 % de la hauteur (~62 px) combiné à `overflow:hidden` : la courbe du coin
// supérieur recouvrait la ligne du titre (✧ et « T » de TON coupés à gauche,
// fin du sous-titre coupée à droite, à 390 comme à 1280 et 1920 px — vérifié
// par balayage elementFromPoint, les rects DOM ne montrent rien car la boîte
// n'est pas déplacée, seule la peinture est rognée).
// Correctif : le rayon vertical du haut est plafonné à 24 px (le dôme reste
// visible avec 46 % horizontal). Ces tests gardent le plafond : un rayon
// vertical en % (ou > 36 px) sur cette carte referait apparaître le bug dès
// que la carte grandit, et aucune règle ne doit tronquer l'en-tête.

function roomExplorationRadius(): string {
  const m = css.match(/\.room-screen\s+\.island-exploration\s*\{[^}]*?border-radius:([^;!]+)/);
  assert.ok(m, "règle .room-screen .island-exploration introuvable");
  return m[1].trim();
}

describe("ux6 — dôme de la carte des îles", () => {
  it("le rayon vertical du haut est un plafond fixe en px (pas un % de la hauteur)", () => {
    const radius = roomExplorationRadius();
    const vertical = radius.split("/")[1]?.trim().split(/\s+/) ?? [];
    assert.equal(vertical.length, 4, "rayon vertical attendu en 4 valeurs, reçu : " + radius);
    for (const v of vertical.slice(0, 2)) {
      assert.match(v, /^\d+px$/, "rayon vertical du haut en % ou non plafonné : " + v);
      assert.ok(parseInt(v, 10) <= 36, "rayon vertical du haut trop grand (" + v + ") : il atteindrait la ligne du titre");
    }
  });

  it("l'en-tête n'est tronqué par aucune règle (pas de nowrap ni d'ellipsis)", () => {
    for (const sel of [".island-exploration-heading", ".island-exploration-heading>span", ".island-exploration-heading small"]) {
      const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const blocks = [...css.matchAll(new RegExp(escaped + "[^{]*\\{([^}]*)}", "g"))].map((m) => m[1]);
      for (const block of blocks) {
        assert.doesNotMatch(block, /white-space\s*:\s*nowrap/, sel + " interdit le retour à la ligne");
        assert.doesNotMatch(block, /text-overflow\s*:\s*ellipsis/, sel + " tronque le texte");
      }
    }
  });

  it("le titre complet et le sous-titre complet sont présents dans App.tsx", () => {
    assert.ok(app.includes("✧ TON ÎLE, TES LIEUX"), "titre avec ✧ introuvable");
    assert.ok(app.includes("Choisis un endroit pour t'y rendre"), "sous-titre complet introuvable");
  });
});
