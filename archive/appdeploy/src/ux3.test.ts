import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Tests PWA (lot UX3) : manifest, icones et service worker — sans dependance.
const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, "..", "public");

// Lit l'en-tete IHDR d'un PNG (largeur/hauteur, sans dependance).
function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path);
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "signature PNG");
  assert.equal(buf.toString("ascii", 12, 16), "IHDR", "chunk IHDR");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("manifest.json", () => {
  it("parse en JSON et contient les champs requis", () => {
    const raw = readFileSync(join(PUBLIC, "manifest.json"), "utf8");
    const manifest = JSON.parse(raw);
    assert.equal(manifest.name, "Entre nous");
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.theme_color, "#17191b");
    assert.equal(manifest.background_color, "#17191b");
    assert.ok(typeof manifest.start_url === "string" && manifest.start_url.length > 0);
    const icons = manifest.icons as Array<{ src: string; sizes: string; type: string }>;
    assert.ok(Array.isArray(icons) && icons.length >= 2);
    const sizes = new Set(icons.map((icon) => icon.sizes));
    assert.ok(sizes.has("192x192"), "icone 192 declaree");
    assert.ok(sizes.has("512x512"), "icone 512 declaree");
    for (const icon of icons) {
      assert.equal(icon.type, "image/png");
      assert.ok(existsSync(join(PUBLIC, icon.src)), `icone declaree absente : ${icon.src}`);
    }
  });
});

describe("icones PWA", () => {
  it("icon-192.png fait bien 192x192", () => {
    assert.deepEqual(pngSize(join(PUBLIC, "icon-192.png")), { width: 192, height: 192 });
  });
  it("icon-512.png fait bien 512x512", () => {
    assert.deepEqual(pngSize(join(PUBLIC, "icon-512.png")), { width: 512, height: 512 });
  });
});

describe("sw.js", () => {
  const sw = readFileSync(join(PUBLIC, "sw.js"), "utf8");
  it("laisse passer /api en reseau uniquement (jamais de cache)", () => {
    // Garde reseau-only : la branche /api retourne avant tout respondWith /
    // caches.put, donc aucune reponse API ne peut etre lue ni ecrite en cache.
    assert.match(sw, /if \(url\.pathname\.startsWith\('\/api\/'\)\) return;/);
  });
  it("ne met en cache que des assets statiques et la coquille", () => {
    const puts = sw.match(/cache\.put\(/g) || [];
    assert.equal(puts.length, 2, "exactement 2 ecritures en cache (coquille + asset statique)");
    assert.ok(sw.includes("cache.put('./index.html'"));
    assert.ok(sw.includes("cache.put(request, copy)"));
  });
  it("precache la coquille et gere les anciennes versions du cache", () => {
    assert.ok(sw.includes("cache.addAll(SHELL)"));
    assert.ok(sw.includes("caches.delete(key)"));
  });
});
