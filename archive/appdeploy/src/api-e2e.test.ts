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

describe("vérification d'e-mail et mot de passe oublié", () => {
  // Sans clé Resend configurée, l'envoi est simulé en mémoire : les e-mails
  // partent dans la boîte d'envoi de lib/mail.ts, sans appel réseau.
  async function outbox() {
    const mail = await import("../../../cloudflare/lib/mail.ts");
    return mail.testOutbox;
  }

  function extractToken(html: string, param: string): string {
    const match = html.match(new RegExp(`[?&]${param}=([A-Za-z0-9]+)`));
    assert.ok(match, `lien ${param} attendu dans l'e-mail`);
    return match[1] as string;
  }

  async function apiWithEnv(method: string, path: string, customEnv: unknown, options: { body?: unknown; token?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; data: Record<string, any> }> {
    const init: RequestInit = {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.headers ?? {}),
      },
    };
    if (options.body !== undefined) init.body = JSON.stringify(options.body);
    const request = new Request("https://test.local" + path, init);
    const response = await onRequest({ request, env: customEnv } as never);
    const text = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: response.status, data: data as Record<string, any> };
  }

  test("demande de vérification puis vérification par jeton", async () => {
    const { token, email } = await register("Véra", { "CF-Connecting-IP": "203.0.113.21" });
    const before = await api("GET", "/api/profile", { token });
    assert.equal(before.data.user.email_verified, false);
    const sent = await api("POST", "/api/auth/request-verification", { token });
    assert.equal(sent.status, 200, `demande de vérification : ${JSON.stringify(sent.data)}`);
    assert.equal(sent.data.ok, true);
    const box = await outbox();
    const mail = [...box].reverse().find((message) => message.to === email);
    assert.ok(mail, "l'e-mail de vérification doit être envoyé");
    const verifyToken = extractToken(mail.html, "verify");
    const verified = await api("GET", `/api/auth/verify?token=${verifyToken}`);
    assert.equal(verified.status, 200, `vérification : ${JSON.stringify(verified.data)}`);
    assert.equal(verified.data.ok, true);
    const after = await api("GET", "/api/profile", { token });
    assert.equal(after.data.user.email_verified, true);
    const reuse = await api("GET", `/api/auth/verify?token=${verifyToken}`);
    assert.equal(reuse.status, 400);
    assert.equal(reuse.data.error, "invalid_or_expired_token");
    const again = await api("POST", "/api/auth/request-verification", { token });
    assert.equal(again.status, 200);
    assert.equal(again.data.already_verified, true);
  });

  test("mot de passe oublié : demande, réinitialisation, nouvelle connexion", async () => {
    const { email } = await register("René", { "CF-Connecting-IP": "203.0.113.22" });
    const forgot = await api("POST", "/api/auth/forgot-password", { body: { email } });
    assert.equal(forgot.status, 200, `demande de réinitialisation : ${JSON.stringify(forgot.data)}`);
    const box = await outbox();
    const mail = [...box].reverse().find((message) => message.to === email);
    assert.ok(mail, "l'e-mail de réinitialisation doit être envoyé");
    const resetToken = extractToken(mail.html, "reset");
    const newPassword = "nouveau-mot-de-passe-123";
    const reset = await api("POST", "/api/auth/reset-password", { body: { token: resetToken, newPassword } });
    assert.equal(reset.status, 200, `réinitialisation : ${JSON.stringify(reset.data)}`);
    const login = await api("POST", "/api/auth/login", { body: { email, password: newPassword } });
    assert.equal(login.status, 200, `connexion avec le nouveau mot de passe : ${JSON.stringify(login.data)}`);
    const oldLogin = await api("POST", "/api/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(oldLogin.status, 401);
    const reuse = await api("POST", "/api/auth/reset-password", { body: { token: resetToken, newPassword: "encore-un-autre-mot-de-passe" } });
    assert.equal(reuse.status, 400);
    assert.equal(reuse.data.error, "invalid_or_expired_token");
  });

  test("mot de passe oublié pour une adresse inconnue ne révèle rien", async () => {
    const box = await outbox();
    const before = box.length;
    const response = await api("POST", "/api/auth/forgot-password", { body: { email: "inconnu@exemple.test" } });
    assert.equal(response.status, 200);
    assert.equal(response.data.ok, true);
    assert.equal(box.length, before, "aucun e-mail ne doit être envoyé pour une adresse inconnue");
  });

  test("jeton de réinitialisation expiré refusé", async () => {
    const { email } = await register("Emma", { "CF-Connecting-IP": "203.0.113.23" });
    await api("POST", "/api/auth/forgot-password", { body: { email } });
    const box = await outbox();
    const mail = [...box].reverse().find((message) => message.to === email);
    assert.ok(mail, "l'e-mail de réinitialisation doit être envoyé");
    const resetToken = extractToken(mail.html, "reset");
    const { digest } = await import("../../../cloudflare/lib/crypto.ts");
    await env.DB.prepare("UPDATE email_tokens SET expires_at = ? WHERE token_hash = ?").bind(0, await digest(resetToken)).run();
    const reset = await api("POST", "/api/auth/reset-password", { body: { token: resetToken, newPassword: "nouveau-mot-de-passe-123" } });
    assert.equal(reset.status, 400);
    assert.equal(reset.data.error, "invalid_or_expired_token");
  });

  test("Resend refuse l'envoi : erreur explicite, pas de faux succès", async () => {
    const failingEnv = { DB: createTestDb(), RESEND_API_KEY: "cle-test" };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: false,
      status: 403,
      json: async () => ({ message: "You can only send testing emails to your own email address" }),
    })) as unknown as typeof fetch;
    try {
      const email = uniqueEmail("resend");
      const registered = await apiWithEnv("POST", "/api/auth/register", failingEnv, { body: { email, name: "Resend", password: PASSWORD } });
      assert.equal(registered.status, 201, `inscription : ${JSON.stringify(registered.data)}`);
      const forgot = await apiWithEnv("POST", "/api/auth/forgot-password", failingEnv, { body: { email } });
      assert.equal(forgot.status, 502, `refus Resend : ${JSON.stringify(forgot.data)}`);
      assert.equal(forgot.data.error, "email_not_deliverable");
      assert.ok(String(forgot.data.message).includes("domaine vérifié"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
