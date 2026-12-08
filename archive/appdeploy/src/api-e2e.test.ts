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

test("progression collective : un membre silencieux voit les moments du groupe", async () => {
  // Lot B : les déblocages sont pilotés côté client par le compteur collectif
  // (tous les posts du salon). Ce test vérifie le prérequis côté API : un
  // membre qui n'a rien publié voit quand même l'intégralité des moments du
  // groupe, donc les mêmes déblocages que les autres.
  const auteur = await register("Mona", { "CF-Connecting-IP": "203.0.113.31" });
  const creation = await api("POST", "/api/rooms", { token: auteur.token, body: { title: "Salon collectif" } });
  assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
  const roomId = creation.data.room.id;
  const inviteCode = creation.data.inviteCode;
  const silencieux = await register("Nino", { "CF-Connecting-IP": "203.0.113.32" });
  const adhesion = await api("POST", `/api/invites/${inviteCode}/join`, { token: silencieux.token, body: {} });
  assert.equal(adhesion.status, 200, `adhésion au salon : ${JSON.stringify(adhesion.data)}`);
  for (let i = 1; i <= 12; i++) {
    const publication = await api("POST", `/api/rooms/${roomId}/posts`, {
      token: auteur.token,
      body: { kind: "question", prompt: `Question ${i}`, answer: `Réponse ${i}` },
    });
    assert.equal(publication.status, 201, `publication ${i} : ${JSON.stringify(publication.data)}`);
  }
  const lecture = await api("GET", `/api/rooms/${roomId}`, { token: silencieux.token });
  assert.equal(lecture.status, 200, `lecture du salon par le membre silencieux : ${JSON.stringify(lecture.data)}`);
  assert.equal(lecture.data.postsTotal, 12, "le compteur collectif doit compter les 12 moments du groupe");
  assert.equal(lecture.data.posts.length, 12);
  assert.equal(lecture.data.posts.filter((post: any) => post.userId === silencieux.userId).length, 0, "le membre silencieux n'a rien publié");
  assert.equal(lecture.data.posts.filter((post: any) => post.userId === auteur.userId).length, 12);
});

test("photo conservée au musée : photoPath enregistré et lisible par un autre membre", async () => {
  // Lot A2 : sans photoPath, le musée ne pouvait afficher la photo que si la
  // publication source était encore dans la page chargée, et affichait sinon
  // un texte de repli trompeur au lieu de l'image.
  const auteur = await register("Omar", { "CF-Connecting-IP": "203.0.113.33" });
  const creation = await api("POST", "/api/rooms", { token: auteur.token, body: { title: "Salon du musée" } });
  assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
  const roomId = creation.data.room.id;
  const inviteCode = creation.data.inviteCode;
  const membre = await register("Pia", { "CF-Connecting-IP": "203.0.113.34" });
  const adhesion = await api("POST", `/api/invites/${inviteCode}/join`, { token: membre.token, body: {} });
  assert.equal(adhesion.status, 200, `adhésion au salon : ${JSON.stringify(adhesion.data)}`);
  const photo = "data:image/jpeg;base64,aGVsbG8td29ybGQtdGVzdA==";
  const publication = await api("POST", `/api/rooms/${roomId}/posts`, {
    token: auteur.token,
    body: { kind: "photo", prompt: "Défi photo", answer: "PHOTO:local", photoData: photo },
  });
  assert.equal(publication.status, 201, `publication de la photo : ${JSON.stringify(publication.data)}`);
  const postId = publication.data.post.id;
  assert.ok(publication.data.post.answer.startsWith("PHOTO:"), "la publication doit référencer la photo partagée");
  const conservation = await api("POST", `/api/rooms/${roomId}/museum`, { token: auteur.token, body: { postId } });
  assert.equal(conservation.status, 201, `conservation au musée : ${JSON.stringify(conservation.data)}`);
  assert.equal(conservation.data.memory.sourcePostId, postId);
  assert.equal(conservation.data.memory.photoPath, publication.data.post.answer.slice(6), "le musée doit enregistrer la référence de la photo");
  const musee = await api("GET", `/api/rooms/${roomId}/museum`, { token: membre.token });
  assert.equal(musee.status, 200, `lecture du musée par un autre membre : ${JSON.stringify(musee.data)}`);
  const souvenir = musee.data.memories.find((memory: any) => memory.sourcePostId === postId);
  assert.ok(souvenir, "le souvenir doit être visible par un autre membre");
  assert.equal(souvenir.photoPath, publication.data.post.answer.slice(6));
  const lecturePhoto = await api("GET", `/api/rooms/${roomId}/photo-url?path=${encodeURIComponent(souvenir.photoPath)}`, { token: membre.token });
  assert.equal(lecturePhoto.status, 200, `lecture de la photo du musée par un autre membre : ${JSON.stringify(lecturePhoto.data)}`);
  assert.equal(lecturePhoto.data.url, photo);
});

