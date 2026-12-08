/**
 * Tests du badge « quoi de neuf » (lot UX1).
 *
 * Deux volets : la logique pure de comptage (./whats-new.ts) et le parcours
 * API complet (GET salon renvoie whatsNew, POST /visit marque la visite),
 * avec la même fausse D1 en mémoire que api-e2e.test.ts.
 *
 * Exécution : `node --test src/ux1.test.ts` dans archive/appdeploy.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { computeWhatsNew, formatWhatsNewLabel } from "./whats-new.ts";
import { onRequest } from "../../../functions/api/[[path]].ts";
import { createTestDb } from "./test-d1.ts";

const NOW = 1_800_000_000_000;
const ME = "u-moi";
const OTHER = "u-autre";

function post(id: string, createdAt: number, userId = OTHER) {
  return { id, userId, createdAt };
}

describe("computeWhatsNew — comptage des nouveautés", () => {
  test("salon vide : zéro nouveauté", () => {
    assert.deepEqual(computeWhatsNew([], [], NOW, ME), {
      count: 0, newPostIds: [], newPosts: 0, newComments: 0,
    });
  });

  test("tout vu : rien de nouveau", () => {
    const result = computeWhatsNew(
      [post("p1", NOW - 1000), post("p2", NOW - 5000)],
      [{ postId: "p1", userId: OTHER, createdAt: NOW - 2000 }],
      NOW, ME,
    );
    assert.equal(result.count, 0);
    assert.deepEqual(result.newPostIds, []);
    assert.equal(result.newPosts, 0);
    assert.equal(result.newComments, 0);
  });

  test("partiellement vu : seuls les éléments récents comptent", () => {
    const result = computeWhatsNew(
      [post("p-vieux", NOW - 5000), post("p-neuf", NOW + 1000)],
      [],
      NOW, ME,
    );
    assert.equal(result.count, 1);
    assert.deepEqual(result.newPostIds, ["p-neuf"]);
    assert.equal(result.newPosts, 1);
    assert.equal(result.newComments, 0);
  });

  test("aucune fausse nouveauté : l'instant exact de la visite n'est pas nouveau", () => {
    const result = computeWhatsNew([post("p-exact", NOW)], [], NOW, ME);
    assert.equal(result.count, 0);
  });

  test("aucune fausse nouveauté : mes propres contenus ne sont jamais nouveaux", () => {
    const result = computeWhatsNew(
      [post("p-moi", NOW + 1000, ME)],
      [{ postId: "p-autre", userId: ME, createdAt: NOW + 2000 }],
      NOW, ME,
    );
    assert.equal(result.count, 0);
    assert.equal(result.newPosts, 0);
    assert.equal(result.newComments, 0);
  });

  test("une réponse rend la publication nouvelle, comptée une seule fois", () => {
    const result = computeWhatsNew(
      [post("p-vieux", NOW - 5000)],
      [
        { postId: "p-vieux", userId: OTHER, createdAt: NOW + 1000 },
        { postId: "p-vieux", userId: OTHER, createdAt: NOW + 2000 },
      ],
      NOW, ME,
    );
    assert.equal(result.count, 1);
    assert.deepEqual(result.newPostIds, ["p-vieux"]);
    assert.equal(result.newPosts, 0);
    assert.equal(result.newComments, 2);
  });

  test("nouveau moment + nouvelle réponse sur un ancien moment : 2 nouveautés", () => {
    const result = computeWhatsNew(
      [post("p-vieux", NOW - 5000), post("p-neuf", NOW + 1000)],
      [{ postId: "p-vieux", userId: OTHER, createdAt: NOW + 2000 }],
      NOW, ME,
    );
    assert.equal(result.count, 2);
    assert.deepEqual([...result.newPostIds].sort(), ["p-neuf", "p-vieux"]);
    assert.equal(result.newPosts, 1);
    assert.equal(result.newComments, 1);
  });

  test("formatWhatsNewLabel", () => {
    assert.equal(formatWhatsNewLabel(0), "0 nouveautés");
    assert.equal(formatWhatsNewLabel(1), "1 nouveauté");
    assert.equal(formatWhatsNewLabel(3), "3 nouveautés");
  });
});

// --- Parcours API -----------------------------------------------------------

const env = { DB: createTestDb() };
const PASSWORD = "mot-de-passe-test-123";
let counter = 0;

function uniqueEmail(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now()}-${counter}@exemple.test`;
}

interface ApiResult {
  status: number;
  data: any;
}

async function api(
  method: string,
  path: string,
  options: { body?: unknown; token?: string; headers?: Record<string, string> } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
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

async function register(name: string): Promise<{ token: string; userId: string }> {
  const email = uniqueEmail(name.toLowerCase().replace(/[^a-z]/g, ""));
  const { status, data } = await api("POST", "/api/auth/register", {
    body: { name, email, password: PASSWORD },
  });
  assert.equal(status, 201, `inscription de ${name} : ${JSON.stringify(data)}`);
  return { token: data.token, userId: data.user.userId };
}

async function createRoom(token: string, title: string): Promise<{ roomId: string; inviteCode: string }> {
  const { status, data } = await api("POST", "/api/rooms", { token, body: { title } });
  assert.equal(status, 201, `création du salon : ${JSON.stringify(data)}`);
  return { roomId: data.room.id, inviteCode: data.inviteCode };
}

async function joinRoom(token: string, code: string): Promise<string> {
  const { status, data } = await api("POST", `/api/invites/${code}/join`, { token, body: {} });
  assert.equal(status, 200, `adhésion au salon : ${JSON.stringify(data)}`);
  return data.roomId;
}

async function publish(token: string, roomId: string, answer: string): Promise<string> {
  const { status, data } = await api("POST", `/api/rooms/${roomId}/posts`, {
    token,
    body: { kind: "question", prompt: "Une question ?", answer },
  });
  assert.equal(status, 201, `publication : ${JSON.stringify(data)}`);
  return data.post.id;
}

async function comment(token: string, roomId: string, postId: string, text: string): Promise<void> {
  const { status, data } = await api("POST", `/api/rooms/${roomId}/posts/${postId}/comments`, {
    token, body: { text },
  });
  assert.equal(status, 201, `commentaire : ${JSON.stringify(data)}`);
}

// Les horodatages viennent de Date.now() : un petit délai garantit que deux
// écritures successives ne partagent pas la même milliseconde (la nouveauté
// se joue sur une comparaison stricte >).
function tick(ms = 5): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("badge « quoi de neuf » — parcours API", () => {
  test("salon vide : zéro nouveauté", async () => {
    const alice = await register("UxAlice");
    const { roomId } = await createRoom(alice.token, "Salon vide UX1");
    const room = await api("GET", `/api/rooms/${roomId}`, { token: alice.token });
    assert.equal(room.status, 200);
    assert.deepEqual(room.data.whatsNew.newPostIds, []);
    assert.equal(room.data.whatsNew.newPosts, 0);
    assert.equal(room.data.whatsNew.newComments, 0);
    assert.equal(typeof room.data.whatsNew.lastVisitAt, "number");
  });

  test("nouveaux moments depuis la dernière visite, puis visite marquée", async () => {
    const alice = await register("UxBob");
    const bob = await register("UxCarol");
    const { roomId, inviteCode } = await createRoom(alice.token, "Salon des nouveautés");
    await joinRoom(bob.token, inviteCode);

    const postBob1 = await publish(bob.token, roomId, "Premier moment de Bob.");
    await tick();
    const firstRead = await api("GET", `/api/rooms/${roomId}`, { token: alice.token });
    assert.equal(firstRead.status, 200);
    assert.equal(firstRead.data.whatsNew.newPosts, 1);
    assert.deepEqual(firstRead.data.whatsNew.newPostIds, [postBob1]);

    // Marquer la visite efface les nouveautés…
    const visit = await api("POST", `/api/rooms/${roomId}/visit`, { token: alice.token });
    assert.equal(visit.status, 200, `visite : ${JSON.stringify(visit.data)}`);
    assert.equal(typeof visit.data.lastVisitAt, "number");
    const afterVisit = await api("GET", `/api/rooms/${roomId}`, { token: alice.token });
    assert.equal(afterVisit.data.whatsNew.newPosts, 0);
    assert.deepEqual(afterVisit.data.whatsNew.newPostIds, []);

    // …jusqu'au prochain moment d'un autre membre.
    await tick();
    const postBob2 = await publish(bob.token, roomId, "Deuxième moment de Bob.");
    await tick();
    const secondRead = await api("GET", `/api/rooms/${roomId}`, { token: alice.token });
    assert.equal(secondRead.data.whatsNew.newPosts, 1);
    assert.deepEqual(secondRead.data.whatsNew.newPostIds, [postBob2]);

    // Mes propres publications ne sont jamais nouvelles pour moi.
    await tick();
    await publish(alice.token, roomId, "Un moment d'Alice.");
    const thirdRead = await api("GET", `/api/rooms/${roomId}`, { token: alice.token });
    assert.equal(thirdRead.data.whatsNew.newPosts, 1);
    assert.deepEqual(thirdRead.data.whatsNew.newPostIds, [postBob2]);
  });

  test("une réponse rend la publication nouvelle", async () => {
    const alice = await register("UxDave");
    const bob = await register("UxEve");
    const { roomId, inviteCode } = await createRoom(alice.token, "Salon des réponses");
    const postAlice = await publish(alice.token, roomId, "Un moment d'Alice.");
    await tick();
    // Bob rejoint après la publication : rien de nouveau pour lui…
    await joinRoom(bob.token, inviteCode);
    const firstRead = await api("GET", `/api/rooms/${roomId}`, { token: bob.token });
    assert.equal(firstRead.data.whatsNew.newPosts, 0);
    assert.deepEqual(firstRead.data.whatsNew.newPostIds, []);

    // …mais la réponse d'Alice sur ce moment le rend nouveau.
    await tick();
    await comment(alice.token, roomId, postAlice, "Une réponse d'Alice.");
    const secondRead = await api("GET", `/api/rooms/${roomId}`, { token: bob.token });
    assert.equal(secondRead.data.whatsNew.newComments, 1);
    assert.equal(secondRead.data.whatsNew.newPosts, 0);
    assert.deepEqual(secondRead.data.whatsNew.newPostIds, [postAlice]);

    // Marquer la visite efface aussi les réponses.
    await api("POST", `/api/rooms/${roomId}/visit`, { token: bob.token });
    const afterVisit = await api("GET", `/api/rooms/${roomId}`, { token: bob.token });
    assert.equal(afterVisit.data.whatsNew.newComments, 0);
    assert.deepEqual(afterVisit.data.whatsNew.newPostIds, []);
  });

  test("visite refusée sans authentification ou hors salon", async () => {
    const alice = await register("UxFrank");
    const outsider = await register("UxGrace");
    const { roomId } = await createRoom(alice.token, "Salon privé UX1");
    const noAuth = await api("POST", `/api/rooms/${roomId}/visit`, {});
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.data.error, "authentication_required");
    const notMember = await api("POST", `/api/rooms/${roomId}/visit`, { token: outsider.token });
    assert.equal(notMember.status, 404);
    assert.equal(notMember.data.error, "room_not_found");
  });
});
