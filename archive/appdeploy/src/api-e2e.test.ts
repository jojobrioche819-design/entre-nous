/**
 * Tests de bout en bout de l'API « Entre nous ».
 *
 * Approche : l'API Cloudflare ne peut pas tourner localement sans wrangler
 * ni vraie base D1, et aucun navigateur ni serveur complet n'est ajouté.
 * Les tests appellent donc le handler `onRequest` de
 * functions/api/[[path]].ts directement, avec une fausse base D1 en mémoire
 * (./test-d1.ts) qui exécute les mêmes requêtes SQL que le handler.
 * Chaque test enchaîne de vrais appels HTTP (Request / Response) sur les
 * parcours principaux : inscription, connexion, salon, publication, profil
 * et suppression de compte.
 *
 * Exécution : `npm test` dans archive/appdeploy (node --test, sans
 * dépendance supplémentaire).
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../../../functions/api/[[path]].ts";
import { createTestDb } from "./test-d1.ts";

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

async function register(name: string, headers?: Record<string, string>): Promise<{ token: string; userId: string; email: string }> {
  const email = uniqueEmail(name.toLowerCase().replace(/[^a-z]/g, ""));
  const { status, data } = await api("POST", "/api/auth/register", {
    body: { name, email, password: PASSWORD }, headers,
  });
  assert.equal(status, 201, `inscription de ${name} : ${JSON.stringify(data)}`);
  assert.equal(typeof data.token, "string");
  assert.equal(data.user.email, email);
  return { token: data.token, userId: data.user.userId, email };
}

async function createRoom(token: string, title: string): Promise<string> {
  const { status, data } = await api("POST", "/api/rooms", { token, body: { title } });
  assert.equal(status, 201, `création du salon : ${JSON.stringify(data)}`);
  assert.equal(typeof data.room.id, "string");
  assert.equal(typeof data.inviteCode, "string");
  return data.room.id;
}

describe("parcours principaux de l'API", () => {
  test("inscription puis connexion", async () => {
    const { token, email } = await register("Alice");
    assert.equal(typeof token, "string");

    const login = await api("POST", "/api/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(login.status, 200, `connexion : ${JSON.stringify(login.data)}`);
    assert.equal(typeof login.data.token, "string");

    const me = await api("GET", "/api/auth/me", { token: login.data.token });
    assert.equal(me.status, 200, `profil courant : ${JSON.stringify(me.data)}`);
    assert.equal(me.data.user.email, email);
    assert.equal(me.data.user.name, "Alice");
  });

  test("accès sans authentification refusé", async () => {
    const checks: Array<[string, string, unknown?]> = [
      ["GET", "/api/rooms"],
      ["GET", "/api/profile"],
      ["POST", "/api/rooms", { title: "Sans auth" }],
    ];
    for (const [method, path, body] of checks) {
      const { status, data } = await api(method, path, body === undefined ? {} : { body });
      assert.equal(status, 401, `${method} ${path} sans jeton : ${JSON.stringify(data)}`);
      assert.equal(data.error, "authentication_required");
    }
  });

  test("création de salon", async () => {
    const { token } = await register("Bob");
    const roomId = await createRoom(token, "Salon de test e2e");

    const room = await api("GET", `/api/rooms/${roomId}`, { token });
    assert.equal(room.status, 200, `lecture du salon : ${JSON.stringify(room.data)}`);
    assert.equal(room.data.room.title, "Salon de test e2e");
    assert.equal(room.data.members.length, 1);
    assert.equal(room.data.members[0].name, "Bob");
  });

  test("publication dans le salon, visible en le relisant", async () => {
    const { token } = await register("Carol");
    const roomId = await createRoom(token, "Salon des publications");

    const created = await api("POST", `/api/rooms/${roomId}/posts`, {
      token,
      body: {
        kind: "question",
        prompt: "Quelle est ta chanson préférée ?",
        answer: "Celle qu'on écoute ensemble.",
      },
    });
    assert.equal(created.status, 201, `création de la publication : ${JSON.stringify(created.data)}`);
    assert.equal(typeof created.data.post.id, "string");
    assert.equal(created.data.post.answer, "Celle qu'on écoute ensemble.");

    const room = await api("GET", `/api/rooms/${roomId}`, { token });
    assert.equal(room.status, 200);
    assert.equal(room.data.postsTotal, 1);
    const found = room.data.posts.find((post: any) => post.id === created.data.post.id);
    assert.ok(found, "la publication doit apparaître dans le salon");
    assert.equal(found.prompt, "Quelle est ta chanson préférée ?");
  });

  test("mise à jour du profil", async () => {
    const { token } = await register("Dave");

    const updated = await api("PUT", "/api/profile", {
      token,
      body: { bio: "Bio de test e2e.", color: "violet" },
    });
    assert.equal(updated.status, 200, `mise à jour du profil : ${JSON.stringify(updated.data)}`);
    assert.equal(updated.data.user.bio, "Bio de test e2e.");
    assert.equal(updated.data.user.color, "violet");

    const profile = await api("GET", "/api/profile", { token });
    assert.equal(profile.status, 200);
    assert.equal(profile.data.user.bio, "Bio de test e2e.");
    assert.equal(profile.data.user.color, "violet");
  });

  test("suppression de compte : la session ne fonctionne plus après", async () => {
    const { token, email } = await register("Eve");

    const deleted = await api("DELETE", "/api/auth/account", { token });
    assert.equal(deleted.status, 200, `suppression du compte : ${JSON.stringify(deleted.data)}`);
    assert.equal(deleted.data.ok, true);

    const me = await api("GET", "/api/auth/me", { token });
    assert.equal(me.status, 401, `session après suppression : ${JSON.stringify(me.data)}`);

    const login = await api("POST", "/api/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(login.status, 401, `reconnexion après suppression : ${JSON.stringify(login.data)}`);
  });

  test("inscription avec un mot de passe trop court refusée", async () => {
    const { status, data } = await api("POST", "/api/auth/register", {
      body: { name: "Frank", email: uniqueEmail("frank"), password: "court" },
    });
    assert.equal(status, 400, `mot de passe court : ${JSON.stringify(data)}`);
    assert.equal(data.error, "email_name_or_password_invalid");
  });

  test("inscription avec un e-mail déjà utilisé refusée", async () => {
    const { email } = await register("Grace");
    const { status, data } = await api("POST", "/api/auth/register", {
      body: { name: "Grace", email, password: PASSWORD },
    });
    assert.equal(status, 409, `e-mail déjà utilisé : ${JSON.stringify(data)}`);
    assert.equal(data.error, "email_already_registered");
  });

  test("connexion avec un mauvais mot de passe refusée", async () => {
    const { email } = await register("Heidi");
    const { status, data } = await api("POST", "/api/auth/login", {
      body: { email, password: "mauvais-mot-de-passe" },
    });
    assert.equal(status, 401, `mauvais mot de passe : ${JSON.stringify(data)}`);
    assert.equal(data.error, "invalid_credentials");
  });

  test("seul le propriétaire peut expulser ou supprimer un salon", async () => {
    const proprietaire = await register("Ivan");
    const creation = await api("POST", "/api/rooms", { token: proprietaire.token, body: { title: "Salon du propriétaire" } });
    assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
    const roomId = creation.data.room.id;
    const inviteCode = creation.data.inviteCode;
    assert.equal(typeof inviteCode, "string");
    const membre = await register("Judy", { "CF-Connecting-IP": "203.0.113.2" });
    const adhesion = await api("POST", `/api/invites/${inviteCode}/join`, { token: membre.token, body: {} });
    assert.equal(adhesion.status, 200, `adhésion au salon : ${JSON.stringify(adhesion.data)}`);
    assert.equal(adhesion.data.roomId, roomId);
    const expulsionRefusee = await api("POST", `/api/rooms/${roomId}/kick`, { token: membre.token, body: { userId: proprietaire.userId } });
    assert.equal(expulsionRefusee.status, 403);
    assert.equal(expulsionRefusee.data.error, "room_owner_only");
    const suppressionRefusee = await api("POST", `/api/rooms/${roomId}/delete`, { token: membre.token });
    assert.equal(suppressionRefusee.status, 403);
    assert.equal(suppressionRefusee.data.error, "room_owner_only");
    const expulsion = await api("POST", `/api/rooms/${roomId}/kick`, { token: proprietaire.token, body: { userId: membre.userId } });
    assert.equal(expulsion.status, 200);
    assert.equal(expulsion.data.ok, true);
    const lecture = await api("GET", `/api/rooms/${roomId}`, { token: membre.token });
    assert.equal(lecture.status, 404);
    assert.equal(lecture.data.error, "room_not_found");
  });
});

test("photo publiée par un membre, récupérable par un autre membre", async () => {
  const auteur = await register("Karl", { "CF-Connecting-IP": "203.0.113.4" });
  const creation = await api("POST", "/api/rooms", { token: auteur.token, body: { title: "Salon des photos" } });
  assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
  const roomId = creation.data.room.id;
  const inviteCode = creation.data.inviteCode;
  const membre = await register("Léa", { "CF-Connecting-IP": "203.0.113.3" });
  const adhesion = await api("POST", `/api/invites/${inviteCode}/join`, { token: membre.token, body: {} });
  assert.equal(adhesion.status, 200, `adhésion au salon : ${JSON.stringify(adhesion.data)}`);
  const photo = "data:image/jpeg;base64,aGVsbG8td29ybGQtdGVzdA==";
  const publication = await api("POST", `/api/rooms/${roomId}/posts`, {
    token: auteur.token,
    body: { kind: "photo", prompt: "Défi photo", answer: "PHOTO:local", photoData: photo },
  });
  assert.equal(publication.status, 201, `publication de la photo : ${JSON.stringify(publication.data)}`);
  assert.ok(publication.data.post.answer.startsWith("PHOTO:"), "la publication doit référencer la photo partagée");
  const lecture = await api("GET", `/api/rooms/${roomId}/photo-url?path=${encodeURIComponent(publication.data.post.answer.slice(6))}`, { token: membre.token });
  assert.equal(lecture.status, 200, `lecture de la photo par un autre membre : ${JSON.stringify(lecture.data)}`);
  assert.equal(lecture.data.url, photo);
});