describe("paquet « Notre groupe » (lot G)", () => {
  // Génération dynamique : les emplacements {prénom} sont remplis à l'exécution
  // avec les pseudos des membres du salon — jamais de noms inventés.
  async function roomWithTwoMembers(): Promise<{ roomId: string; inviteCode: string; alice: { token: string; userId: string }; bob: { token: string; userId: string } }> {
    const alice = await register("Alice", { "CF-Connecting-IP": "203.0.113.31" });
    const creation = await api("POST", "/api/rooms", { token: alice.token, body: { title: "Salon Notre groupe" } });
    assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
    const roomId = creation.data.room.id;
    const inviteCode = creation.data.inviteCode;
    const bob = await register("Bob", { "CF-Connecting-IP": "203.0.113.32" });
    const adhesion = await api("POST", `/api/invites/${inviteCode}/join`, { token: bob.token, body: {} });
    assert.equal(adhesion.status, 200, `adhésion de Bob : ${JSON.stringify(adhesion.data)}`);
    return { roomId, inviteCode, alice, bob };
  }

  test("ajout et liste : le modèle garde son emplacement {prénom}", async () => {
    const { roomId, alice, bob } = await roomWithTwoMembers();
    const created = await api("POST", `/api/rooms/${roomId}/custom-questions`, {
      token: alice.token,
      body: { text: "Qu’est-ce que {prénom} n’oserait jamais avouer ?" },
    });
    assert.equal(created.status, 201, `ajout de la question : ${JSON.stringify(created.data)}`);
    assert.equal(typeof created.data.question.id, "string");
    assert.equal(created.data.question.text, "Qu’est-ce que {prénom} n’oserait jamais avouer ?");
    assert.equal(created.data.question.authorName, "Alice");

    const listed = await api("GET", `/api/rooms/${roomId}/custom-questions`, { token: bob.token });
    assert.equal(listed.status, 200, `liste des questions : ${JSON.stringify(listed.data)}`);
    assert.equal(listed.data.questions.length, 1);
    assert.equal(listed.data.questions[0].text, "Qu’est-ce que {prénom} n’oserait jamais avouer ?");
  });

  test("validation : texte trop court, vide ou trop long refusé", async () => {
    const { roomId, alice } = await roomWithTwoMembers();
    for (const text of ["ab", "", "   ", "x".repeat(241)]) {
      const { status, data } = await api("POST", `/api/rooms/${roomId}/custom-questions`, { token: alice.token, body: { text } });
      assert.equal(status, 400, `texte invalide ${JSON.stringify(text.slice(0, 10))} : ${JSON.stringify(data)}`);
      assert.equal(data.error, "custom_question_invalid");
    }
  });

  test("permissions : membre seulement, suppression auteur ou propriétaire", async () => {
    const { roomId, alice, bob } = await roomWithTwoMembers();
    const carol = await register("Carol", { "CF-Connecting-IP": "203.0.113.33" });
    const sansAuth = await api("GET", `/api/rooms/${roomId}/custom-questions`);
    assert.equal(sansAuth.status, 401);
    assert.equal(sansAuth.data.error, "authentication_required");
    const nonMembre = await api("GET", `/api/rooms/${roomId}/custom-questions`, { token: carol.token });
    assert.equal(nonMembre.status, 403);
    assert.equal(nonMembre.data.error, "room_access_denied");
    const ajoutNonMembre = await api("POST", `/api/rooms/${roomId}/custom-questions`, { token: carol.token, body: { text: "Une question d’une non-membre ?" } });
    assert.equal(ajoutNonMembre.status, 403);

    const questionAlice = await api("POST", `/api/rooms/${roomId}/custom-questions`, { token: alice.token, body: { text: "Question d’Alice pour le groupe ?" } });
    assert.equal(questionAlice.status, 201);
    const questionBob = await api("POST", `/api/rooms/${roomId}/custom-questions`, { token: bob.token, body: { text: "Question de Bob pour le groupe ?" } });
    assert.equal(questionBob.status, 201);

    const suppressionRefusee = await api("DELETE", `/api/rooms/${roomId}/custom-questions/${questionAlice.data.question.id}`, { token: bob.token });
    assert.equal(suppressionRefusee.status, 403);
    assert.equal(suppressionRefusee.data.error, "custom_question_delete_denied");
    const suppressionInconnue = await api("DELETE", `/api/rooms/${roomId}/custom-questions/question-inconnue`, { token: alice.token });
    assert.equal(suppressionInconnue.status, 404);
    assert.equal(suppressionInconnue.data.error, "custom_question_not_found");
    // Le propriétaire peut supprimer la question d'un autre membre (modération).
    const suppressionProprietaire = await api("DELETE", `/api/rooms/${roomId}/custom-questions/${questionBob.data.question.id}`, { token: alice.token });
    assert.equal(suppressionProprietaire.status, 200);
    assert.equal(suppressionProprietaire.data.ok, true);
    // L'auteur peut supprimer sa propre question.
    const suppressionAuteur = await api("DELETE", `/api/rooms/${roomId}/custom-questions/${questionAlice.data.question.id}`, { token: alice.token });
    assert.equal(suppressionAuteur.status, 200);
    const listed = await api("GET", `/api/rooms/${roomId}/custom-questions`, { token: alice.token });
    assert.equal(listed.data.questions.length, 0);
  });

  test("génération dynamique à 2 comptes : les pseudos injectés sont ceux du salon", async () => {
    const { buildCustomDeck, resolveCustomPrompt, GENERIC_MEMBER } = await import("./custom-questions.ts");
    const { roomId, alice, bob } = await roomWithTwoMembers();
    const template = "Qu’est-ce que {prénom} n’oserait jamais avouer ?";
    const added = await api("POST", `/api/rooms/${roomId}/custom-questions`, { token: alice.token, body: { text: template } });
    assert.equal(added.status, 201);
    const listed = await api("GET", `/api/rooms/${roomId}/custom-questions`, { token: bob.token });
    const stored = listed.data.questions[0];
    assert.equal(stored.text, template, "le modèle stocké garde son emplacement");
    const members = [
      { userId: alice.userId, name: "Alice" },
      { userId: bob.userId, name: "Bob" },
    ];
    // Vue par Alice : elle ne se vise pas elle-même, c'est le pseudo de Bob qui apparaît.
    const vueParAlice = resolveCustomPrompt(stored.text, members, `${roomId}:${stored.id}:0`, alice.userId);
    assert.equal(vueParAlice, "Qu’est-ce que Bob n’oserait jamais avouer ?");
    assert.ok(!vueParAlice.includes("{prénom}"), "aucun emplacement ne doit rester");
    // Vue par Bob : c'est le pseudo d'Alice qui apparaît.
    const vueParBob = resolveCustomPrompt(stored.text, members, `${roomId}:${stored.id}:0`, bob.userId);
    assert.equal(vueParBob, "Qu’est-ce que Alice n’oserait jamais avouer ?");
    // Aucun nom inventé : seules les pseudos des membres du salon apparaissent.
    for (const resolved of [vueParAlice, vueParBob]) {
      assert.ok(!/Jonathan|Kirito|Toki|Sarah|Marc|Julie/.test(resolved), `nom inventé dans « ${resolved} »`);
    }
    // Deux emplacements → deux membres distincts, même à 2 membres : le
    // tirage se fait sans remise sur tout le salon (la personne qui tire
    // peut être visée), pour ne jamais viser deux fois la même personne.
    const deux = resolveCustomPrompt("Que diraient {prénom} et {prénom} l’un de l’autre ?", members, `${roomId}:deux`, alice.userId);
    assert.ok(deux.includes("Alice") && deux.includes("Bob"), `deux emplacements, deux membres distincts attendus : « ${deux} »`);
    for (let i = 0; i < 20; i += 1) {
      const tirage = resolveCustomPrompt("Que diraient {prénom} et {prénom} l’un de l’autre ?", members, `${roomId}:deux-${i}`, alice.userId);
      assert.ok(tirage.includes("Alice") && tirage.includes("Bob"), `sans remise attendu sur 20 graines : « ${tirage} »`);
    }
    // Salon à un seul membre : repli générique, sans casser le tirage.
    const seul = resolveCustomPrompt(template, [{ userId: alice.userId, name: "Alice" }], `${roomId}:seul`, alice.userId);
    assert.equal(seul, `Qu’est-ce que ${GENERIC_MEMBER} n’oserait jamais avouer ?`);
    const vide = resolveCustomPrompt(template, [], `${roomId}:vide`);
    assert.ok(vide.includes(GENERIC_MEMBER));
    // Question sans emplacement : renvoyée telle quelle.
    assert.equal(resolveCustomPrompt("Une question pour tout le monde ?", members, "cle"), "Une question pour tout le monde ?");
    // Le paquet complet : aucun emplacement ne survit au tirage.
    const templates = Array.from({ length: 8 }, (_, i) => ({ id: `q${i}`, text: `Question ${i} pour {prénom} ?` }));
    const deck = buildCustomDeck(templates, members, roomId);
    assert.equal(deck.length, 8);
    for (const card of deck) {
      assert.ok(!card.includes("{prénom}") && !card.includes("[Prénom]"), `emplacement restant dans « ${card} »`);
      assert.ok(card.includes("Alice") || card.includes("Bob"), `pseudo du salon attendu dans « ${card} »`);
    }
  });

  test("tirage équilibré : pas toujours le même membre, pas toujours le propriétaire", async () => {
    const { pickMembers } = await import("./custom-questions.ts");
    const members = ["Alice", "Bob", "Carol", "Dave"];
    const counts = new Map<string, number>();
    for (let i = 0; i < 200; i += 1) {
      const [picked] = pickMembers(members, 1, `salon-test:question-${i}`);
      counts.set(picked, (counts.get(picked) || 0) + 1);
    }
    // Chaque membre doit être tiré régulièrement : entre 15 % et 40 % des
    // 200 tirages (tirage uniforme attendu : 25 % chacun). Le propriétaire
    // (premier membre, Alice) n'a aucun avantage sur les autres.
    for (const member of members) {
      const count = counts.get(member) || 0;
      assert.ok(count >= 30 && count <= 80, `${member} tiré ${count} fois sur 200 — tirage déséquilibré : ${JSON.stringify([...counts])}`);
    }
    // Tirage de 2 membres : toujours distincts.
    for (let i = 0; i < 20; i += 1) {
      const picked = pickMembers(members, 2, `salon-test:paire-${i}`);
      assert.equal(picked.length, 2);
      assert.notEqual(picked[0], picked[1], `membres distincts attendus, obtenus : ${picked.join(", ")}`);
    }
  });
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

describe("lien d'invitation direct ?invite=CODE (lot D1)", () => {
  // Le client s'appuie sur deux routes existantes, sans nouveau système de
  // codes : l'aperçu public GET /api/invites/:code (nom du salon, sans
  // authentification) et l'adhésion POST /api/invites/:code/join. Ces tests
  // verrouillent le contrat dont dépend le parcours « ouvrir le lien →
  // s'inscrire → arriver dans le salon sans ressaisir le code ».

  test("aperçu public d'une invitation valide : titre du salon, sans authentification", async () => {
    const { token } = await register("Nina", { "CF-Connecting-IP": "203.0.113.31" });
    const creation = await api("POST", "/api/rooms", { token, body: { title: "Salon de l'invitation" } });
    assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
    const inviteCode = creation.data.inviteCode as string;

    const preview = await api("GET", `/api/invites/${inviteCode}`);
    assert.equal(preview.status, 200, `aperçu de l'invitation : ${JSON.stringify(preview.data)}`);
    assert.equal(preview.data.status, "open");
    assert.equal(preview.data.room.title, "Salon de l'invitation");
    assert.equal(preview.data.room.id, creation.data.room.id);
  });

  test("code inconnu : 404 invite_not_found, à l'aperçu comme à l'adhésion", async () => {
    const preview = await api("GET", "/api/invites/CODEINCONNU1234");
    assert.equal(preview.status, 404, `aperçu d'un code inconnu : ${JSON.stringify(preview.data)}`);
    assert.equal(preview.data.error, "invite_not_found");

    const { token } = await register("Omar", { "CF-Connecting-IP": "203.0.113.32" });
    const adhesion = await api("POST", "/api/invites/CODEINCONNU1234/join", { token, body: {} });
    assert.equal(adhesion.status, 404, `adhésion avec un code inconnu : ${JSON.stringify(adhesion.data)}`);
    assert.equal(adhesion.data.error, "invite_not_found");
  });

  test("invitation expirée : 404 invite_not_found, à l'aperçu comme à l'adhésion", async () => {
    const { token } = await register("Paul", { "CF-Connecting-IP": "203.0.113.33" });
    const creation = await api("POST", "/api/rooms", { token, body: { title: "Salon expiré" } });
    assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
    const inviteCode = creation.data.inviteCode as string;
    // Expiration dans le passé (1 ms après l'époque : valeur passée mais
    // non nulle — la route traite un expires_at nul comme « sans expiration »).
    await env.DB.prepare("UPDATE invites SET expires_at = ? WHERE code = ?").bind(1, inviteCode).run();

    const preview = await api("GET", `/api/invites/${inviteCode}`);
    assert.equal(preview.status, 404, `aperçu d'une invitation expirée : ${JSON.stringify(preview.data)}`);
    assert.equal(preview.data.error, "invite_not_found");

    const membre = await register("Quinn", { "CF-Connecting-IP": "203.0.113.34" });
    const adhesion = await api("POST", `/api/invites/${inviteCode}/join`, { token: membre.token, body: {} });
    assert.equal(adhesion.status, 404, `adhésion avec une invitation expirée : ${JSON.stringify(adhesion.data)}`);
    assert.equal(adhesion.data.error, "invite_not_found");
  });

  test("parcours complet : inscription puis adhésion avec le code du lien, sans le ressaisir", async () => {
    const proprietaire = await register("Rosa", { "CF-Connecting-IP": "203.0.113.35" });
    const creation = await api("POST", "/api/rooms", { token: proprietaire.token, body: { title: "Salon des nouveaux" } });
    assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
    const roomId = creation.data.room.id as string;
    const inviteCode = creation.data.inviteCode as string;

    // Le nouvel arrivant ouvre ?invite=CODE : l'aperçu lui montre le salon.
    const preview = await api("GET", `/api/invites/${inviteCode}`);
    assert.equal(preview.status, 200);
    assert.equal(preview.data.room.title, "Salon des nouveaux");

    // Il s'inscrit (la vérification d'e-mail reste non bloquante), puis le
    // client rejoint avec le code gardé depuis l'URL — sans le ressaisir.
    const nouvelArrivant = await register("Sam", { "CF-Connecting-IP": "203.0.113.36" });
    const adhesion = await api("POST", `/api/invites/${inviteCode}/join`, { token: nouvelArrivant.token, body: {} });
    assert.equal(adhesion.status, 200, `adhésion via le lien : ${JSON.stringify(adhesion.data)}`);
    assert.equal(adhesion.data.roomId, roomId);

    const lecture = await api("GET", `/api/rooms/${roomId}`, { token: nouvelArrivant.token });
    assert.equal(lecture.status, 200, `lecture du salon après adhésion : ${JSON.stringify(lecture.data)}`);
    assert.equal(lecture.data.members.length, 2);
    assert.ok(lecture.data.members.some((membre: any) => membre.userId === nouvelArrivant.userId), "le nouvel arrivant doit être membre du salon");
  });

  test("déjà membre : rejoindre à nouveau réussit, sans doublon", async () => {
    const proprietaire = await register("Tara", { "CF-Connecting-IP": "203.0.113.37" });
    const creation = await api("POST", "/api/rooms", { token: proprietaire.token, body: { title: "Salon des retours" } });
    assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
    const roomId = creation.data.room.id as string;
    const inviteCode = creation.data.inviteCode as string;
    const membre = await register("Ugo", { "CF-Connecting-IP": "203.0.113.38" });

    const premiere = await api("POST", `/api/invites/${inviteCode}/join`, { token: membre.token, body: {} });
    assert.equal(premiere.status, 200);
    const seconde = await api("POST", `/api/invites/${inviteCode}/join`, { token: membre.token, body: {} });
    assert.equal(seconde.status, 200, `deuxième adhésion : ${JSON.stringify(seconde.data)}`);
    assert.equal(seconde.data.roomId, roomId);

    const lecture = await api("GET", `/api/rooms/${roomId}`, { token: proprietaire.token });
    assert.equal(lecture.status, 200);
    assert.equal(lecture.data.members.length, 2, "le membre ne doit apparaître qu'une fois");
  });

  test("adhésion sans authentification refusée", async () => {
    const { token } = await register("Vera", { "CF-Connecting-IP": "203.0.113.39" });
    const creation = await api("POST", "/api/rooms", { token, body: { title: "Salon fermé" } });
    assert.equal(creation.status, 201, `création du salon : ${JSON.stringify(creation.data)}`);
    const adhesion = await api("POST", `/api/invites/${creation.data.inviteCode}/join`, { body: {} });
    assert.equal(adhesion.status, 401, `adhésion sans jeton : ${JSON.stringify(adhesion.data)}`);
    assert.equal(adhesion.data.error, "authentication_required");
  });
});
