/**
 * Tests du lot UX2 — onboarding première arrivée.
 *
 * Deux volets, sans navigateur ni vraie D1 :
 * 1. Logique pure (./onboarding-logic.ts) : déclenchement, initiales,
 *    palette, charge utile de fin d'onboarding.
 * 2. API réelle via le handler onRequest + fausse D1 (même harnais que
 *    api-e2e.test.ts) : un nouveau compte voit l'onboarding, un compte
 *    existant (ligne créée avant la fonctionnalité, sans la colonne
 *    onboarded) ne le voit jamais, et la complétion persiste couleur +
 *    avatar + onboarded.
 *
 * Exécution : `node --test src/ux2.test.ts` depuis archive/appdeploy.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../../../functions/api/[[path]].ts";
import { createTestDb } from "./test-d1.ts";
import { bytesToHex, passwordHash } from "../../../cloudflare/lib/crypto.ts";
import {
  AVATAR_SYMBOLS,
  DEFAULT_AVATAR_SYMBOL,
  DEFAULT_ONBOARDING_COLOR,
  ONBOARDING_COLORS,
  buildOnboardingSave,
  initialsFor,
  shouldShowOnboarding,
} from "./onboarding-logic.ts";

const env = { DB: createTestDb() };
const PASSWORD = "mot-de-passe-test-123";
let counter = 0;

function uniqueEmail(prefix: string): string {
  counter += 1;
  return `${prefix}-ux2-${Date.now()}-${counter}@exemple.test`;
}

interface ApiResult {
  status: number;
  data: any;
}

async function api(
  method: string,
  path: string,
  options: { body?: unknown; token?: string } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    init.body = JSON.stringify(options.body);
    headers["content-type"] = "application/json";
  }
  const request = new Request(`https://test.local${path}`, init);
  const response = await onRequest({ request, env } as never);
  const text = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: response.status, data };
}

async function register(name: string): Promise<{ token: string; userId: string; email: string }> {
  const email = uniqueEmail(name.toLowerCase().replace(/[^a-z]/g, ""));
  const { status, data } = await api("POST", "/api/auth/register", {
    body: { name, email, password: PASSWORD },
  });
  assert.equal(status, 201, `inscription de ${name} : ${JSON.stringify(data)}`);
  return { token: data.token, userId: data.user.userId, email };
}

describe("déclenchement de l'onboarding (logique pure)", () => {
  test("nouveau compte (onboarded = false) → onboarding", () => {
    assert.equal(shouldShowOnboarding({ onboarded: false }), true);
  });

  test("compte existant (onboarded = true) → jamais", () => {
    assert.equal(shouldShowOnboarding({ onboarded: true }), false);
  });

  test("compte existant sans champ onboarded (serveur ou ligne d'avant la fonctionnalité) → jamais", () => {
    assert.equal(shouldShowOnboarding({}), false);
    assert.equal(shouldShowOnboarding(undefined), false);
    assert.equal(shouldShowOnboarding(null), false);
  });

  test("initiales : deux premiers mots, repli étoile", () => {
    assert.equal(initialsFor("Toki"), "T");
    assert.equal(initialsFor("Jean Dupont"), "JD");
    assert.equal(initialsFor("  marie curie sklodowska "), "MC");
    assert.equal(initialsFor(""), "✦");
  });

  test("palette : chaque couleur est acceptée par la règle serveur (nommée ou #RRGGBB)", () => {
    const serverAccepts = (color: string) =>
      ["lime", "violet", "coral"].includes(color) || /^#[0-9a-fA-F]{6}$/.test(color);
    assert.equal(ONBOARDING_COLORS.length, 6);
    for (const choice of ONBOARDING_COLORS) {
      assert.equal(serverAccepts(choice.id), true, `couleur rejetée par le serveur : ${choice.id}`);
    }
    assert.equal(new Set(ONBOARDING_COLORS.map((c) => c.id)).size, ONBOARDING_COLORS.length);
  });

  test("fin d'onboarding : charge utile complète, replis sur valeurs invalides", () => {
    assert.deepEqual(buildOnboardingSave("#b7a5ff", "☾"), { color: "#b7a5ff", avatar: "☾", onboarded: true });
    assert.deepEqual(buildOnboardingSave("pas-une-couleur", "pas-un-symbole"), {
      color: DEFAULT_ONBOARDING_COLOR,
      avatar: DEFAULT_AVATAR_SYMBOL,
      onboarded: true,
    });
  });
});

describe("onboarding côté API", () => {
  test("nouveau compte → onboarded false, puis complétion persiste couleur + avatar + onboarded", async () => {
    const { token } = await register("Nina");
    const before = await api("GET", "/api/profile", { token });
    assert.equal(before.status, 200, JSON.stringify(before.data));
    assert.equal(before.data.user.onboarded, false);
    assert.equal(shouldShowOnboarding(before.data.user), true);

    const saved = await api("PUT", "/api/profile", {
      token,
      body: { color: "#b7a5ff", avatar: "☾", onboarded: true },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.user.color, "#b7a5ff");
    assert.equal(saved.data.user.avatar, "☾");
    assert.equal(saved.data.user.onboarded, true);

    const after = await api("GET", "/api/profile", { token });
    assert.equal(after.data.user.onboarded, true);
    assert.equal(after.data.user.color, "#b7a5ff");
    assert.equal(after.data.user.avatar, "☾");
    assert.equal(shouldShowOnboarding(after.data.user), false);
  });

  test("le serveur accepte chaque symbole de la palette d'avatar", async () => {
    const { token } = await register("Omar");
    for (const symbol of AVATAR_SYMBOLS) {
      const saved = await api("PUT", "/api/profile", { token, body: { avatar: symbol } });
      assert.equal(saved.status, 200, `symbole ${symbol} : ${JSON.stringify(saved.data)}`);
      assert.equal(saved.data.user.avatar, symbol);
    }
  });

  test("symbole ou couleur invalide → 400, profil inchangé", async () => {
    const { token } = await register("Paul");
    const badAvatar = await api("PUT", "/api/profile", { token, body: { avatar: "💣" } });
    assert.equal(badAvatar.status, 400);
    const badColor = await api("PUT", "/api/profile", { token, body: { color: "pas-une-couleur" } });
    assert.equal(badColor.status, 400);
    const kept = await api("GET", "/api/profile", { token });
    assert.equal(kept.data.user.onboarded, false);
  });

  test("compte existant d'avant la fonctionnalité (ligne sans colonne onboarded) → onboarded true, jamais d'onboarding", async () => {
    // Ligne insérée avec l'ancien jeu de colonnes, comme sur la base live
    // créée avant le lot UX2 : ni onboarded ni avatar_symbol.
    const email = uniqueEmail("legacy");
    const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    const hash = await passwordHash(PASSWORD, salt);
    await env.DB.prepare(
      "INSERT INTO users (id, email, display_name, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind("legacy-user-1", email, "Legacy", salt, hash, Date.now() - 30 * 24 * 60 * 60 * 1000).run();
    const login = await api("POST", "/api/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    const profile = await api("GET", "/api/profile", { token: login.data.token });
    assert.equal(profile.status, 200, JSON.stringify(profile.data));
    assert.equal(profile.data.user.onboarded, true);
    assert.equal(profile.data.user.avatar, "");
    assert.equal(shouldShowOnboarding(profile.data.user), false);
  });
});
