import { useCallback, useEffect, useRef, useState } from 'react';
import { api, auth, deleteAccount, forgotPassword, invitesClient, profile, requestVerificationEmail, resetPassword, verifyEmail, ws } from './cloudflare-client';
import type { AuthUser, UserProfile } from './cloudflare-client';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Camera,
  Check,
  ChevronRight,
  Copy,
  Crown,
  DoorOpen,
  Heart,
  HelpCircle,
  Link2,
  LogIn,
  MessageCircle,
  Music,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Users,
  Vote,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { LockKeyhole } from 'lucide-react';
import Grimoire from './Grimoire';
import { Onboarding } from './onboarding';
import { shouldShowOnboarding } from './onboarding-logic';
import type { OnboardingChoice } from './onboarding';
import { countAnsweredForPrompt, countOnline, isOnline } from './presence';
import { islandGrowthLevel as calcIslandGrowthLevel, momentsToNextLevel } from './island';
import { progressionStages, unlockedStageIds, nextLockedStage } from './progression';
import { buildCustomDeck } from './custom-questions';
import { formatWeekRange, highlightOfWeek, weeklyQuestion } from './weekly';
import type { CustomQuestion } from './custom-questions';
import { usePwaInstall } from './pwa';
import { computeWhatsNew, formatWhatsNewLabel } from './whats-new';
import type { WhatsNewSnapshot } from './whats-new';

type Room = { id: string; title: string; ownerId: string; createdAt: number; memberCount?: number; interactionCount?: number };
type Post = {
  id: string;
  roomId: string;
  userId: string;
  name: string;
  kind: string;
  prompt: string;
  answer: string;
  targetId?: string;
  createdAt: number;
};

// Photos partagées : stockées dans la base D1 du salon (base64, JPEG ≤ 900 px).
// Les anciennes photos « PHOTO:local » restent lues dans IndexedDB en repli.
const LOCAL_PHOTO_DB = 'entre-nous-photos';
function openPhotoDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LOCAL_PHOTO_DB, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('photos'); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
// (saveLocalPhoto retiré : les nouvelles photos sont partagées via D1.)
async function loadLocalPhoto(postId: string): Promise<string | null> {
  const db = await openPhotoDb();
  return new Promise((resolve) => {
    const request = db.transaction('photos', 'readonly').objectStore('photos').get(postId);
    request.onsuccess = () => { db.close(); resolve(typeof request.result === 'string' ? request.result : null); };
    request.onerror = () => { db.close(); resolve(null); };
  });
}
async function resizePhoto(dataUrl: string, maxSide = 900): Promise<string> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.75);
}
type MuseumMemory = { id: string; roomId: string; userId: string; name: string; kind: string; title: string; text: string; sourcePostId?: string; photoPath?: string; createdAt: number };
type Member = { userId: string; name: string; joinedAt: number; bio?: string; color?: string; lastSeenAt?: number | null };
type PostReaction = { id: string; postId: string; userId: string; name: string; emoji: string; createdAt: number };
type PostComment = { id: string; postId: string; userId: string; name: string; text: string; createdAt: number };
const POSTS_PAGE_SIZE = 30;

type RoomData = { room: Room; members: Member[]; posts: Post[]; postsTotal?: number; postsHasMore?: boolean; reactions: PostReaction[]; comments: PostComment[]; whatsNew?: WhatsNewSnapshot };
type SecretMission = { id: string; roomId: string; userId: string; text: string; completed: boolean; assignedAt: number; completedAt?: number };
type SecretRole = { id: string; roomId: string; userId: string; title: string; text: string; completed: boolean; assignedAt: number; completedAt?: number };
type GroupVote = { round: { id: string; roomId: string; prompt: string; status: 'open' | 'revealed'; createdAt: number } | null; voteCount: number; predictionCount: number; totalMembers: number; participantIds: string[]; isParticipant: boolean; myVoteTargetId: string | null; myPredictionTargetId: string | null; correctPredictionCount: number; results: { userId: string; name: string; count: number; predictedCount: number; correctPredictors: string[] }[] };

type WhisperMessage = { id: string; kind: 'compliment' | 'confession' | 'question'; text: string; createdAt: number; isMine: boolean; guessCount: number; totalGuessers: number; myGuessTargetId: string | null; authorRevealed: boolean; authorName: string | null; results: { userId: string; name: string; count: number }[] };
type DuoChallenge = { round: { id: string; createdAt: number } | null; assignment: { id: string; roundId: string; partnerId: string | null; partnerName: string; missionText: string; completed: boolean } | null; partnerCompleted: boolean; roundComplete: boolean; completedCount: number; totalMembers: number };
const groupVotePrompts = [
  'Qui serait le plus susceptible de disparaître pendant 3 jours sans donner de nouvelles ?',
  'Qui garderait un secret même sous une pression énorme ?',
  'Qui pourrait tout quitter pour partir vivre à l’étranger ?',
  'Qui tomberait amoureux·se le plus vite dans une situation improbable ?',
  'Qui serait le meilleur pour improviser un plan complètement fou ?',
  'Qui cache probablement le plus de choses derrière son calme ?',
  'Qui serait capable de devenir célèbre sans le vouloir ?',
  'Qui ferait le premier pas dans une situation romantique ?',
  'Qui donnerait le meilleur conseil, même à 3 heures du matin ?',
  'Qui pourrait faire rire tout le monde dans le pire moment ?'
];

const decks: Record<string, string[]> = {
  question: [
    'Quelle petite chose peut instantanément te mettre de bonne humeur ?',
    'De quoi es-tu secrètement très fier ou fière ?',
    'Quel souvenir aimerais-tu revivre une seule fois ?',
    'Qu’est-ce que les gens comprennent rarement à ton sujet ?',
    'Quelle qualité apprécies-tu le plus chez un ami ?',
    'Quelle est la chose la plus spontanée que tu aies faite ?',
    'À quel moment te sens-tu vraiment toi-même ?',
    'Quel rêve as-tu un peu peur de dire à voix haute ?',
    'Quel green flag te fait craquer ?',
    'As-tu déjà eu un crush sur quelqu’un malgré le fait que c’était une mauvaise idée ?',
    'Tu craques pour une voix, un regard, un humour ou une attention ?',
    'Quelle est ta plus grande faiblesse quand tu flirtes ?',
    'Quel type de personne te plaît même si ce n’est pas ton meilleur choix ?',
    'As-tu déjà envoyé un message juste pour provoquer une réaction ?',
    'Tension qui dure des semaines ou aveu direct ?',
  ],
  dilemma: [
    'Tu peux connaître la vérité sur une personne ici, mais elle saura que tu as demandé. Tu le fais ?',
    'Un mois sans téléphone ou un mois sans voir tes amis : tu choisis quoi ?',
    'Tu préfères entendre ce que les gens pensent vraiment de toi ou ne jamais le savoir ?',
    'Tu peux revivre un seul jour de ta vie ou découvrir une journée de ton futur. Tu choisis quoi ?',
    'Dire toujours la vérité ou ne plus jamais pouvoir expliquer tes choix ?',
    'Montrer ton dernier DM à tes amis ou raconter ton dernier crush caché ?',
    'Flirt pendant 30 secondes ou avoue une attirance passée ?',
    'Pose une question flirt à quelqu’un ici (passer est permis).',
    'Connaître les intentions de ton crush ou garder le mystère ?',
    'Date parfait sans étincelle ou étincelle incroyable et date chaotique ?',
    'Révéler ton type ou le dernier compliment qui t’a fait rougir ?',
  ],
  vote: [
    'Qui serait capable de partir en voyage sur un coup de tête ?',
    'Qui garderait le mieux un secret ?',
    'Qui survivrait le plus longtemps sur une île déserte ?',
    'Qui pourrait devenir célèbre sans le vouloir ?',
    'Qui est le plus susceptible de rire au pire moment ?',
    'Qui séduit sans s’en rendre compte ?',
    'Qui serait le meilleur flirt par messages ?',
    'Avec qui ferait-on le meilleur date improvisé ?',
    'Qui rougit le plus facilement quand on le complimente ?',
    'Qui pourrait avoir un crush secret dans cette pièce ?',
    'Qui ferait le premier pas ?',
    'Qui a l’énergie d’un personnage de comédie romantique ?',
    'Qui ferait un grand changement de vie sans prévenir ?',
    'Qui a un talent que personne ne soupçonne ?',
  ],
  photo: [
    'Photographie un objet qui raconte une anecdote sur toi.',
    'Prends une photo qui représente ton humeur actuelle.',
    'Montre en photo un endroit où tu te sens bien.',
    'Fais une photo avec la couleur qui te représente le mieux.',
    'Selfie avec ton expression quand tu reçois un message de ton crush.',
    'Photographie un détail qui représente ton style de date idéal.',
    'Portrait façon affiche de film romantique, solo ou avec volontaires.',
    'Reconstitue en photo une scène de flirt gênante imaginable.',
  ],
};

const deepDecks: Record<string, string[]> = {
 question:['Quelle blessure caches-tu derrière une qualité que les autres admirent ?','Quand as-tu eu besoin d’aide sans oser la demander ?','Quelle version de toi essaies-tu de laisser derrière toi ?','Quel compliment aimerais-tu recevoir et que tu n’entends jamais ?','De quoi as-tu peur qu’on se rende compte à ton sujet ?','Quand t’es-tu senti·e vraiment choisi·e ?','Quel pardon n’as-tu jamais réussi à demander ou à donner ?','Qu’est-ce qui te manque, même si tu prétends que non ?','Quelle personne a changé ta vision du monde sans le savoir ?','Que dirais-tu à ton toi de 15 ans ?','Qu’aimerais-tu que tes amis remarquent sans avoir à le demander ?','Quel rôle joues-tu dans un groupe et est-ce celui que tu veux ?','Quel message as-tu écrit, relu dix fois puis jamais envoyé ?','Quel red flag reconnais-tu chez toi ?'],
 dilemma:['Réparer une relation par une vérité douloureuse ou garder la paix avec un mensonge ?','Être aimé·e pour une version fausse de toi ou moins aimé·e mais compris·e ?','Une dernière soirée avec une personne perdue ou une première soirée avec ton futur toi ?','Lire un message jamais envoyé par quelqu’un ici ou écrire le tien sans le reprendre ?','Savoir exactement quand une relation prendra fin ou ne jamais connaître sa fin ?','Effacer un regret et le souvenir de la personne qui t’a appris quelque chose ?','Une excuse sincère dix ans trop tard ou aucune excuse mais une vraie réparation ?','Qui mérite une seconde chance : quelqu’un qui t’a blessé·e ou toi-même ?','Dire ce que tu ressens à la personne concernée ce soir ou garder ça pour toi ?','Être confronté·e à tes angles morts ou continuer à ne pas les voir ?','Ghosting sans explication ou vérité brutalement honnête ?'],
 vote:['Qui donne l’impression d’aller bien même quand ça ne va pas ?','Avec qui pourrais-tu parler jusqu’au lever du soleil ?','Qui semble avoir une histoire que tu aimerais connaître ?','Qui sait écouter sans essayer de réparer ?','Qui est difficile à cerner, dans le bon sens ?','Qui t’a inspiré·e sans le savoir ?'],
 photo:['Photographie un objet gardé uniquement pour sa valeur sentimentale.','Montre une image d’un chapitre de vie que tu as refermé.','Photographie un détail qui te fait te sentir en sécurité.','Faites un portrait de groupe qui représente votre amitié sans poser normalement.','Photographie quelque chose que tu aimerais retrouver dans cinq ans.']
};
// Spicy, pour adultes uniquement : désir, fantasmes, corps, expériences,
// audaces, lieux, jeux — direct et joueur, jamais pornographique explicite.
// Chacun peut passer une carte à tout moment (bouton « Passer cette carte ») ;
// les cartes les plus sensibles le rappellent dans leur texte.
const spicyDecks: Record<string, string[]> = {
  question: [
    'Si tu devais choisir un seul scénario à vivre une fois, sans conséquence : lequel ? (tu peux passer)',
    'C’est quoi, pour toi, le moment exact où le désir bascule : un regard, une voix, une odeur, un geste ?',
    'Quel est l’endroit le plus inattendu où tu as déjà eu envie de quelqu’un ? (tu peux passer)',
    'Tu préfères qu’on te désire pour ton corps, ta voix, ton assurance ou ton côté interdit ?',
    'Raconte la fois où tu as failli craquer — et ce qui t’a retenu·e. (tu peux passer)',
    'Une chambre d’hôtel, une plage la nuit, une voiture garée, un ascenseur : quel décor te fait le plus fantasmer ? (tu peux passer)',
    'Qu’est-ce qui t’excite le plus : être désiré·e, désirer, ou jouer avec les deux ?',
    'Décris la tension parfaite : combien de temps, où, et ce qui la fait monter d’un cran.',
    'Quel vêtement — ou quelle absence de vêtement — te met le plus en confiance quand tu veux séduire ?',
    'Tu as déjà rêvé de quelqu’un ici, ou d’un·e ami·e, d’une façon qui t’a surpris·e ? (tu peux passer)',
    'Quel est le compliment le plus osé qu’on t’ait fait — et qu’est-ce qu’il t’a fait ressentir ?',
    'C’est quoi ton signal secret, celui qui dit « j’ai envie de toi » sans un mot ?',
    'Quelle est la chose la plus audacieuse que tu aies faite pour quelqu’un qui te plaisait ? (tu peux passer)',
    'Un baiser volé, une main qui s’attarde, un regard qui ne lâche pas : qu’est-ce qui te fait perdre la tête ?',
    'Quel est ton décor idéal pour une première nuit avec quelqu’un — et pourquoi celui-là ? (tu peux passer)',
    'Tu fantasmes plutôt sur la lenteur, la surprise, l’interdit ou le jeu de pouvoir ? (tu peux passer)',
    'Quelle est la dernière fois que tu as senti le désir monter sans prévenir — et dans quel contexte ? (tu peux passer)',
    'Qu’est-ce que tu aimerais qu’on ose te proposer, un soir, sans détour ? (tu peux passer)',
    'Quel rôle tu joues quand tu séduis : celui ou celle qui mène, qui provoque, ou qui se laisse prendre au jeu ?',
    'C’est quoi, pour toi, la différence entre une nuit qu’on oublie et une nuit qu’on n’oublie jamais ?',
  ], // 20
  dilemma: [
    'Une nuit torride et sans lendemain, ou une tension qui monte pendant des semaines avant d’exploser ?',
    'Tout avouer de tes envies dès le premier soir, ou n’en lâcher qu’un bout à la fois ?',
    'Être celui ou celle qui mène, ou celui ou celle qui se laisse mener — et pourquoi ?',
    'Un fantasme réalisé une fois, ou le même fantasme gardé intact pour toujours ?',
    'Séduire en public sous les regards, ou en secret, loin de tout le monde ?',
    'Un message explicite à minuit, ou un regard brûlant en pleine journée ?',
    'Le désir qui explose tout de suite, ou celui qu’on fait durer jusqu’à ne plus tenir ?',
    'Avouer ton fantasme le plus osé au groupe, ou l’écrire anonymement pour qu’on le lise à voix haute ? (passer est permis)',
    'Une première fois lente et douce, ou une première fois intense et sans retenue ?',
    'L’interdit qui excite, ou la complicité qui rassure — tu choisis quoi quand tu dois choisir ?',
    'Un baiser qui dure des heures, ou des baisers volés partout, tout le temps ?',
    'Être désiré·e par quelqu’un qui te connaît par cœur, ou par un·e inconnu·e qui ne sait rien de toi ?',
    'Tout tenter en une nuit, ou garder une carte en réserve pour la prochaine fois ?',
    'Un jeu de rôle assumé, ou rester soi-même jusqu’au bout ?',
    'La passion qui brûle vite, ou le feu qui couve longtemps ?',
    'Prendre les devants dès le premier regard, ou attendre que l’autre fasse le premier pas ?',
    'Un endroit risqué où on pourrait vous surprendre, ou un endroit sûr où personne ne vous dérangera ? (tu peux passer)',
  ], // 17
  vote: [
    'Qui a le plus de fantasmes inavoués ?',
    'Qui assume le mieux ses envies, sans détour ni excuse ?',
    'Qui a le plus de magnétisme quand il ou elle entre dans une pièce ?',
    'Qui oserait le premier proposer quelque chose d’audacieux ?',
    'Qui est le plus doué pour faire monter la tension sans toucher personne ?',
    'Qui est le plus difficile à lire quand il ou elle a envie de quelqu’un ?',
    'Qui serait le plus irrésistible en tête-à-tête, porte fermée ?',
    'Qui a le plus de cran quand il s’agit de séduire ?',
    'Qui ferait le meilleur partenaire de jeu — au sens le plus coquin du terme ?',
    'Qui est le plus susceptible de craquer en premier si la soirée chauffe ?',
    'Qui a le sourire le plus provocant du groupe ?',
    'Qui serait le plus à l’aise avec un défi vraiment osé ?',
    'Qui a le plus de chances de se faire désirer sans même essayer ?',
  ], // 13
  photo: [
    'Photographie l’endroit le plus osé où tu aimerais qu’on t’embrasse. (tu peux passer)',
    'Selfie : ton expression quand quelqu’un te fait une proposition que tu n’attendais pas.',
    'Photographie l’accessoire ou le détail qui te donne le plus confiance quand tu veux séduire.',
    'Mets en scène en photo un premier pas audacieux, avec un·e volontaire. (tu peux passer)',
    'Photographie l’endroit exact où tu aimerais passer une nuit qu’on n’oublie pas. (tu peux passer)',
    'Selfie : ton expression juste après avoir entendu quelque chose d’interdit à ton oreille.',
    'Photographie un objet qui évoque ton fantasme le plus joueur — sans rien montrer d’explicite.',
    'Fais une photo qui donne chaud rien qu’en la regardant — sans montrer de visage ni de corps nu.',
    'Photographie deux verres, deux chaises, deux traces : la preuve qu’il vient de se passer quelque chose entre deux personnes.',
    'Photographie le décor de ton rendez-vous idéal quand la soirée se prolonge. (tu peux passer)',
  ], // 10
};
const specialCards = [
  { label: 'TOUR DE TABLE', kind: 'question', text: 'Chacun raconte une petite victoire récente. Le groupe choisit ensuite la plus inattendue.' },
  { label: 'MIROIR', kind: 'vote', text: 'Choisissez la personne qui vous a le plus surpris positivement ce soir. Expliquez pourquoi.' },
  { label: 'À DEUX VOIX', kind: 'dilemma', text: 'Deux personnes volontaires défendent chacune un choix opposé pendant 30 secondes.' },
  { label: 'MISSION SECRÈTE', kind: 'photo', text: 'Prenez une photo de groupe où chacun reproduit la même expression sans vous concerter.' },
  { label: 'LE LIEN INVISIBLE', kind: 'question', text: 'Trouvez deux personnes qui ont un point commun improbable. Elles racontent leur découverte.' },
  { label: 'LE JURY', kind: 'vote', text: 'Votez pour la personne qui mérite le prix de la meilleure anecdote de la soirée.' },
  { label: 'CHANGEMENT DE RÔLE', kind: 'dilemma', text: 'Choisissez deux volontaires : chacun devine ce que l’autre répondrait à une question du groupe.' },
  { label: 'PHOTO PREUVE', kind: 'photo', text: 'Immortalisez un détail de la pièce que personne n’avait encore remarqué.' },
];

const milestoneRewards = [
  { at: 3, title: 'Le premier toast', subtitle: 'Une mini-célébration', card: { label: 'LE PREMIER TOAST', kind: 'question', text: 'Chacun lève son verre (ou sa boisson) et dit en une phrase ce qu’il apprécie dans ce groupe.' } },
  { at: 6, title: 'Le pacte du cercle', subtitle: 'Une mission à plusieurs', card: { label: 'LE PACTE DU CERCLE', kind: 'dilemma', text: 'Ensemble, choisissez une chose que vous aimeriez absolument faire avant votre prochaine soirée. Tout le monde doit proposer une idée.' } },
  { at: 12, title: 'La capsule temporelle', subtitle: 'Un souvenir à fabriquer', card: { label: 'LA CAPSULE TEMPORELLE', kind: 'photo', text: 'Prenez une photo qui résume votre groupe aujourd’hui. Ajoutez une légende à relire dans un an.' } },
];

const categories = [
  { id: 'question', label: 'Question', icon: MessageCircle },
  { id: 'dilemma', label: 'Dilemme', icon: HelpCircle },
  { id: 'vote', label: 'Qui est le plus…', icon: Vote },
  { id: 'photo', label: 'Défi photo', icon: Camera },
];


function shuffleForGroup<T>(items: T[], groupId: string, salt: string): T[] {
  const result = [...items];
  let seed = 0;
  const source = groupId + ':' + salt;
  for (let i = 0; i < source.length; i += 1) {
    seed = (seed * 31 + source.charCodeAt(i)) >>> 0;
  }
  for (let i = result.length - 1; i > 0; i -= 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const temporary = result[i];
    result[i] = result[j];
    result[j] = temporary;
  }
  return result;
}

// DA « Archipel flottant » — petite île flottante réutilisable (accueil non connecté
// et îles lointaines d'arrière-plan de l'archipel). Même vocabulaire visuel que les
// îles des salons (rocher, prairie, maison, lumières), en version compacte.
// Les couleurs vivent dans index.css (.mini-island.mini-<palette>).
type MiniIslandPalette = 'moss' | 'rose' | 'moon' | 'amber' | 'lagoon';
function MiniIsland({ palette = 'moss' }: { palette?: MiniIslandPalette }) {
  return (
    <svg className={'mini-island mini-' + palette} viewBox="0 0 120 90" aria-hidden="true">
      <ellipse cx="60" cy="74" rx="48" ry="9" className="island-shadow" />
      <path d="M8 54Q14 32 38 30Q48 14 64 22Q82 10 92 30Q110 34 112 54Q100 70 78 72Q50 80 26 70Q10 66 8 54Z" className="island-rock" />
      <path d="M14 52Q24 34 44 36Q54 20 66 30Q84 18 94 36Q106 38 108 52Q92 62 72 60Q48 66 30 58Q18 60 14 52Z" className="island-grass" />
      <path d="M40 42l8-16 8 16M66 44l6-12 7 12" className="island-peaks" />
      <path d="M52 54V42l8-8 8 8v12z" className="island-house" />
      <path d="M55 54V46h4v8M65 54V46h4v8" className="island-windows" />
      <path d="M26 50l-5-11 5-9 5 9zM94 52l-5-11 5-9 5 9z" className="island-trees" />
      <g className="island-lights"><circle cx="52" cy="54" r="2" /><circle cx="80" cy="56" r="2" /><circle cx="64" cy="24" r="2" /></g>
    </svg>
  );
}

function App() {
  // PWA (lot UX3) : enregistre le service worker, propose l'installation
  // uniquement quand le navigateur le permet (bouton discret, jamais de pop-up).
  const { canInstall, promptInstall } = usePwaInstall();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'forgot' | 'reset'>('login');   const [forgotEmail, setForgotEmail] = useState('');   const [forgotMessage, setForgotMessage] = useState('');   const [resetToken, setResetToken] = useState('');   const [resetPasswordValue, setResetPasswordValue] = useState('');   const [resetMessage, setResetMessage] = useState('');   const [verifyMessage, setVerifyMessage] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('');
  const [loading, setLoading] = useState(true);
  const [pseudo, setPseudo] = useState('');
  const [rooms, setRooms] = useState<Room[]>([]);
  const [activeRoomId, setActiveRoomId] = useState('');
  const [roomData, setRoomData] = useState<RoomData | null>(null);
  const [roomTitle, setRoomTitle] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [pendingInvite, setPendingInvite] = useState('');
  const [inviteStatus, setInviteStatus] = useState('');
  const [inviteRoomId, setInviteRoomId] = useState('');
  const [inviteRoomTitle, setInviteRoomTitle] = useState('');
  const inviteAutoJoinRef = useRef(false);
  const [inviteUrl, setInviteUrl] = useState('');
  const [kind, setKind] = useState('question');
  const [intensity, setIntensity] = useState('mix');
  const [deckIndex, setDeckIndex] = useState(0);
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedPostId, setCopiedPostId] = useState('');
  const [showInvite, setShowInvite] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [homeMood, setHomeMood] = useState('question');
  const [revealPrompt, setRevealPrompt] = useState(false);
  const [showProfile, setShowProfile] = useState(false); const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [emailVerified, setEmailVerified] = useState(false); const [profileBio, setProfileBio] = useState(localStorage.getItem('en-bio') || '');
  const [profileColor, setProfileColor] = useState(localStorage.getItem('en-color') || 'lime');
  const [profileAvatar, setProfileAvatar] = useState('');
  // UX2 — onboarding première arrivée : vrai uniquement pour un compte qui
  // dit explicitement onboarded = false (voir shouldShowOnboarding).
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [selectedVote, setSelectedVote] = useState('');
  const [nextSpeaker, setNextSpeaker] = useState('');
  const [nextSpeakerId, setNextSpeakerId] = useState('');
  const [lastSpeaker, setLastSpeaker] = useState('');
  const [eventMode, setEventMode] = useState(false);
  const [eventTitle, setEventTitle] = useState('La soirée des révélations');
  const [showRecap, setShowRecap] = useState(false);
const [loadingMorePosts, setLoadingMorePosts] = useState(false);
  const [museum, setMuseum] = useState<MuseumMemory[]>([]);
  const [showMuseum, setShowMuseum] = useState(false);
  const [museumNote, setMuseumNote] = useState('');
  const [museumBusy, setMuseumBusy] = useState(false);
  const [reactionBusyPostId, setReactionBusyPostId] = useState('');
  const [commentOpenPostId, setCommentOpenPostId] = useState('');
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentBusyPostId, setCommentBusyPostId] = useState('');
  const [commentDeleteBusyId, setCommentDeleteBusyId] = useState('');
  const [feedFilter, setFeedFilter] = useState('all');
  const [feedAuthorFilter, setFeedAuthorFilter] = useState('all');
  const [feedSearch, setFeedSearch] = useState('');
  const [feedOrder, setFeedOrder] = useState('newest');
  const [secretReveal, setSecretReveal] = useState(false);
  const [bonusAnswer, setBonusAnswer] = useState('');
  const [bonusBusy, setBonusBusy] = useState(false);
  const [bonusSent, setBonusSent] = useState(false);
  const BONUS_QUESTION = 'Quel moment de cette soirée aimerais-tu que chacun garde en mémoire dans un an ?';
  const [specialCard, setSpecialCard] = useState<(typeof specialCards)[number] | null>(null);
  const [specialCardIndex, setSpecialCardIndex] = useState(0);
  const [soundEnabled, setSoundEnabled] = useState(() => localStorage.getItem('en-sound') !== 'off');
  const [ambienceVolume, setAmbienceVolume] = useState(() => Number(localStorage.getItem('en-volume') || '60'));
  const [effectVolume, setEffectVolume] = useState(() => Number(localStorage.getItem('en-effects') || '88'));
  const [showGuide, setShowGuide] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  const [activeIslandPage, setActiveIslandPage] = useState<'map' | 'play' | 'secrets' | 'links' | 'memories'>('map');
  // Badge « quoi de neuf » (lot UX1) : instantané serveur reçu au chargement
  // du salon (dernière visite + compteurs sur tout le salon) et instant
  // local où le carnet a été ouvert pendant cette visite.
  const [newsSnapshot, setNewsSnapshot] = useState<WhatsNewSnapshot | null>(null);
  const [feedViewedAt, setFeedViewedAt] = useState<number | null>(null);
  const [tutorialFeature, setTutorialFeature] = useState<string | null>(null);
  const [tutorialSeen, setTutorialSeen] = useState<string[]>([]);
  const [tutorialRoomKey, setTutorialRoomKey] = useState('');
  const [confirmLeave, setConfirmLeave] = useState(false);
    const [confirmDeleteRoom, setConfirmDeleteRoom] = useState(false);
  
  const [secretMission, setSecretMission] = useState<SecretMission | null>(null);
  const [missionBusy, setMissionBusy] = useState(false);
  // Paquet « Notre groupe » (lot G) : questions modèles écrites par les membres
  // du salon, stockées en base ; les emplacements {prénom} sont remplis à
  // l'exécution par buildCustomDeck avec les pseudos des membres du salon.
  const [customQuestions, setCustomQuestions] = useState<CustomQuestion[]>([]);
  const [customQuestionDraft, setCustomQuestionDraft] = useState('');
  const [customBusy, setCustomBusy] = useState(false);
  const [customQuestionDeleteBusyId, setCustomQuestionDeleteBusyId] = useState('');
  const [secretRole, setSecretRole] = useState<SecretRole | null>(null);
  const [roleBusy, setRoleBusy] = useState(false);
  const [groupVote, setGroupVote] = useState<GroupVote | null>(null);
  const [groupVoteBusy, setGroupVoteBusy] = useState(false);
  const groupVoteActionRef = useRef(false);
  const answerSubmitRef = useRef(false);
  const [groupVotePromptIndex, setGroupVotePromptIndex] = useState(0);
  const [whispers, setWhispers] = useState<WhisperMessage[]>([]);
  const [whisperText, setWhisperText] = useState('');
  const [whisperKind, setWhisperKind] = useState<'compliment' | 'confession' | 'question'>('compliment');
  const [whisperBusy, setWhisperBusy] = useState(false);
  const [hiddenWhispers, setHiddenWhispers] = useState<string[]>([]);
  const [duoChallenge, setDuoChallenge] = useState<DuoChallenge | null>(null);
  const [duoBusy, setDuoBusy] = useState(false);
  const [eventStep, setEventStep] = useState(0);
  const eventCards = [
    { label: 'Échauffement', kind: 'question', text: 'Quelle première impression avais-tu sur quelqu’un ici ?' },
    { label: 'Confession', kind: 'dilemma', text: 'Quel petit secret inoffensif personne ici ne connaît ?' },
    { label: 'La grande révélation', kind: 'vote', text: 'Qui t’a le plus surpris depuis que tu le connais ?' },
    { label: 'Souvenir', kind: 'photo', text: 'Immortalisez un moment ou un objet de cette soirée.' }
  ];
  const groupCategories = roomData
    ? shuffleForGroup(categories, roomData.room.id, 'categories')
    : categories;
  // Composition des paquets par intensité (lot G) : Mélange combine les cartes
  // classiques et profondes, À cœur ouvert ne tire que des cartes profondes,
  // Spicy ne tire que des cartes intimes. Avant, Mélange et À cœur ouvert
  // donnaient exactement le même paquet (deux boutons pour un seul contenu).
  // Le paquet « Notre groupe » ignore l'intensité : ce sont les questions
  // écrites par le salon, avec {prénom} rempli à l'exécution par les pseudos
  // des membres (voir custom-questions.ts) — il n'apparaît que s'il contient
  // au moins une question.
  const customDeck = roomData ? buildCustomDeck(customQuestions, roomData.members, roomData.room.id, user?.userId) : [];
  const currentDeck = kind === 'custom'
    ? customDeck
    : roomData
      ? shuffleForGroup(intensity === 'mix' ? [...decks[kind], ...deepDecks[kind]] : intensity === 'deep' ? [...deepDecks[kind]] : [...spicyDecks[kind]], roomData.room.id, kind + intensity)
      : decks[kind];
  const currentPrompt = eventMode ? eventCards[eventStep].text : specialCard ? specialCard.text : currentDeck.length ? currentDeck[deckIndex % currentDeck.length] : 'Ajoutez une première question à ce paquet pour pouvoir jouer.';
  // Groupe vivant (lot UX4) : « X/Y ont répondu » sur la carte en cours —
  // calculé à partir des réponses chargées et des membres actuels du salon
  // (voir presence.ts) — et nombre de membres en ligne (seuil ~5 min).
  const cardAnswered = roomData ? countAnsweredForPrompt(roomData.members, roomData.posts, currentPrompt) : { answered: 0, total: 0, answeredIds: [] as string[] };
  const onlineCount = roomData ? countOnline(roomData.members) : 0;
  const latestVotePost = roomData?.posts.filter(post => post.kind === 'vote').slice(-1)[0] || null;
  const voteTallies = latestVotePost
    ? (roomData?.posts || []).filter(post => post.kind === 'vote' && post.prompt === latestVotePost.prompt).reduce((counts, post) => {
        const key = post.targetId ? 'member:' + post.targetId : 'answer:' + post.answer.trim();
        if (post.answer.trim()) counts[key] = (counts[key] || 0) + 1;
        return counts;
      }, {} as Record<string, number>)
    : {};
  const highestVoteCount = Math.max(1, ...Object.values(voteTallies));
  const answeredCount = roomData?.posts.length || 0;
  // Badge « quoi de neuf » (lot UX1) : les pastilles se calculent depuis la
  // dernière visite (instantané serveur) et persistent pendant la visite du
  // salon ; le compteur du badge s'efface dès que le carnet a été ouvert,
  // puis ne compte plus que les moments arrivés ensuite (polling inclus).
  const newsSinceOpen = roomData && newsSnapshot
    ? computeWhatsNew(roomData.posts, roomData.comments, newsSnapshot.lastVisitAt, user?.userId ?? '')
    : null;
  const newsBadgeCount = !roomData || !newsSnapshot
    ? 0
    : feedViewedAt === null
      ? newsSnapshot.newPostIds.length
      : computeWhatsNew(roomData.posts, roomData.comments, feedViewedAt, user?.userId ?? '').count;
  const islandGrowthLevel = calcIslandGrowthLevel(answeredCount);
  const islandGrowthNames = ['Île en éveil', 'Premières pousses', 'Jardin vivant', 'Village habité', 'Terre lumineuse', 'Archipel fleuri', 'Sanctuaire du cercle'];
  // Progression COLLECTIVE (lot B) : les déblocages se basent sur les moments
  // du groupe entier (answeredCount), pas sur les publications de l'utilisateur.
  const unlockedFeatures = unlockedStageIds(answeredCount, progressionStages);
  const currentTutorial = progressionStages.find(stage => stage.id === tutorialFeature) || null;
  const nextDiscovery = nextLockedStage(answeredCount, progressionStages);
  const postKinds = roomData?.posts.reduce((counts, post) => {
    counts[post.kind] = (counts[post.kind] || 0) + 1;
    return counts;
  }, {} as Record<string, number>) || {};
  const moodText = (roomData?.posts || []).map(post => post.prompt + ' ' + post.answer).join(' ').toLowerCase();
  const vulnerableSignals = ['peur', 'secret', 'blessure', 'souvenir', 'manque', 'pardon', 'ressens', 'confiance', 'regret'].filter(word => moodText.includes(word)).length;
  const playfulSignals = ['rire', 'photo', 'voyage', 'spontané', 'surpris', 'fou', 'célèbre', 'crush', 'flirt'].filter(word => moodText.includes(word)).length;
  const moodProfile = answeredCount < 2
    ? { name: 'La soirée s’échauffe', note: 'Le groupe prend ses marques. On commence sans brusquer.', accent: 'warm', ideas: [{ label: 'Briser la glace', kind: 'question', text: 'Quelle serait votre activité parfaite si vous aviez toute une journée ensemble ?' }, { label: 'Premier pari', kind: 'dilemma', text: 'Vous partez demain tous ensemble : qui organise, qui improvise et qui oublie sa valise ?' }] }
    : vulnerableSignals > playfulSignals && vulnerableSignals >= 2
      ? { name: 'Les langues se délient', note: 'Vos échanges deviennent plus personnels. Prenez le temps, sans pression.', accent: 'deep', ideas: [{ label: 'Le moment vrai', kind: 'question', text: 'Quelle chose aimerais-tu que les personnes ici comprennent mieux chez toi ?' }, { label: 'Le cercle de confiance', kind: 'vote', text: 'Qui ici sait écouter sans juger ? Chacun peut expliquer son choix ou passer.' }] }
      : (postKinds.vote || 0) + (postKinds.photo || 0) >= Math.max(2, (postKinds.question || 0) + (postKinds.dilemma || 0))
        ? { name: 'Ça devient joueur', note: 'Les votes et les défis prennent le dessus. Le groupe est prêt à bouger.', accent: 'play', ideas: [{ label: 'Défi collectif', kind: 'photo', text: 'Faites une photo de groupe qui ressemble à la pochette d’un album improbable.' }, { label: 'Le grand classement', kind: 'vote', text: 'Qui serait le meilleur pour improviser un plan complètement absurde ?' }] }
        : answeredCount >= 6
          ? { name: 'Le groupe a trouvé son rythme', note: 'Vous avez déjà partagé quelques moments. Place à une mission commune.', accent: 'play', ideas: [{ label: 'Mission secrète', kind: 'dilemma', text: 'Inventez ensemble une règle absurde qui devra être respectée pendant les dix prochaines minutes.' }, { label: 'Souvenir en équipe', kind: 'photo', text: 'Recréez en photo le meilleur moment de votre soirée jusqu’ici.' }] }
          : { name: 'Une belle complicité se dessine', note: 'Les échanges sont variés. Alternez entre légèreté et découverte.', accent: 'mix', ideas: [{ label: 'Changer de perspective', kind: 'dilemma', text: 'Vous échangez vos rôles pendant une heure : quelle tâche chacun confierait-il à l’autre ?' }, { label: 'Le détail qui compte', kind: 'question', text: 'Quel petit geste d’un ami peut changer toute ta journée ?' }] };
  const progressValue = roomData ? Math.min(100, Math.round(answeredCount / Math.max(1, roomData.members.length * 3) * 100)) : 0;
  const nextMilestone = answeredCount < 3 ? 3 : answeredCount < 6 ? 6 : answeredCount < 12 ? 12 : 12;
  const connectionRef = useRef<ReturnType<typeof ws.connect> | null>(null);
  const activeRoomRef = useRef('');
  const loadRoomRef = useRef<(id: string, opts?: { postsOffset?: number; poll?: boolean }) => Promise<void>>(async () => {});
  const loadRoomRequestRef = useRef(0);
const roomDataRef = useRef<RoomData | null>(null);
  const archipelagoRef = useRef<HTMLDivElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const effectsGainRef = useRef<GainNode | null>(null);
  const lastSoundAtRef = useRef(0);
  // Musique d'ambiance : vraie piste audio en boucle (lot C2).
  // L'ancienne nappe WebAudio (« Brise du soir ») a été retirée : le
  // contexte AudioContext ne sert plus qu'aux effets sonores.
  const musicRef = useRef<HTMLAudioElement | null>(null);
  const musicStartedRef = useRef(false);
  const musicFadeRef = useRef<number | null>(null);
  // Miroirs des réglages, lus par les gestionnaires du premier geste
  // (effet à dépendances vides : la fermeture initiale serait périmée).
  const soundEnabledRef = useRef(soundEnabled);
  const ambienceVolumeRef = useRef(ambienceVolume);
  soundEnabledRef.current = soundEnabled;
  ambienceVolumeRef.current = ambienceVolume;

  function ensureAudio() {
    const AudioContextClass = window.AudioContext;
    if (!AudioContextClass) return null;
    const context = audioContextRef.current || new AudioContextClass();
    audioContextRef.current = context;
    if (!masterGainRef.current) {
      const master = context.createGain();
      master.gain.value = soundEnabled ? 1 : 0;
      master.connect(context.destination);
      masterGainRef.current = master;
    }
    if (context.state === 'suspended') void context.resume();
    return context;
  }

  // Musique d'ambiance : vraie piste audio en boucle (lot C2).
  // « Soft Lo-Fi Loop » — IvyIvy Studio, licence IvyIvy Free Music
  // (usage libre, y c. commercial, sans attribution obligatoire).
  // Fichier : public/audio/ambiance.mp3, retravaillé en boucle
  // parfaite (crossfade ffmpeg, voir lots/c2/LOT-REPORT.md).
  const MUSIC_SRC = import.meta.env.BASE_URL + 'audio/ambiance.mp3';

  function setMusicVolume(target: number, fadeMs = 0) {
    const audio = musicRef.current;
    if (!audio) return;
    if (musicFadeRef.current !== null) {
      window.clearInterval(musicFadeRef.current);
      musicFadeRef.current = null;
    }
    if (fadeMs <= 0) {
      audio.volume = target;
      return;
    }
    const start = audio.volume;
    const startedAt = Date.now();
    musicFadeRef.current = window.setInterval(() => {
      const progress = Math.min(1, (Date.now() - startedAt) / fadeMs);
      audio.volume = start + (target - start) * progress;
      if (progress >= 1 && musicFadeRef.current !== null) {
        window.clearInterval(musicFadeRef.current);
        musicFadeRef.current = null;
      }
    }, 50);
  }

  function pauseMusic() {
    if (musicFadeRef.current !== null) {
      window.clearInterval(musicFadeRef.current);
      musicFadeRef.current = null;
    }
    musicRef.current?.pause();
  }

  function startMusic() {
    const audio = musicRef.current;
    if (!audio || !soundEnabledRef.current) return;
    if (!audio.paused) return;
    audio.volume = 0;
    const playPromise = audio.play();
    if (playPromise) playPromise.catch(() => {
      // Lecture bloquée par le navigateur : un prochain geste relancera.
    });
    setMusicVolume(ambienceVolumeRef.current / 100, 1500);
    musicStartedRef.current = true;
  }

  function syncMusic() {
    const audio = musicRef.current;
    if (!audio) return;
    if (!soundEnabledRef.current || ambienceVolumeRef.current === 0 || !musicStartedRef.current) {
      pauseMusic();
      return;
    }
    setMusicVolume(ambienceVolumeRef.current / 100, 120);
    if (audio.paused) {
      const playPromise = audio.play();
      if (playPromise) playPromise.catch(() => {});
    }
  }
  function playSound(kind: 'tap' | 'reveal' | 'success' | 'unlock') {
    try {
      const context = ensureAudio();
      if (!context) return;
      lastSoundAtRef.current = Date.now();

      if (!effectsGainRef.current) {
        const effects = context.createGain();
        effects.gain.value = effectVolume / 100;
        effects.connect(masterGainRef.current || context.destination);
        effectsGainRef.current = effects;
      }
      const notes = kind === 'unlock' ? [523.25, 659.25, 783.99] : kind === 'success' ? [587.33, 783.99] : kind === 'reveal' ? [440, 659.25] : [392];
      notes.forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const start = context.currentTime + index * 0.105;
        oscillator.type = kind === 'tap' ? 'sine' : 'triangle';
        oscillator.frequency.setValueAtTime(frequency, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(kind === 'tap' ? 0.12 : 0.18, start + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + (kind === 'unlock' ? 0.34 : 0.22));
        oscillator.connect(gain);
        gain.connect(effectsGainRef.current || masterGainRef.current || context.destination);
        oscillator.start(start);
        oscillator.stop(start + 0.36);
      });
    } catch {
      // Le jeu reste utilisable si le navigateur bloque l'audio.
    }
  }

  function handleButtonSound(event: React.MouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    const button = target.closest('button');
    if (!button || button.disabled || button.dataset.silent === 'true') return;
    if (target.closest('.ambience-control')) return;
    const previous = lastSoundAtRef.current;
    ensureAudio();
    window.setTimeout(() => {
      if (soundEnabled && lastSoundAtRef.current === previous) playSound('tap');
    }, 12);
  }

  function changeAmbienceVolume(value: number) {
    const next = Math.max(0, Math.min(100, value));
    setAmbienceVolume(next);
    ambienceVolumeRef.current = next;
    localStorage.setItem('en-volume', String(next));
    syncMusic();
  }

  function changeEffectVolume(value: number) {
    const next = Math.max(0, Math.min(100, value));
    setEffectVolume(next);
    localStorage.setItem('en-effects', String(next));
    const context = ensureAudio();
    if (context) {
      if (!effectsGainRef.current) {
        const effects = context.createGain();
        effects.gain.value = next / 100;
        effects.connect(masterGainRef.current || context.destination);
        effectsGainRef.current = effects;
      } else {
        effectsGainRef.current.gain.setTargetAtTime(next / 100, context.currentTime, 0.08);
      }
    }
  }

  function toggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    soundEnabledRef.current = next;
    localStorage.setItem('en-sound', next ? 'on' : 'off');
    const context = ensureAudio();
    if (context && masterGainRef.current) masterGainRef.current.gain.setTargetAtTime(next ? 1 : 0, context.currentTime, 0.08);
    if (next) {
      startMusic();
      playSound('success');
    } else {
      pauseMusic();
    }
  }

  // DA « Archipel flottant » — parallaxe légère de la carte de l'archipel.
  // Écrit directement des variables CSS sur le conteneur (aucun re-render React),
  // uniquement à la souris (pointer:fine) et jamais en mouvement réduit.
  const handleArchipelagoParallax = (event: React.MouseEvent<HTMLDivElement>) => {
    const el = archipelagoRef.current;
    if (!el) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    const rect = el.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
    const py = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
    el.style.setProperty('--px', px.toFixed(3));
    el.style.setProperty('--py', py.toFixed(3));
  };
  const resetArchipelagoParallax = () => {
    const el = archipelagoRef.current;
    if (!el) return;
    el.style.setProperty('--px', '0');
    el.style.setProperty('--py', '0');
  };

  // DA — depuis l'accueil non connecté, chaque île visible est un raccourci
  // vers une action réelle : créer un compte ou se connecter, puis le formulaire.
  const goAuth = (mode: 'login' | 'register') => {
    setAuthMode(mode);
    window.setTimeout(() => {
      document.querySelector('.auth-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      (document.querySelector('.auth-form input[type="email"]') as HTMLInputElement | null)?.focus({ preventScroll: true });
    }, 60);
  };

  const loadRooms = useCallback(async () => {
    const response = await api.get('/api/rooms');
    const list = (response.data.rooms || []) as Room[];
    setRooms(list);
    return list;
  }, []);

  const loadRoom = useCallback(async (id: string, opts?: { postsOffset?: number; poll?: boolean }) => {
    const requestId = ++loadRoomRequestRef.current;
  let effectivePosts: Post[] = roomDataRef.current?.posts ?? [];
  // Groupe vivant (lot UX4) : le sondage passe par la lecture complète du
  // salon (mêmes paramètres limit/since que l'ancien /posts) pour que les
  // réactions, les commentaires et la présence des autres membres arrivent
  // aussi sans rechargement complet — l'ancien /posts ne renvoyait que les
  // publications, donc une réaction posée par quelqu'un d'autre restait
  // invisible jusqu'au prochain chargement complet.
  const postsQuery = opts?.poll
    ? '?limit=' + POSTS_PAGE_SIZE + '&since=' + (effectivePosts.length ? Math.max(...effectivePosts.map(post => post.createdAt)) : 0)
    : opts?.postsOffset
      ? '?limit=' + POSTS_PAGE_SIZE + '&offset=' + opts.postsOffset
      : '?limit=' + POSTS_PAGE_SIZE;
    const response = await api.get('/api/rooms/' + encodeURIComponent(id) + postsQuery);
    if (requestId !== loadRoomRequestRef.current) return;
    const fetched = response.data as RoomData | { posts: Post[]; postsTotal?: number; postsHasMore?: boolean };
  let loadedRoom: RoomData;
  if (opts?.poll) {
    const fresh = fetched as RoomData;
    const known = new Set(effectivePosts.map(post => post.id));
    effectivePosts = [...effectivePosts, ...fresh.posts.filter(post => !known.has(post.id))];
    const current = roomDataRef.current;
    if (!current || current.room.id !== id) return;
    loadedRoom = { ...current, posts: effectivePosts, postsTotal: fresh.postsTotal ?? current.postsTotal, postsHasMore: fresh.postsHasMore ?? current.postsHasMore, reactions: fresh.reactions ?? current.reactions, comments: fresh.comments ?? current.comments, members: fresh.members ?? current.members };
  } else if (opts?.postsOffset) {
    const known = new Set(effectivePosts.map(post => post.id));
    effectivePosts = [...effectivePosts, ...(fetched as RoomData).posts.filter(post => !known.has(post.id))];
    loadedRoom = { ...(fetched as RoomData), posts: effectivePosts };
  } else {
    loadedRoom = fetched as RoomData;
    effectivePosts = loadedRoom.posts;
    // UX1-NEWS : nouvel instantané « quoi de neuf » à chaque chargement
    // complet du salon ; le compteur repart de la dernière visite serveur.
    if (loadedRoom.whatsNew) setNewsSnapshot(loadedRoom.whatsNew);
    setFeedViewedAt(null);
  }
    setRoomData(loadedRoom);
    setActiveRoomId(id);
const [museumResult, turnResult, missionResult, voteResult, roleResult, whisperResult, duoResult, customResult] = await Promise.allSettled([
  api.get('/api/rooms/' + encodeURIComponent(id) + '/museum'),
  api.get('/api/rooms/' + encodeURIComponent(id) + '/speaking-turn'),
  api.get('/api/rooms/' + encodeURIComponent(id) + '/secret-mission'),
  api.get('/api/rooms/' + encodeURIComponent(id) + '/group-vote'),
  api.get('/api/rooms/' + encodeURIComponent(id) + '/secret-role'),
  api.get('/api/rooms/' + encodeURIComponent(id) + '/whispers'),
  api.get('/api/rooms/' + encodeURIComponent(id) + '/duo'),
  api.get('/api/rooms/' + encodeURIComponent(id) + '/custom-questions'),
  ]);
    if (requestId !== loadRoomRequestRef.current) return;
    
  let loadedMemories: MuseumMemory[] = [];
    if (museumResult.status === 'fulfilled') {
      loadedMemories = museumResult.value.data.memories as MuseumMemory[];
      setMuseum(loadedMemories);
    } else {
      setMuseum([]);
      
    }
    if (turnResult.status === 'fulfilled') {             
                const turn = turnResult.value.data.turn;
                setNextSpeaker(turn ? turn.speakerName : '');
                setNextSpeakerId(turn ? turn.speakerId : '');
                if (turn) setLastSpeaker(turn.speakerId);
        }
    
    const photoReferences: Record<string, string> = {};
    effectivePosts.forEach(post => {
      if (post.answer.startsWith('PHOTO:')) photoReferences[post.id] = post.answer.slice(6);
    });
    loadedMemories.forEach(memory => {
      // photoPath est enregistré par l'API depuis le lot A2 ; le repli sur
      // memory.text couvre les souvenirs conservés avant ce correctif
      // (leur texte est la référence « PHOTO:<id> » de la publication).
      const photoPath = memory.photoPath || (memory.text && memory.text.startsWith('PHOTO:') ? memory.text.slice(6) : '');
      if (memory.sourcePostId && photoPath) photoReferences[memory.sourcePostId] = photoPath;
    });
    const photoEntries = await Promise.all(Object.entries(photoReferences).map(async ([postId, path]) => {
      try {
        if (path === 'local') {
          const local = await loadLocalPhoto(postId);
          return local ? [postId, local] as [string, string] : null;
        
        }
        const photoResponse = await api.get('/api/rooms/' + encodeURIComponent(id) + '/photo-url?path=' + encodeURIComponent(path));
        return [postId, photoResponse.data.url] as [string, string];
      } catch {
        return null;
      }
    }));
    if (requestId !== loadRoomRequestRef.current) return;
    const restoredPhotoUrls: Record<string, string> = {};
    photoEntries.forEach(entry => {
      if (entry) restoredPhotoUrls[entry[0]] = entry[1];
    });
    setPhotoUrls(restoredPhotoUrls);
    if (missionResult.status === 'fulfilled') {
      setSecretMission(missionResult.value.data.mission as SecretMission);
    } else {
      setSecretMission(null);
      setNotice('Ta mission secrète n’a pas pu être chargée. Réessaie dans un instant.');
    }
    if (voteResult.status === 'fulfilled') {
      setGroupVote(voteResult.value.data as GroupVote);
    } else {
      setGroupVote(null);
    }
    if (roleResult.status === 'fulfilled') {
      setSecretRole(roleResult.value.data.role as SecretRole);
    } else {
      setSecretRole(null);
    }
    if (whisperResult.status === 'fulfilled') {
      setWhispers(whisperResult.value.data.messages as WhisperMessage[]);
    } else {
      setWhispers([]);
    }
    if (duoResult.status === 'fulfilled') {
      setDuoChallenge(duoResult.value.data as DuoChallenge);
    } else {
      setDuoChallenge(null);
    }
    if (customResult.status === 'fulfilled') {
      setCustomQuestions(customResult.value.data.questions as CustomQuestion[]);
    } else {
      setCustomQuestions([]);
    }
  }, []);

  loadRoomRef.current = loadRoom;
  // Groupe vivant (lot UX4) : signal de présence léger — au plus un ping par
  // minute tant que le salon est ouvert, silencieux en cas d'échec. Après un
  // ping réussi, la pastille du membre courant passe en ligne tout de suite,
  // sans attendre le prochain sondage.
  const lastPingRef = useRef(0);
  const pingPresence = useCallback(async (id: string) => {
    if (Date.now() - lastPingRef.current < 60000) return;
    lastPingRef.current = Date.now();
    try {
      await api.post('/api/rooms/' + encodeURIComponent(id) + '/ping');
      const now = Date.now();
      setRoomData(current => current && current.room.id === id ? { ...current, members: current.members.map(member => member.userId === user?.userId ? { ...member, lastSeenAt: now } : member) } : current);
    } catch {
      // Présence best-effort : un ping raté ne bloque ni le salon ni le sondage.
    }
  }, [user?.userId]);
  activeRoomRef.current = activeRoomId;
roomDataRef.current = roomData;

const loadMorePosts = useCallback(async () => {
  if (!roomData || loadingMorePosts || !roomData.postsHasMore) return;
  setLoadingMorePosts(true);
  try {
    await loadRoom(roomData.room.id, { postsOffset: roomData.posts.length });
  } finally {
    setLoadingMorePosts(false);
  }
}, [roomData, loadingMorePosts, loadRoom]);

  // UX1-NEWS : ouvrir le carnet marque le salon comme vu côté serveur et
  // efface le compteur du badge pour cette visite. Les pastilles restent
  // visibles pendant la lecture (elles se calculent depuis la dernière
  // visite serveur, pas depuis cette ouverture).
  useEffect(() => {
    if (activeIslandPage !== 'memories' || !roomData || !newsSnapshot) return;
    let cancelled = false;
    api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/visit').then(() => {
      if (!cancelled) setFeedViewedAt(Date.now());
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [activeIslandPage, roomData?.room.id, newsSnapshot]);

  useEffect(() => {
    if (!roomData || !user) return;
    const key = 'en-tutorials-' + user.userId + '-' + roomData.room.id;
    const baselineKey = 'en-progression-start-' + user.userId + '-' + roomData.room.id;
    setTutorialRoomKey(key);
    try {
      const baseline = localStorage.getItem(baselineKey);
      if (baseline === null) {
        localStorage.setItem(baselineKey, String(answeredCount));
        const alreadyUnlocked = progressionStages.filter(stage => stage.at <= answeredCount).map(stage => stage.id);
        localStorage.setItem(key, JSON.stringify(alreadyUnlocked));
        setTutorialSeen(alreadyUnlocked);
      } else {
        const saved = JSON.parse(localStorage.getItem(key) || '[]');
        setTutorialSeen(Array.isArray(saved) ? saved : []);
      }
    } catch {
      setTutorialSeen([]);
    }
    setTutorialFeature(null);
  }, [roomData?.room.id, user?.userId]);

  useEffect(() => {
    if (!roomData || !user || tutorialFeature) return;
    const expectedKey = 'en-tutorials-' + user.userId + '-' + roomData.room.id;
    if (tutorialRoomKey !== expectedKey) return;
    const next = progressionStages.find(stage => answeredCount >= stage.at && !tutorialSeen.includes(stage.id));
    if (next) setTutorialFeature(next.id);
  }, [roomData?.room.id, answeredCount, tutorialSeen, tutorialFeature, tutorialRoomKey, user?.userId]);

  function openIslandPage(page: 'map' | 'play' | 'secrets' | 'links' | 'memories') {
    setActiveIslandPage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (soundEnabled) playSound('tap');
  }

  function closeProgressTutorial(openFeature = false) {
    if (!currentTutorial || !user || !roomData) {
      setTutorialFeature(null);
      return;
    }
    const updated = Array.from(new Set([...tutorialSeen, currentTutorial.id]));
    setTutorialSeen(updated);
    localStorage.setItem('en-tutorials-' + user.userId + '-' + roomData.room.id, JSON.stringify(updated));
    setTutorialFeature(null);
    if (openFeature) {
      const page = currentTutorial.id === 'votes' || currentTutorial.id === 'whispers' ? 'secrets' : currentTutorial.id === 'bonds' || currentTutorial.id === 'duos' || currentTutorial.id === 'letters' ? 'links' : 'memories';
      setActiveIslandPage(page);
      window.setTimeout(() => document.getElementById(currentTutorial.anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 180);
    }
  }

  function replayProgressTutorial(featureId: string) {
    setShowProgress(false);
    setTutorialFeature(featureId);
  }

  async function startGroupVote() {
    if (!roomData || groupVoteBusy || groupVoteActionRef.current || roomData.members.length < 2) return;
    groupVoteActionRef.current = true;
    setGroupVoteBusy(true);
    try {
      const prompt = groupVotePrompts[groupVotePromptIndex % groupVotePrompts.length];
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/group-vote', { prompt });
      const response = await api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/group-vote');
      setGroupVote(response.data as GroupVote);
      setNotice('La manche est ouverte. Chacun vote en secret.');
      if (soundEnabled) playSound('reveal');
    } catch {
      setNotice('Impossible de lancer cette manche. Réessaie.');
    } finally {
      groupVoteActionRef.current = false;
      setGroupVoteBusy(false);
    }
  }

  async function castGroupVote(targetId: string) {
    if (!roomData || !groupVote?.round || groupVoteBusy || groupVoteActionRef.current || groupVote.myVoteTargetId) return;
    groupVoteActionRef.current = true;
    setGroupVoteBusy(true);
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/group-vote/' + encodeURIComponent(groupVote.round.id) + '/vote', { targetId });
      const response = await api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/group-vote');
      setGroupVote(response.data as GroupVote);
      setNotice('Ton vote est bien caché. Personne ne sait qui tu as choisi.');
      if (soundEnabled) playSound('success');
    } catch {
      setNotice('Ton vote n’a pas pu être enregistré. Actualise et réessaie.');
    } finally {
      groupVoteActionRef.current = false;
      setGroupVoteBusy(false);
    }
  }

  async function castGroupPrediction(targetId: string) {
    if (!roomData || !groupVote?.round || groupVoteBusy || groupVoteActionRef.current || groupVote.myPredictionTargetId) return;
    groupVoteActionRef.current = true;
    setGroupVoteBusy(true);
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/group-vote/' + encodeURIComponent(groupVote.round.id) + '/predict', { predictedTargetId: targetId });
      const response = await api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/group-vote');
      setGroupVote(response.data as GroupVote);
      setNotice('Prédiction enregistrée. Tu as parié sur le regard du groupe.');
      if (soundEnabled) playSound('success');
    } catch {
      setNotice('Impossible d’enregistrer ta prédiction. Réessaie.');
    } finally {
      groupVoteActionRef.current = false;
      setGroupVoteBusy(false);
    }
  }

  async function revealGroupVote() {
    if (!roomData || !groupVote?.round || groupVoteBusy || groupVoteActionRef.current || groupVote.voteCount < groupVote.totalMembers) return;
    groupVoteActionRef.current = true;
    setGroupVoteBusy(true);
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/group-vote/' + encodeURIComponent(groupVote.round.id) + '/reveal', {});
      const response = await api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/group-vote');
      setGroupVote(response.data as GroupVote);
      setNotice('Les secrets sont révélés. ✦');
      if (soundEnabled) playSound('unlock');
    } catch {
      setNotice('Tout le monde doit avoir voté avant la révélation.');
    } finally {
      groupVoteActionRef.current = false;
      setGroupVoteBusy(false);
    }
  }

  async function completeSecretRole() {
    if (!roomData || !secretRole || secretRole.completed || roleBusy) return;
    setRoleBusy(true);
    try {
      const response = await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/secret-role/complete', {});
      setSecretRole(response.data.role as SecretRole);
      setNotice('Ton rôle secret est accompli. Bien joué. ✦');
      if (soundEnabled) playSound('unlock');
    } catch {
      setNotice('Impossible de valider ton rôle pour le moment.');
    } finally {
      setRoleBusy(false);
    }
  }

  async function startDuoChallenge() {
    if (!roomData || duoBusy || roomData.members.length < 2) return;
    setDuoBusy(true);
    try {
      const response = await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/duo', { action: 'draw' });
      setDuoChallenge(response.data as DuoChallenge);
      setNotice('Les duos sont tirés au sort. Chaque binôme garde sa mission secrète.');
      if (soundEnabled) playSound('reveal');
    } catch {
      setNotice('Le prochain tirage attend que tout le cercle ait terminé.');
      const refresh = await api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/duo');
      setDuoChallenge(refresh.data as DuoChallenge);
    } finally {
      setDuoBusy(false);
    }
  }

  async function completeDuoChallenge() {
    if (!roomData || !duoChallenge?.assignment || duoChallenge.assignment.completed || duoBusy) return;
    setDuoBusy(true);
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/duo', { action: 'complete', roundId: duoChallenge.assignment.roundId });
      const refresh = await api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/duo');
      setDuoChallenge(refresh.data as DuoChallenge);
      setNotice('Ta part est validée. Ton partenaire doit aussi confirmer la sienne.');
      if (soundEnabled) playSound('success');
    } catch {
      setNotice('Impossible de valider cette mission pour le moment.');
    } finally {
      setDuoBusy(false);
    }
  }

  async function sendWhisper() {
    if (!roomData || whisperBusy || whisperText.trim().length < 3 || whisperText.trim().length > 260) return;
    setWhisperBusy(true);
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/whispers', { kind: whisperKind, text: whisperText.trim() });
      setWhisperText('');
      const response = await api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/whispers');
      setWhispers(response.data.messages as WhisperMessage[]);
      setNotice('Ton murmure a été glissé dans la boîte. Ton nom reste caché.');
      if (soundEnabled) playSound('success');
    } catch {
      setNotice('Le murmure n’a pas pu être envoyé. Réessaie.');
    } finally {
      setWhisperBusy(false);
    }
  }

  async function guessWhisper(messageId: string, guessedAuthorId: string) {
    if (!roomData || whisperBusy) return;
    setWhisperBusy(true);
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/whispers/' + encodeURIComponent(messageId) + '/guess', { guessedAuthorId });
      const response = await api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/whispers');
      setWhispers(response.data.messages as WhisperMessage[]);
      setNotice('Ton intuition est enregistrée. Le mystère continue.');
      if (soundEnabled) playSound('tap');
    } catch {
      setNotice('Tu as peut-être déjà deviné ce message.');
    } finally {
      setWhisperBusy(false);
    }
  }

  async function completeSecretMission() {
    if (!roomData || !secretMission || secretMission.completed || missionBusy) return;
    setMissionBusy(true);
    try {
      const response = await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/secret-mission/complete', {});
      setSecretMission(response.data.mission as SecretMission);
      setNotice('Mission accomplie. Ton secret reste entre toi et toi. ✦');
      if (soundEnabled) playSound('unlock');
    } catch {
      setNotice('Impossible de valider la mission pour le moment. Réessaie.');
    } finally {
      setMissionBusy(false);
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verifyToken = params.get('verify');
    const resetTokenParam = params.get('reset');
    if (verifyToken || resetTokenParam) {
      window.history.replaceState({}, '', window.location.pathname + window.location.hash);
    }
    if (verifyToken) {
      verifyEmail(verifyToken)
        .then(() => { setVerifyMessage('Ton adresse e-mail est vérifiée. Bienvenue !'); })
        .catch(() => { setVerifyMessage('Ce lien de vérification est invalide ou expiré.'); });
    }
    if (resetTokenParam) {
      setResetToken(resetTokenParam);
      setAuthMode('reset');
    }
    // Lot D1 — lien d'invitation direct ?invite=CODE : l'aperçu est public,
    // il est donc vérifié dès l'arrivée, connecté ou non, pour afficher le
    // nom du salon (ou l'erreur) avant même l'inscription.
    const code = invitesClient.getPendingCode();
    if (code) {
      setPendingInvite(code);
      setInviteStatus('Vérification du lien d’invitation…');
      api
        .get('/api/invites/' + encodeURIComponent(code))
        .then(response => {
          const room = response.data.room as { id: string; title: string } | undefined;
          if (response.data.status === 'open' && room) {
            setInviteRoomId(room.id);
            setInviteRoomTitle(room.title);
            setInviteStatus(`Tu es invité·e à rejoindre le salon « ${room.title} ».`);
            // Un lien d'invitation s'adresse le plus souvent à quelqu'un qui
            // n'a pas encore de compte : on lui propose l'inscription d'abord.
            setAuthMode(current => (current === 'login' ? 'register' : current));
          } else {
            setInviteStatus('Ce lien d’invitation n’est plus disponible.');
            invitesClient.clearPendingCode();
          }
        })
        .catch(() => {
          setInviteStatus('Ce lien d’invitation est invalide ou expiré.');
          invitesClient.clearPendingCode();
        });
    }
    auth
      .getUser()
      .then(async currentUser => {
        setUser(currentUser);
        if (currentUser) {
          setPseudo(currentUser.name || '');
        try {
          const savedProfile = await profile.getProfile();
          setProfileBio(savedProfile.bio || '');
          setProfileColor(savedProfile.color || '');
          setProfileAvatar(savedProfile.avatar || '');
          setNeedsOnboarding(shouldShowOnboarding(savedProfile));
          localStorage.setItem('en-bio', savedProfile.bio || '');
          localStorage.setItem('en-color', savedProfile.color || ''); setEmailVerified(Boolean((savedProfile as UserProfile & { email_verified?: boolean }).email_verified));
        } catch {
          // Le profil local reste utilise tant que le serveur est indisponible.
        }
          await loadRooms();
        }
      })
      .catch(() =>
        setNotice(
          'Impossible de restaurer la session. Réessaie de te connecter.'
        )
      )
      .finally(() => setLoading(false));
  }, [loadRooms]);
  // UX2 — fin de l'onboarding : la couleur et le symbole choisis alimentent
  // le profil existant (bio/couleur), et onboarded = true fait disparaître
  // l'onboarding pour de bon. En cas d'échec, l'erreur remonte au composant
  // qui laisse réessayer au lieu de refermer.
  async function completeOnboarding(choice: OnboardingChoice) {
    const saved: UserProfile = await profile.updateProfile({ color: choice.color, avatar: choice.avatar, onboarded: true });
    localStorage.setItem('en-color', saved.color);
    setProfileColor(saved.color);
    setProfileAvatar(saved.avatar || choice.avatar);
    setNeedsOnboarding(false);
    setNotice('Bienvenue dans le cercle !');
  }
  // Premier geste de l'utilisateur : créer et reprendre le contexte audio,
  // puis démarrer la musique, où que ce soit sur la page.
  useEffect(() => {
    const unlockAudio = () => {
      ensureAudio();
      startMusic();
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
    window.addEventListener('pointerdown', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    const connection = ws.connect();
    connectionRef.current = connection;
    connection.onMessage(message => {
      if (message?.type !== 'entity.update') return;
      const payload = message.payload;
      if (
        payload?.entity_type !== 'room' ||
        payload.entity_id !== activeRoomRef.current
      )
        return;
      if (payload.data?.type === 'post' && payload.data.post) {
        void loadRoomRef.current(payload.entity_id);
      } else if (payload.data?.type === 'member' || payload.data?.type === 'group_vote' || payload.data?.type === 'duo' || payload.data?.type === 'museum' || payload.data?.type === 'bond' || payload.data?.type === 'sealed_letter' || payload.data?.type === 'reaction' || payload.data?.type === 'comment') {
        if (payload.data?.type === 'bond') window.dispatchEvent(new Event('en-bond-update'));
        if (payload.data?.type === 'sealed_letter') window.dispatchEvent(new Event('en-sealed-letter-update'));
        void loadRoomRef.current(payload.entity_id);
      }
    });
    connection.ready.catch(() =>
      setNotice(
        'La connexion en direct a échoué. Recharge la page pour réessayer.'
      )
    );
    return () => {
      connection.disconnect();
      connectionRef.current = null;
    };
  }, [user]);

  useEffect(() => {
    if (!roomData) return;
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible' && activeRoomRef.current) {
        void pingPresence(activeRoomRef.current);
        void loadRoomRef.current(activeRoomRef.current, { poll: true }).catch(() => undefined);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshIfVisible();
    };
    window.addEventListener('online', refreshIfVisible);
    document.addEventListener('visibilitychange', onVisibility);
    const interval = window.setInterval(refreshIfVisible, 25000);
    void pingPresence(roomData.room.id);
    return () => {
      window.removeEventListener('online', refreshIfVisible);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(interval);
    };
  }, [roomData?.room.id, pingPresence]);

  useEffect(() => {
    if (!roomData) return;
    roomData.posts.filter(post => post.answer.startsWith('PHOTO:')).forEach(post => {
      const path = post.answer.slice(6);
      if (!photoUrls[post.id]) {
        if (path === 'local') {
          loadLocalPhoto(post.id).then(local => { if (local) setPhotoUrls(current => ({ ...current, [post.id]: local })); }).catch(() => undefined);
        } else {
          api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/photo-url', { params: { path } })
          .then(response => setPhotoUrls(current => ({ ...current, [post.id]: response.data.url })))
          .catch(() => undefined);
        }
      }
    });
    // Les photos du musée ne sont pas forcément dans la page de publications
    // chargée : on résout aussi leurs URLs ici (souvenir ajouté par un autre
    // membre après le chargement du salon, ou publication paginée).
    museum.forEach(memory => {
      if (!memory.sourcePostId || photoUrls[memory.sourcePostId]) return;
      const photoPath = memory.photoPath || (memory.text && memory.text.startsWith('PHOTO:') ? memory.text.slice(6) : '');
      if (!photoPath) return;
      if (photoPath === 'local') {
        loadLocalPhoto(memory.sourcePostId).then(local => { if (local) setPhotoUrls(current => ({ ...current, [memory.sourcePostId as string]: local })); }).catch(() => undefined);
      } else {
        api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/photo-url', { params: { path: photoPath } })
          .then(response => setPhotoUrls(current => ({ ...current, [memory.sourcePostId as string]: response.data.url })))
          .catch(() => undefined);
      }
    });

  }, [roomData, photoUrls, museum]);

  useEffect(() => {
    const connection = connectionRef.current;
    if (!activeRoomId || !connection) return;
    let cancelled = false;
    let subscribed = false;
    void connection.ready
      .then(async () => {
        if (cancelled || !connection.connectionId) return;
        await api.post('/api/subscriptions', {
          entity_type: 'room',
          entity_id: activeRoomId,
          connection_id: connection.connectionId,
        });
        subscribed = true;
      })
      .catch(() => setNotice('Le direct est indisponible pour le moment.'));
    return () => {
      cancelled = true;
      if (subscribed && connection.connectionId) {
        void api
          .post('/api/subscriptions/remove', {
            entity_type: 'room',
            entity_id: activeRoomId,
            connection_id: connection.connectionId,
          })
          .catch(() => undefined);
      }
    };
  }, [activeRoomId, user]);

  // Lot D1 — lien d'invitation direct : dès que l'utilisateur est connecté
  // (déjà connecté, ou juste après inscription / connexion via le rechargement
  // de la page) et que l'invitation a été validée à l'arrivée, on rejoint le
  // salon sans que le code ait à être ressaisi, et on y atterrit directement.
  // Une seule tentative par code : le garde-fou évite toute boucle si
  // l'adhésion échoue.
  useEffect(() => {
    if (!pendingInvite || !user || !inviteRoomId || inviteAutoJoinRef.current) return;
    inviteAutoJoinRef.current = true;
    void (async () => {
      const list = await loadRooms().catch(() => [] as Room[]);
      await joinByCode(pendingInvite, {
        alreadyMember: list.some(room => room.id === inviteRoomId),
        title: inviteRoomTitle,
      });
    })();
  }, [pendingInvite, user, inviteRoomId, inviteRoomTitle, loadRooms]);

  async function signIn(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    try {
      await auth.authenticate(authEmail, authPassword, authMode === 'register' ? authName : undefined);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Impossible de se connecter pour le moment.';
      setNotice(message);
      setBusy(false);
    }
  }

  async function requestForgotPassword(event: React.FormEvent) { event.preventDefault(); setBusy(true); setForgotMessage(''); try { await forgotPassword(forgotEmail.trim()); setForgotMessage("Si un compte existe pour cette adresse, un e-mail de réinitialisation vient d'être envoyé. Pense à vérifier tes courriers indésirables."); } catch (error) { setForgotMessage(error instanceof Error ? error.message : "Impossible d'envoyer l'e-mail de réinitialisation."); } finally { setBusy(false); } } async function submitNewPassword(event: React.FormEvent) { event.preventDefault(); if (resetPasswordValue.length < 10) { setResetMessage('Le mot de passe doit contenir au moins 10 caractères.'); return; } setBusy(true); setResetMessage(''); try { await resetPassword(resetToken, resetPasswordValue); setResetMessage('Mot de passe mis à jour. Tu peux te connecter avec ton nouveau mot de passe.'); setResetPasswordValue(''); } catch (error) { setResetMessage(error instanceof Error ? error.message : 'Ce lien de réinitialisation est invalide ou expiré.'); } finally { setBusy(false); } } async function resendVerificationEmail() { setBusy(true); try { const result = await requestVerificationEmail(); setNotice(result.already_verified ? 'Ton adresse e-mail est déjà vérifiée.' : "E-mail de vérification envoyé. Pense à vérifier tes courriers indésirables."); } catch (error) { setNotice(error instanceof Error ? error.message : "Impossible d'envoyer l'e-mail de vérification."); } finally { setBusy(false); } } async function createRoom(event: React.FormEvent) {
    event.preventDefault();
    if (!roomTitle.trim()) return;
    setBusy(true);
    setNotice('');
    try {
      const response = await api.post('/api/rooms', {
        title: roomTitle.trim(),
        displayName: pseudo.trim() || user?.name || 'Un ami',
      });
      setRoomTitle('');
      await loadRooms();
      await loadRoom(response.data.room.id);
      setInviteUrl(
        invitesClient.buildJoinUrl(response.data.inviteCode)
      );
      setShowInvite(true);
    } catch {
      setNotice('Impossible de créer le salon. Réessaie dans un instant.');
    } finally {
      setBusy(false);
    }
  }

  // Adhésion à un salon par code d'invitation. Le serveur rend l'opération
  // idempotente (INSERT OR IGNORE) : rejoindre un salon dont on est déjà
  // membre réussit et rouvre simplement le salon, sans doublon.
  async function joinByCode(code: string, opts: { alreadyMember?: boolean; title?: string } = {}) {
    const trimmed = code.trim();
    if (!trimmed) return;
    setBusy(true);
    setNotice('');
    try {
      const response = await api.post(
        '/api/invites/' + encodeURIComponent(trimmed) + '/join',
        {
          displayName: pseudo.trim() || user?.name || 'Un ami',
        }
      );
      const roomId = response.data.roomId as string;
      const wasMember = opts.alreadyMember ?? rooms.some(room => room.id === roomId);
      const title = opts.title || inviteRoomTitle;
      invitesClient.clearPendingCode();
      setPendingInvite('');
      setJoinCode('');
      setInviteStatus('');
      setInviteRoomId('');
      setInviteRoomTitle('');
      await loadRooms();
      await loadRoom(roomId);
      setNotice(
        wasMember
          ? (title ? `Tu fais déjà partie du salon « ${title} ». Te voilà de retour !` : 'Tu fais déjà partie de ce salon. Te voilà de retour !')
          : (title ? `Bienvenue dans le salon « ${title} » !` : 'Bienvenue dans le salon !')
      );
    } catch (error) {
      const status = (error as Error & { response?: { status?: number } }).response?.status;
      if (status === 404) {
        // Code inconnu, expiré, ou salon supprimé entre-temps : le lien est
        // mort, on le retire de l'URL pour ne pas le re-proposer.
        invitesClient.clearPendingCode();
        setPendingInvite('');
        setInviteStatus('');
        setInviteRoomId('');
        setInviteRoomTitle('');
        setNotice('Ce code d’invitation est invalide ou expiré. Demande un nouveau lien à la personne qui t’a invité·e.');
      } else if (status === 401) {
        setNotice('Ta session a expiré. Reconnecte-toi, puis utilise à nouveau le lien d’invitation.');
      } else {
        setNotice('Impossible de rejoindre ce salon pour le moment. Réessaie dans un instant.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function createInvite() {
    if (!activeRoomId) return;
    setBusy(true);
    try {
      const response = await api.post(
        '/api/rooms/' + encodeURIComponent(activeRoomId) + '/invite'
      );
      setInviteUrl(
        invitesClient.buildJoinUrl(response.data.code)
      );
      setShowInvite(true);
    } catch {
      setNotice('Impossible de créer le lien d’invitation.');
    } finally {
      setBusy(false);
    }
  }

  async function uploadPhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !roomData) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 4 * 1024 * 1024) {
      setNotice('Choisis une image JPG, PNG ou WebP de 4 Mo maximum.');
      return;
    }
    setPhotoBusy(true);
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const resized = await resizePhoto(data);
      const response = await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/posts', {
        kind: 'photo',
        prompt: currentPrompt,
        answer: 'PHOTO:local', photoData: resized,
      });
      // Photo partagée via D1 : plus d'enregistrement local.
      setPhotoUrls(current => ({ ...current, [response.data.post.id]: resized }));
      
      await loadRoom(roomData.room.id);
      setNotice('Ta photo a rejoint le carnet du groupe ✳');
      if (soundEnabled) playSound('success');
    } catch {
      setNotice('La photo n’a pas pu être envoyée. Réessaie.');
    } finally {
      setPhotoBusy(false);
      event.target.value = '';
    }
  }

  async function togglePostReaction(postId: string, emoji: string) {
    if (!roomData || reactionBusyPostId) return;
    setReactionBusyPostId(postId);
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/posts/' + encodeURIComponent(postId) + '/reactions', { emoji });
      await loadRoom(roomData.room.id);
      if (soundEnabled) playSound('tap');
    } catch {
      setNotice('Cette réaction n’a pas pu être enregistrée. Réessaie.');
    } finally {
      setReactionBusyPostId('');
    }
  }

  async function submitPostComment(postId: string) {
    if (!roomData || commentBusyPostId) return;
    const text = (commentDrafts[postId] || '').trim();
    if (!text || text.length > 280) return;
    setCommentBusyPostId(postId);
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/posts/' + encodeURIComponent(postId) + '/comments', { text });
      setCommentDrafts(current => ({ ...current, [postId]: '' }));
      await loadRoom(roomData.room.id);
      setCommentOpenPostId(postId);
      setNotice('Ta réponse a rejoint la conversation. ✦');
      if (soundEnabled) playSound('success');
    } catch {
      setNotice('Ta réponse n’a pas pu être envoyée. Réessaie.');
    } finally {
      setCommentBusyPostId('');
    }
  }

  async function deletePostComment(commentId: string) {
    if (!roomData || commentDeleteBusyId) return;
    setCommentDeleteBusyId(commentId);
    try {
      await api.delete('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/comments/' + encodeURIComponent(commentId));
      await loadRoom(roomData.room.id);
      setNotice('Ta réponse a été retirée.');
    } catch {
      setNotice('Impossible de retirer cette réponse. Réessaie.');
    } finally {
      setCommentDeleteBusyId('');
    }
  }

  async function copyPostToClipboard(post: Post) {
    const content = [
      'ENTRE NOUS · ' + post.name,
      new Date(post.createdAt).toLocaleString('fr-FR'),
      '',
      post.prompt,
      post.answer.startsWith('PHOTO:') ? '[Photo partagée dans le salon]' : post.answer,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(content);
      setCopiedPostId(post.id);
      window.setTimeout(() => setCopiedPostId(current => current === post.id ? '' : current), 2200);
    } catch {
      setNotice('La copie n’a pas fonctionné sur cet appareil.');
    }
  }

  async function submitAnswer(event: React.FormEvent) {
    event.preventDefault();
    if (!roomData || !answer.trim() || answerSubmitRef.current) return;
    if (kind === 'vote' && !selectedVote) {
      setNotice('Choisis une personne avant de valider ton vote.');
      return;
    }
    answerSubmitRef.current = true;
    setBusy(true);
    try {
      await api.post(
        '/api/rooms/' + encodeURIComponent(roomData.room.id) + '/posts',
        {
          // Le paquet « Notre groupe » n'a pas de type propre côté API : sa
          // réponse est publiée comme une question, avec le texte résolu
          // (pseudos déjà remplacés) dans le prompt.
          kind: kind === 'custom' ? 'question' : kind,
          prompt: currentPrompt,
          answer: answer.trim(),
          targetId: kind === 'vote' ? selectedVote : undefined,
        }
      );
      setAnswer('');
      setSelectedVote('');
      setSpecialCard(null);
      setRevealPrompt(false);
      setDeckIndex(index => index + 1);
      setNotice('✦ Réponse partagée. La prochaine carte est prête.');
      await loadRoom(roomData.room.id);
      if (soundEnabled) playSound('success');
    } catch {
      setNotice('Ta réponse n’a pas pu être enregistrée.');
    } finally {
      answerSubmitRef.current = false;
      setBusy(false);
    }
  }

  // Carte bonus (secret collectif) : même flux de réponse que les autres
  // cartes — la réponse devient une publication « question » dans le carnet.
  async function submitBonusAnswer(event: React.FormEvent) {
    event.preventDefault();
    if (!roomData || !bonusAnswer.trim() || bonusBusy) return;
    setBonusBusy(true);
    try {
      await api.post(
        '/api/rooms/' + encodeURIComponent(roomData.room.id) + '/posts',
        { kind: 'question', prompt: BONUS_QUESTION, answer: bonusAnswer.trim() }
      );
      setBonusAnswer('');
      setBonusSent(true);
      setNotice('✦ Réponse au secret collectif partagée dans le carnet.');
      await loadRoom(roomData.room.id);
      if (soundEnabled) playSound('success');
    } catch {
      setNotice('Ta réponse au secret collectif n’a pas pu être enregistrée.');
    } finally {
      setBonusBusy(false);
    }
  }

  function passBonusCard() {
    setSecretReveal(false);
    setNotice('✦ Carte bonus passée — elle reste disponible quand tu veux.');
    if (soundEnabled) playSound('tap');
  }

  // Paquet « Notre groupe » (lot G) : ajouter une question modèle au salon.
  // Le texte peut contenir {prénom} : au tirage, l'emplacement est rempli avec
  // le pseudo d'un membre du salon (voir custom-questions.ts).
  async function addCustomQuestion(event: React.FormEvent) {
    event.preventDefault();
    if (!roomData || customBusy) return;
    const text = customQuestionDraft.trim();
    if (text.length < 3) {
      setNotice('Écris une question d’au moins 3 caractères.');
      return;
    }
    setCustomBusy(true);
    try {
      const response = await api.post<{ question: CustomQuestion }>('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/custom-questions', { text });
      setCustomQuestions(list => [...list, response.data.question]);
      setCustomQuestionDraft('');
      setNotice('✦ Question ajoutée au paquet « Notre groupe ».');
    } catch {
      setNotice('Ta question n’a pas pu être ajoutée.');
    } finally {
      setCustomBusy(false);
    }
  }

  // Suppression d'une question du paquet : l'auteur ou le propriétaire du salon
  // (le serveur vérifie aussi ce droit et refuse les autres membres).
  async function deleteCustomQuestion(questionId: string) {
    if (!roomData || customQuestionDeleteBusyId) return;
    setCustomQuestionDeleteBusyId(questionId);
    try {
      await api.delete('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/custom-questions/' + encodeURIComponent(questionId));
      setCustomQuestions(list => list.filter(question => question.id !== questionId));
      if (kind === 'custom' && customQuestions.length <= 1) setKind('question');
      setNotice('Question retirée du paquet « Notre groupe ».');
    } catch {
      setNotice('Cette question n’a pas pu être supprimée.');
    } finally {
      setCustomQuestionDeleteBusyId('');
    }
  }

  async function savePostToMuseum(post: Post) {
    if (!roomData || museum.some(item => item.sourcePostId === post.id)) return;
    setMuseumBusy(true);
    try {
      const response = await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/museum', { postId: post.id });
      setMuseum(current => [response.data.memory as MuseumMemory, ...current]);
      setNotice('Ce moment est conservé dans le musée du cercle. ✦');
      if (soundEnabled) playSound('unlock');
    } catch {
      setNotice('Impossible de conserver ce souvenir. Réessaie.');
    } finally {
      setMuseumBusy(false);
    }
  }

  async function saveMuseumNote() {
    if (!roomData || museumNote.trim().length < 3 || museumBusy) return;
    setMuseumBusy(true);
    try {
      const response = await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/museum', { text: museumNote.trim() });
      setMuseum(current => [response.data.memory as MuseumMemory, ...current]);
      setMuseumNote('');
      setNotice('Ta note a rejoint le musée partagé. ✦');
      if (soundEnabled) playSound('success');
    } catch {
      setNotice('La note n’a pas pu être conservée. Réessaie.');
    } finally {
      setMuseumBusy(false);
    }
  }

  async function removeMuseumMemory(memoryId: string) {
    if (!roomData) return;
    try {
      await api.delete('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/museum/' + encodeURIComponent(memoryId));
      setMuseum(current => current.filter(item => item.id !== memoryId));
      setNotice('Souvenir retiré du musée.');
    } catch {
      setNotice('Seule la personne qui a ajouté ce souvenir peut le retirer.');
    }
  }

  async function chooseNextSpeaker() {
    if (!roomData || roomData.members.length === 0) return;
    const participation = roomData.members.map(member => ({
      member,
      count: roomData.posts.filter(post => post.userId === member.userId).length
    }));
    const leastActive = Math.min(...participation.map(item => item.count));
    let pool = participation.filter(item => item.count === leastActive);
    const withoutLast = pool.filter(item => item.member.userId !== lastSpeaker);
    if (withoutLast.length > 0) pool = withoutLast;
    const chosen = pool[Math.floor(Math.random() * pool.length)].member;
    setNextSpeaker(chosen.name);
    setNextSpeakerId(chosen.userId);
    setLastSpeaker(chosen.userId);
    setNotice('C’est au tour de ' + chosen.name + ' ✦');
        try { await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/speaking-turn', { speakerId: chosen.userId }); } catch { /* le tirage reste local */ }
    
  }
    async function endSpeakingTurn(message: string) {
          if (!roomData) return;
          setNextSpeaker('');
          setNextSpeakerId('');
          setNotice(message);
          try { await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/speaking-turn/done', {}); } catch { /* le tour est déjà effacé localement */ }
    }
  

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setNotice('Copie impossible : sélectionne le lien pour le copier.');
    }
  }

  function backHome() {
    // UX1-NEWS : si le carnet a été lu pendant cette visite, la sortie
    // marque le salon comme vu — les moments arrivés pendant la lecture ne
    // reviendront pas comme « nouveaux » à la prochaine ouverture.
    if (roomData && feedViewedAt !== null) {
      api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/visit').catch(() => undefined);
    }
    setNewsSnapshot(null);
    setFeedViewedAt(null);
    setActiveRoomId('');
    setRoomData(null);
    setShowInvite(false);
    setInviteUrl('');
    setConfirmLeave(false);
  }

  async function leaveRoom() {
    if (!roomData) return;
    setBusy(true);
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/leave');
      backHome();
      await loadRooms();
      setNotice('Tu as quitté ce salon. Tu pourras rejoindre à nouveau avec une invitation.');
    } catch {
      setNotice('Impossible de quitter ce salon pour le moment.');
    } finally {
      setBusy(false);
    }
  }
  async function kickMember(targetUserId: string, targetName: string) {
            if (!roomData) return;
            try {
                    await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/kick', { userId: targetUserId });
                    await loadRoom(roomData.room.id);
                    setNotice(targetName + ' a été exclu(e) du salon.');
            } catch {
                    setNotice('Impossible d’exclure ce membre pour le moment.');
            }
      }
      async function deleteRoom() {
            if (!roomData) return;
            setBusy(true);
            try {
                    await api.post('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/delete', {});
                    backHome();
                    await loadRooms();
                    setNotice('Le salon a été supprimé.');
            } catch {
                    setNotice('Impossible de supprimer ce salon pour le moment.');
            } finally {
                    setBusy(false);
            }
      }
    


  if (loading) {
    return (
      <main className="loading-screen">
        <div className="brand-mark">EN</div>
        <p>On prépare la rencontre…</p>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="auth-screen">
        <div className="topline">
          <span className="brand-mark">EN</span>
          <span className="wordmark">ENTRE NOUS</span>
          <span className="top-note">LE JEU DES VRAIS LIENS</span>
        </div>
        <section className="auth-hero">
          <div className="eyebrow">
            <Sparkles size={15} /> LES CONVERSATIONS QUI RESTENT
          </div>
          <h1>
            On se connaît
            <br />
            <em>vraiment ?</em>
          </h1>
          <p>
            Des questions qui rapprochent, des dilemmes qui révèlent et des
            petits défis pour découvrir les gens autrement.
          </p>
          <div className="auth-art">
            <span className="auth-far-island auth-far-one" aria-hidden="true"><MiniIsland palette="lagoon" /></span>
            <span className="auth-far-island auth-far-two" aria-hidden="true"><MiniIsland palette="rose" /></span>
            <div className="auth-islands">
              <button type="button" className="auth-island" onClick={() => goAuth('register')} aria-label="Créer ton île — créer un compte">
                <MiniIsland palette="moss" />
                <strong>Créer ton île</strong>
                <small>Rejoins le cercle</small>
              </button>
              <button type="button" className="auth-island" onClick={() => goAuth('login')} aria-label="Retrouver ton cercle — se connecter">
                <MiniIsland palette="moon" />
                <strong>Retrouver ton cercle</strong>
                <small>Reviens jouer</small>
              </button>
            </div>
            <span className="art-caption">
              moins de scroll,
              <br />
              plus de nous.
            </span>
          </div>
          {pendingInvite && (
            <div className="invite-banner auth-invite" role="status">
              <div>
                <strong>{inviteRoomId ? 'Tu as une invitation !' : 'Lien d’invitation indisponible'}</strong>
                <p>
                  {inviteRoomId
                    ? <>Tu es invité·e à rejoindre le salon « {inviteRoomTitle} ». Crée ton compte (ou connecte-toi) : tu y entreras directement.</>
                    : (inviteStatus || 'Vérification du lien d’invitation…')}
                </p>
              </div>
            </div>
          )}
          <form onSubmit={authMode === 'forgot' ? requestForgotPassword : authMode === 'reset' ? submitNewPassword : signIn} className="auth-form" style={{display:'grid',gap:12,width:'100%',maxWidth:380,margin:'0 auto'}}>
            <div style={{display:'flex',gap:8,justifyContent:'center'}}>
              <button type="button" className={authMode==='login'?'primary-button':'secondary-button'} onClick={()=>setAuthMode('login')}>Connexion</button>
              <button type="button" className={authMode==='register'?'primary-button':'secondary-button'} onClick={()=>setAuthMode('register')}>Créer un compte</button>
            </div>
            {authMode==='register' && <input aria-label="Pseudo" placeholder="Ton prénom ou pseudo" autoComplete="nickname" maxLength={24} required value={authName} onChange={event=>setAuthName(event.target.value)} style={{padding:'13px 15px',borderRadius:12,border:'1px solid rgba(255,255,255,.24)',background:'rgba(255,255,255,.10)',color:'inherit',font:'inherit',width:'100%',boxSizing:'border-box'}} />}
            <input aria-label="Adresse e-mail" type="email" placeholder="Adresse e-mail" autoComplete="email" hidden={authMode==='reset'} required={authMode!=='reset'} value={authMode==='forgot'?forgotEmail:authEmail} onChange={event=>authMode==='forgot'?setForgotEmail(event.target.value):setAuthEmail(event.target.value)} style={{padding:'13px 15px',borderRadius:12,border:'1px solid rgba(255,255,255,.24)',background:'rgba(255,255,255,.10)',color:'inherit',font:'inherit',width:'100%',boxSizing:'border-box'}} />
            <input aria-label="Mot de passe" type="password" placeholder="Mot de passe (10 caractères minimum)" autoComplete={authMode==='register'||authMode==='reset'?'new-password':'current-password'} hidden={authMode==='forgot'} minLength={authMode==='register'||authMode==='reset'?10:1} required={authMode!=='forgot'} value={authMode==='reset'?resetPasswordValue:authPassword} onChange={event=>authMode==='reset'?setResetPasswordValue(event.target.value):setAuthPassword(event.target.value)} style={{padding:'13px 15px',borderRadius:12,border:'1px solid rgba(255,255,255,.24)',background:'rgba(255,255,255,.10)',color:'inherit',font:'inherit',width:'100%',boxSizing:'border-box'}} />
            <button className="primary-button sign-button" type="submit" disabled={busy}>
              <LogIn size={18} /> {busy?'Connexion…':authMode==='register'?'Créer mon compte':authMode === 'forgot' ? 'Envoyer le lien de réinitialisation' : authMode === 'reset' ? 'Définir le nouveau mot de passe' : 'Se connecter pour jouer'} <ArrowUpRight size={18} />
            </button>
          </form>
          {authMode==='login' && (<p className="fineprint"><button type="button" style={{background:'none',border:'none',color:'inherit',textDecoration:'underline',cursor:'pointer',font:'inherit',padding:0}} onClick={() => { setForgotEmail(authEmail); setForgotMessage(''); setAuthMode('forgot'); }}>Mot de passe oublié ?</button></p>)} {(authMode==='forgot' || authMode==='reset') && (<p className="fineprint"><button type="button" style={{background:'none',border:'none',color:'inherit',textDecoration:'underline',cursor:'pointer',font:'inherit',padding:0}} onClick={() => { setAuthMode('login'); setForgotMessage(''); setResetMessage(''); }}>Retour à la connexion</button></p>)} {verifyMessage && (<p className="fineprint">{verifyMessage}</p>)} {forgotMessage && (<p className="fineprint">{forgotMessage}</p>)} {resetMessage && (<p className="fineprint">{resetMessage}</p>)} <p className="fineprint">Compte privé · Tes salons restent accessibles sur cet appareil et les suivants</p>
        </section>
        {notice && <div className="toast">{notice}</div>}
      </main>
    );
  }

  return (
    <main className="app-shell" onClickCapture={handleButtonSound}>
      {/* UX2-ONBOARDING */}
      {needsOnboarding && user && (
        <Onboarding name={pseudo || user.name} onComplete={completeOnboarding} />
      )}
      {/* Musique d'ambiance : vraie piste audio en boucle (lot C2). */}
      <audio ref={musicRef} src={MUSIC_SRC} loop preload="auto" aria-hidden="true" />
      <header className="topline app-topline">
        <div className="brand-lockup">
          <span className="brand-mark">EN</span>
          <span className="wordmark">ENTRE NOUS</span>
        </div>
        <div className="user-chip">
          <span className="online-dot" />
          {pseudo || user.name || 'Membre'}
        </div>
      </header>

      {roomData ? (
        <section className="room-screen">
          <div className="room-exit-bar"><button className="back-button" onClick={backHome}><ArrowLeft size={17} /> Mes salons</button><div className="sound-console"><button className="sound-toggle" type="button" onClick={toggleSound} aria-label={soundEnabled ? 'Désactiver les sons' : 'Activer les sons'}>{soundEnabled ? <Volume2 size={16}/> : <VolumeX size={16}/>}<span>{soundEnabled ? 'SON ON' : 'SON OFF'}</span></button><label className="ambience-control"><Music size={13}/><input aria-label="Volume de la musique d'ambiance" type="range" min="0" max="100" value={ambienceVolume} onChange={event => changeAmbienceVolume(Number(event.target.value))}/><b>{ambienceVolume}</b></label><label className="effects-control" title="Volume des effets sonores"><Sparkles size={12}/><input aria-label="Volume des effets sonores" type="range" min="0" max="100" value={effectVolume} onChange={event => changeEffectVolume(Number(event.target.value))}/><b>{effectVolume}</b></label></div><button className="leave-room-button" type="button" onClick={()=>setConfirmLeave(true)}>QUITTER LE SALON <DoorOpen size={15}/></button></div>
          {confirmLeave && <div className="leave-confirm"><div><strong>Tu veux partir ?</strong><p>Tu ne verras plus ce salon dans tes espaces. Tu pourras le rejoindre à nouveau avec une invitation.</p></div><button type="button" className="leave-cancel" onClick={()=>setConfirmLeave(false)}>RESTER</button><button type="button" className="leave-confirm-action" disabled={busy} onClick={()=>void leaveRoom()}>{busy?'...':'QUITTER'}</button>{roomData.room.ownerId === user?.userId && <div className="room-manage"><strong>Gérer le salon</strong>{roomData.members.filter(member => member.userId !== user?.userId).map(member => <div key={member.userId} className="room-manage-member"><span>{member.name}</span><button type="button" className="leave-cancel" onClick={() => void kickMember(member.userId, member.name)}>Exclure</button></div>)}<button type="button" className="leave-cancel" onClick={() => setConfirmDeleteRoom(true)}>Supprimer le salon</button>{confirmDeleteRoom && <div className="room-manage-delete"><p>Supprimer définitivement ce salon et tout son contenu ?</p><button type="button" className="leave-cancel" onClick={() => setConfirmDeleteRoom(false)}>Annuler</button><button type="button" className="leave-confirm-action" disabled={busy} onClick={() => void deleteRoom()}>{busy ? '...' : 'Supprimer'}</button></div>}</div>}</div>}
          <div className="room-heading">
            <div>
              <div className="eyebrow">
                SALON PRIVÉ <span className="live-dot" /> EN DIRECT
              </div>
              <h1>{roomData.room.title}</h1>
              <p>
                {roomData.members.length} personne
                {roomData.members.length > 1 ? 's' : ''} dans la conversation
                {onlineCount > 0 && <> · {onlineCount} en ligne</>}
              </p>
              {/* UX1-NEWS */}
              {newsBadgeCount > 0 && (
                <button type="button" className="whats-new-badge" onClick={() => openIslandPage('memories')} aria-label={formatWhatsNewLabel(newsBadgeCount) + ' dans le carnet — voir les nouveautés'}>
                  <span aria-hidden="true">✦</span> {formatWhatsNewLabel(newsBadgeCount)}
                </button>
              )}
            </div>
            <button
              className="icon-button"
              onClick={createInvite}
              aria-label="Inviter des amis"
            >
              <Link2 size={19} />
            </button>
          </div>
          {/* UX4-PRESENCE */}
          <div className="member-row">
            {roomData.members.map((member, index) => (
              <div
                className="member-avatar"
                key={member.userId}
                title={member.bio ? `${member.name} — ${member.bio}` : member.name} style={{ backgroundColor: member.color || undefined }}
              >
                {member.name.slice(0, 1).toUpperCase()}
                <span>{index === 0 ? '✦' : ''}</span>
                <i className={'presence-dot' + (isOnline(member.lastSeenAt) ? ' is-online' : '')} aria-label={member.name + (isOnline(member.lastSeenAt) ? ' en ligne' : ' hors ligne')} />
              </div>
            ))}
            <button className="add-member" onClick={createInvite}>
              <Plus size={17} />
            </button>
          </div>

          <div className="member-profiles">
  {roomData.members.filter(member => member.bio || member.color).map(member => (
    <div key={member.userId} className="member-profile">
      <span className="member-profile-color" style={{ backgroundColor: member.color || undefined }} />
      <span className="member-profile-name">{member.name}</span>
      {member.bio && (<span className="member-profile-bio">{member.bio}</span>)}
    </div>
  ))}
</div>
<nav className="island-page-nav" aria-label="Pages de l'île">
            {([{id:'map',label:'Carte',icon:'⌖'},{id:'play',label:'Jouer',icon:'✧'},{id:'secrets',label:'Secrets',icon:'☾'},{id:'links',label:'Liens',icon:'♡'},{id:'memories',label:'Souvenirs',icon:'▤'}] as const).map(page => <button type="button" key={page.id} className={activeIslandPage === page.id ? 'island-page-tab active' : 'island-page-tab'} aria-current={activeIslandPage === page.id ? 'page' : undefined} onClick={() => openIslandPage(page.id)}><span>{page.icon}</span><small>{page.label}</small></button>)}
          </nav>
          {([
            { id: 'map', className: 'scene-map', glyph: '⌖', eyebrow: 'VUE D’ENSEMBLE', title: 'Les terres du cercle', note: 'Un territoire façonné par vos moments partagés.' },
            { id: 'play', className: 'scene-play', glyph: '✧', eyebrow: 'PLACE DES RENCONTRES', title: 'Le feu de camp', note: 'Piochez une carte, prenez la parole et laissez la soirée vous surprendre.' },
            { id: 'secrets', className: 'scene-secrets', glyph: '☾', eyebrow: 'OBSERVATOIRE & GROTTE', title: 'Les lieux de l’inavoué', note: 'Les votes restent dans l’ombre. Les murmures attendent une intuition.' },
            { id: 'links', className: 'scene-links', glyph: '♡', eyebrow: 'BIBLIOTHÈQUE & JARDIN', title: 'Le jardin des liens', note: 'Quelques mots sincères peuvent dessiner une constellation.' },
            { id: 'memories', className: 'scene-memories', glyph: '▤', eyebrow: 'ARCHIVES DU CERCLE', title: 'La maison des souvenirs', note: 'Retrouvez les traces, les histoires et les instants à garder.' }
          ] as const).filter(page => page.id === activeIslandPage).map(page => <section key={page.id} className={'island-scene-intro ' + page.className} aria-label={page.title}>
            <div className="island-scene-art" aria-hidden="true"><span className="scene-orbit scene-orbit-one"/><span className="scene-orbit scene-orbit-two"/><span className="scene-glyph">{page.glyph}</span><i className="scene-spark scene-spark-one">✦</i><i className="scene-spark scene-spark-two">✧</i></div>
            <div className="island-scene-copy"><span>{page.eyebrow}</span><h2>{page.title}</h2><p>{page.note}</p></div>
          </section>)}
          {activeIslandPage === 'map' && <>
          <section className="island-exploration" aria-label="Explorer les lieux de l'île">
            <div className="island-exploration-heading"><span>✧ TON ÎLE, TES LIEUX</span><small>Choisis un endroit pour t'y rendre</small></div>
            <div className="island-interior-map">
              <svg className={'interior-landscape island-growth-' + islandGrowthLevel} viewBox="0 0 700 310" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
                <defs><linearGradient id="islandSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#245c67"/><stop offset="1" stopColor="#142c45"/></linearGradient><linearGradient id="islandMeadow" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#8cae7a"/><stop offset="1" stopColor="#466e61"/></linearGradient></defs>
                <path d="M0 0H700V310H0Z" fill="url(#islandSea)"/><g fill="none" stroke="#a5d9c0" opacity=".2"><path d="M0 55Q160 25 310 58T700 45"/><path d="M0 240Q170 210 350 245T700 225"/></g>
                <path d="M65 175Q83 95 182 94Q231 31 337 65Q411 23 493 87Q602 87 644 170Q629 247 529 260Q404 298 297 265Q151 288 65 175Z" fill="#263d3e"/>
                <path d="M78 163Q104 102 190 107Q251 49 338 78Q415 40 486 99Q581 95 625 166Q600 232 513 244Q402 278 303 247Q158 268 78 163Z" fill="url(#islandMeadow)" stroke="#c1d3a0" strokeWidth="4"/>
                <path d="M115 172Q185 130 258 165T393 159T575 168" fill="none" stroke="#e4d29c" strokeWidth="9" strokeLinecap="round" strokeDasharray="2 10"/>
                <path d="M240 130L275 66L308 130M392 128L425 79L452 130" fill="#657b7c" stroke="#d1d8c2" strokeWidth="5"/>
                <g fill="#304f46" stroke="#b3c994" strokeWidth="2"><path d="M139 158l-18-37 18-28 19 28zM558 172l-17-35 17-27 18 27zM183 218l-12-25 12-19 13 19z"/></g>
                <g fill="#473d58" stroke="#efd49e" strokeWidth="3"><path d="M305 151V109l31-29 31 29v42zM365 168V132l25-23 25 23v36zM455 169V141l20-19 20 19v28z"/></g>
                <g fill="#ffe2a1"><rect x="328" y="119" width="14" height="23"/><rect x="379" y="141" width="12" height="17"/><rect x="466" y="146" width="10" height="16"/></g>
                <g fill="#fff0c6"><circle cx="336" cy="111" r="4"/><circle cx="390" cy="134" r="3"/><circle cx="471" cy="139" r="3"/></g>
                <g className="island-memory-lights">{Array.from({length:Math.min(14, Math.floor(answeredCount / 2))}, (_, index) => <g key={index}><circle cx={145 + ((index * 67) % 405)} cy={115 + ((index * 29) % 92)} r={index % 3 === 0 ? 4 : 2.5}/><circle cx={145 + ((index * 67) % 405)} cy={115 + ((index * 29) % 92)} r={index % 3 === 0 ? 9 : 6} className="island-light-halo"/></g>)}</g>
                {answeredCount >= 3 && <g className="island-grown-garden"><path d="M205 194q-10-18 0-28q10 10 0 28m0-8q-14-12-20-4q8 13 20 4M520 205q-10-18 0-28q10 10 0 28m0-8q-14-12-20-4q8 13 20 4" fill="#b8d59a" stroke="#dce9b6" strokeWidth="2"/><circle cx="205" cy="166" r="5" fill="#f4d59b"/><circle cx="520" cy="177" r="5" fill="#f4d59b"/></g>}
                {answeredCount >= 8 && <g className="island-grown-arch"><path d="M260 151v-17q0-28 28-28t28 28v17" fill="none" stroke="#e9d5a2" strokeWidth="7"/><path d="M260 151h56" stroke="#e9d5a2" strokeWidth="5"/><circle cx="288" cy="104" r="5" fill="#fff0c6"/></g>}{answeredCount >= 12 && <g className="island-grown-tower"><path d="M548 176V112l23-22 23 22v64z" fill="#526276" stroke="#e9d5a2" strokeWidth="4"/><path d="M566 90V72h10v18" fill="#e9d5a2"/><circle cx="571" cy="116" r="5" fill="#fff0c6"/></g>}{answeredCount >= 16 && <g className="island-grown-bridge"><path d="M225 209q48-55 96 0" fill="none" stroke="#e7cf9d" strokeWidth="7"/></g>}{roomData.members.length >= 4 && <g className="island-grown-homes"><path d="M92 178v-21l18-17 18 17v21zM585 202v-20l16-15 16 15v20z" fill="#66516a" stroke="#e9d5a2" strokeWidth="3"/></g>}
              </svg>
            </div>
            <div className="interior-map-caption"><span>LE SENTIER DES RENCONTRES</span><i>✦</i><span>{roomData.members.length} voyageurs · {answeredCount} traces · {islandGrowthNames[islandGrowthLevel]}</span></div>
            <div className="island-growth-meter"><div><span>ÉVOLUTION DU TERRITOIRE</span><strong>ÉTAPE {islandGrowthLevel + 1} / 7</strong></div><i><b style={{width:((islandGrowthLevel + 1) / 7 * 100) + '%'}}/></i><small>{Math.max(0, ((islandGrowthLevel + 1) * 4) - answeredCount)} moment(s) avant la prochaine transformation</small></div>
            <div className="island-landmark-list" aria-label="Choisir un lieu à explorer">
              {[
                {id:'game-panel',name:'Place des rencontres',kind:'Jeux & cartes',glyph:'✧',tone:'plaza',show:true},
                {id:'feature-votes',name:'Observatoire',kind:'Votes secrets',glyph:'◉',tone:'observatory',show:unlockedFeatures.includes('votes')},
                {id:'feature-whispers',name:'Grotte des murmures',kind:'Messages anonymes',glyph:'☾',tone:'cave',show:unlockedFeatures.includes('whispers')},
                {id:'feature-grimoire',name:'Bibliothèque des liens',kind:'Grimoire',glyph:'⌘',tone:'library',show:unlockedFeatures.includes('bonds')},
                {id:'feature-duos',name:'Jardin des rencontres',kind:'Missions & duos',glyph:'♧',tone:'garden',show:unlockedFeatures.includes('duos')},
                {id:'feed-section',name:'Place des souvenirs',kind:'Carnet collectif',glyph:'▤',tone:'archive',show:true},
                {id:'feature-museum',name:'Musée des traces',kind:'Souvenirs conservés',glyph:'✦',tone:'museum',show:unlockedFeatures.includes('museum')},
                {id:'progression-desk',name:'Phare des découvertes',kind:'Progression',glyph:'⌁',tone:'lighthouse',show:true}
              ].filter(place => place.show).map((place,index) => <button type="button" className={'island-landmark landmark-'+place.tone} key={place.id} style={{'--landmark-index':index} as React.CSSProperties} onClick={() => openIslandPage(place.id === 'game-panel' ? 'play' : place.id === 'feature-votes' || place.id === 'feature-whispers' ? 'secrets' : place.id === 'feature-grimoire' || place.id === 'feature-duos' ? 'links' : place.id === 'feed-section' || place.id === 'feature-museum' ? 'memories' : 'map')}><span className="landmark-glyph">{place.glyph}</span><span className="landmark-copy"><strong>{place.name}</strong><small>{place.kind}</small></span><ArrowUpRight size={15}/></button>)}
            </div>
          </section>
          <section className="progression-desk" id="progression-desk" aria-label="Progression des découvertes">
            <button type="button" className="progression-desk-toggle" onClick={() => setShowProgress(value => !value)} aria-expanded={showProgress}>
              <span className="progression-desk-seal">✦</span>
              <span><small>PARCOURS DU CERCLE</small><strong>{unlockedFeatures.length} / {progressionStages.length} découvertes éveillées</strong><i><b style={{ width: (unlockedFeatures.length / progressionStages.length * 100) + '%' }} /></i></span>
              <span className="progression-desk-arrow">{showProgress ? '−' : '+'}</span>
            </button>
            {showProgress && <div className="progression-desk-content">
              <p>{answeredCount === 0 ? 'Le groupe n’a pas encore partagé de moment. Chaque publication du carnet fait avancer le cercle.' : answeredCount + ' moment' + (answeredCount > 1 ? 's' : '') + ' partagé' + (answeredCount > 1 ? 's' : '') + ' par le groupe dans ce salon.'}</p>
              <div className="progression-stage-list">{progressionStages.map(stage => {
                const unlocked = unlockedFeatures.includes(stage.id);
                return <article className={unlocked ? 'progression-stage unlocked' : 'progression-stage'} key={stage.id}>
                  <span className="progression-stage-icon">{unlocked ? stage.icon : '◇'}</span>
                  <div><strong>{unlocked ? stage.name : 'Une découverte à venir'}</strong><small>{unlocked ? stage.description : Math.max(0, stage.at - answeredCount) + ' moment' + (stage.at - answeredCount > 1 ? 's' : '') + ' du groupe avant le prochain éveil'}</small></div>
                  {unlocked ? <button type="button" onClick={() => replayProgressTutorial(stage.id)}>REVOIR</button> : <span className="progression-lock">SCELLÉ</span>}
                </article>;
              })}</div>
              {nextDiscovery && <div className="progression-next-hint">✧ Prochaine découverte : encore {Math.max(0, nextDiscovery.at - answeredCount)} moment{nextDiscovery.at - answeredCount > 1 ? 's' : ''} du groupe à partager.</div>}
            </div>}
          </section>
          </>}
          {activeIslandPage === 'secrets' && <>
          {!unlockedFeatures.includes('votes') && !unlockedFeatures.includes('whispers') && <div className="island-page-empty"><span>☾</span><h2>Les secrets sont encore scellés</h2><p>Partagez quelques moments dans le jeu pour éveiller les lieux cachés de cette île.</p></div>}
          {unlockedFeatures.includes('votes') ? <section className="group-vote-club island-place island-observatory" id="feature-votes">
            <div className="group-vote-heading">
              <span className="group-vote-stamp">01 / LES SECRETS</span>
              <span className="group-vote-eye">◉</span>
              <div className="event-label">LE CERCLE DES SOUS-ENTENDUS</div>
              <h2>Qui pense quoi ?</h2>
              <p>Tout le monde choisit en privé. Les résultats restent cachés jusqu’au dernier vote.</p>
            </div>
            {!groupVote?.round ? <div className="group-vote-start">
              <div className="group-vote-question">{groupVotePrompts[groupVotePromptIndex % groupVotePrompts.length]}</div>
              <button type="button" className="group-vote-change" onClick={() => setGroupVotePromptIndex(index => (index + 1) % groupVotePrompts.length)}>UNE AUTRE QUESTION ↻</button>
              <button type="button" className="group-vote-launch" disabled={groupVoteBusy || roomData.members.length < 2} onClick={() => void startGroupVote()}>{groupVoteBusy ? 'OUVERTURE…' : 'OUVRIR LE SCRUTIN ✦'}</button>
              {roomData.members.length < 2 && <small>Il faut au moins deux personnes pour ouvrir le scrutin.</small>}
            </div> : groupVote.round.status === 'open' ? <div className="group-vote-live">
              <div className="group-vote-question">{groupVote.round.prompt}</div>
              <div className="group-vote-progress"><span>{groupVote.voteCount} / {groupVote.totalMembers} votes · {groupVote.predictionCount} / {groupVote.totalMembers} prédictions</span><div><i style={{width:(Math.min(groupVote.voteCount, groupVote.predictionCount) / Math.max(1, groupVote.totalMembers) * 100) + '%'}}/></div></div>
              {!groupVote.isParticipant ? <div className="group-vote-sealed"><span>✦</span><strong>Cette manche était déjà ouverte à ton arrivée.</strong><small>Tu pourras participer au prochain scrutin. Les votes en cours restent inchangés.</small></div> : groupVote.myVoteTargetId ? <div className="group-vote-sealed"><span>✦</span><strong>Ton choix est dans l’urne.</strong><small>Il restera invisible jusqu’à la révélation collective.</small></div> : <div className="group-vote-choices"><span className="event-label">1 · TON VOTE SECRET</span>{roomData.members.filter(member => groupVote.participantIds.includes(member.userId)).map(member => <button type="button" key={member.userId} disabled={groupVoteBusy} onClick={() => void castGroupVote(member.userId)}><i>{member.name.slice(0,1).toUpperCase()}</i><span>{member.name}</span><b>VOTER ↗</b></button>)}</div>}
              {groupVote.isParticipant && groupVote.myVoteTargetId && (groupVote.myPredictionTargetId ? <div className="group-vote-sealed prediction-sealed"><span>◎</span><strong>Ta prédiction est scellée.</strong><small>Tu découvriras si tu avais vu juste après la révélation.</small></div> : <div className="group-vote-choices prediction-choices"><span className="event-label">2 · QUI PENSES-TU QUI VA GAGNER ?</span>{roomData.members.filter(member => groupVote.participantIds.includes(member.userId)).map(member => <button type="button" key={member.userId} disabled={groupVoteBusy} onClick={() => void castGroupPrediction(member.userId)}><i>?</i><span>{member.name}</span><b>PRÉDIRE ↗</b></button>)}</div>)}
              <button type="button" className="group-vote-reveal" disabled={groupVoteBusy || groupVote.voteCount < groupVote.totalMembers || groupVote.predictionCount < groupVote.totalMembers} onClick={() => void revealGroupVote()}>{groupVote.voteCount < groupVote.totalMembers || groupVote.predictionCount < groupVote.totalMembers ? 'VOTES ET PRÉDICTIONS REQUIS' : 'RÉVÉLER LES SECRETS ✦'}</button>
            </div> : <div className="group-vote-results">
              <div className="group-vote-question">{groupVote.round.prompt}</div>
              <div className="group-vote-result-title">LES URNES SONT OUVERTES</div>
              <div className="group-vote-prediction-score">◎ {groupVote.correctPredictionCount} / {groupVote.totalMembers} personnes avaient vu juste</div>
              {groupVote.results.map((result,index) => <div className="group-vote-result-row" key={result.userId}><span className="group-vote-rank">{index === 0 ? '✦' : String(index + 1).padStart(2,'0')}</span><strong>{result.name}</strong><div><i style={{width:(result.count / Math.max(1, ...groupVote.results.map(item => item.count)) * 100) + '%'}}/></div><b>{result.count}</b><small className="prediction-result">◎ {result.predictedCount} prédiction{result.predictedCount > 1 ? 's' : ''}</small></div>)}
              <button type="button" className="group-vote-launch" disabled={groupVoteBusy} onClick={() => { setGroupVote(null); setGroupVotePromptIndex(index => (index + 1) % groupVotePrompts.length); }}>{'LANCER LA PROCHAINE MANCHE ↗'}</button>
            </div>}
          </section> : null}
          {unlockedFeatures.includes('whispers') ? <section className="whisper-club island-place island-cave" id="feature-whispers">
            <div className="whisper-heading">
              <span className="event-label">BOÎTE À MURMURES · ANONYME</span>
              <h2>Ce qu’on n’ose pas signer.</h2>
              <p>Un compliment, une confession ou une question. Ton identité reste secrète jusqu’à ce que tout le monde ait tenté de deviner.</p>
            </div>
            <div className="whisper-compose">
              <div className="whisper-kinds">
                <button type="button" className={whisperKind === 'compliment' ? 'whisper-kind active' : 'whisper-kind'} onClick={() => setWhisperKind('compliment')}>♡ COMPLIMENT</button>
                <button type="button" className={whisperKind === 'confession' ? 'whisper-kind active' : 'whisper-kind'} onClick={() => setWhisperKind('confession')}>◉ CONFESSION</button>
                <button type="button" className={whisperKind === 'question' ? 'whisper-kind active' : 'whisper-kind'} onClick={() => setWhisperKind('question')}>? QUESTION</button>
              </div>
              <textarea value={whisperText} maxLength={260} onChange={event => setWhisperText(event.target.value)} placeholder={whisperKind === 'compliment' ? 'Quelqu’un ici mérite de l’entendre…' : whisperKind === 'confession' ? 'Un secret que tu peux enfin déposer…' : 'Une question que tu aimerais poser sans signer…'} />
              <div className="whisper-compose-foot"><span>{whisperText.length}/260 · anonyme</span><button type="button" className="whisper-send" disabled={whisperBusy || whisperText.trim().length < 3} onClick={() => void sendWhisper()}>{whisperBusy ? 'ENVOI…' : 'DÉPOSER LE MOT ✦'}</button></div>
            </div>
            <div className="whisper-list">
              {whispers.filter(message => !hiddenWhispers.includes(message.id)).length === 0 ? <div className="whisper-muted">La boîte est vide. Quelqu’un osera peut-être commencer…</div> : whispers.filter(message => !hiddenWhispers.includes(message.id)).map(message => (
                <article className="whisper-slip" key={message.id}>
                  <div className="whisper-slip-top"><span>{message.kind === 'compliment' ? '♡ MOT DOUX' : message.kind === 'confession' ? '◉ CONFESSION' : '? QUESTION ANONYME'}</span><button type="button" className="whisper-skip" onClick={() => setHiddenWhispers(items => [...items, message.id])}>PASSER ×</button></div>
                  <p>{message.text}</p>
                  <div className="whisper-guess-meta"><span>{message.guessCount}/{message.totalGuessers} intuitions</span><span>{message.isMine ? 'TON MESSAGE' : message.authorRevealed ? 'IDENTITÉ RÉVÉLÉE' : 'AUTEUR INCONNU'}</span></div>
                  {message.authorRevealed ? <><div className="whisper-reveal">C’était {message.authorName} ✦</div><div className="whisper-result-line">{message.results.map(result => <span key={result.userId}>{result.name} · {result.count}</span>)}</div></> : message.isMine ? <div className="whisper-reveal">Ton identité est encore dans l’ombre. Laisse le groupe mener l’enquête.</div> : message.myGuessTargetId ? <div className="whisper-reveal">Ton intuition est scellée. Attends les autres.</div> : <div className="whisper-choices">{roomData.members.filter(member => member.userId !== user?.userId).map(member => <button type="button" key={member.userId} disabled={whisperBusy} onClick={() => void guessWhisper(message.id, member.userId)}>{member.name} ?</button>)}</div>}
                </article>
              ))}
            </div>
          </section> : null}
          </>}
          {activeIslandPage === 'links' && <>
          {!unlockedFeatures.includes('bonds') && !unlockedFeatures.includes('duos') && <div className="island-page-empty"><span>♡</span><h2>Les liens attendent leur éveil</h2><p>Continue à jouer pour découvrir la bibliothèque et le jardin secret.</p></div>}
          {unlockedFeatures.includes('bonds') && <div id="feature-grimoire"><Grimoire roomId={roomData.room.id} members={roomData.members} currentUserId={user.userId} lettersUnlocked={unlockedFeatures.includes('letters')} /></div>}
          {unlockedFeatures.includes('duos') ? <div id="feature-duos">{secretMission && <section className={'secret-mission-card' + (secretMission.completed ? ' mission-complete' : '')}>
            <div className="mission-seal"><LockKeyhole size={19} /></div>
            <div className="mission-copy">
              <span className="event-label">TON CONTRAT SECRET · PERSONNE D’AUTRE NE LE VOIT</span>
              <h3>{secretMission.completed ? 'Mission accomplie ✦' : 'Une mission pour toi.'}</h3>
              <p>{secretMission.text}</p>
              <small>{secretMission.completed ? 'Tu as gardé ton secret jusqu’au bout.' : 'Joue-la discrètement pendant la soirée. Tu peux aussi la laisser de côté.'}</small>
            </div>
            {!secretMission.completed && <button type="button" className="mission-done" onClick={completeSecretMission} disabled={missionBusy}>{missionBusy ? '...' : 'MISSION FAITE ✓'}</button>}
            {secretMission.completed && <span className="mission-stamp">VALIDÉE</span>}
          </section>}
          {secretRole && <section className={'secret-role-card' + (secretRole.completed ? ' role-complete' : '')}>
            <div className="secret-role-top"><span>RÔLE SECRET</span><span>♜</span></div>
            <div className="secret-role-mark">RÔLE CONFIDENTIEL · TOI SEUL(E)</div>
            <h3>{secretRole.title}</h3>
            <p>{secretRole.text}</p>
            <div className="secret-role-bottom">{secretRole.completed ? <strong>RÔLE ACCOMPLI ✦</strong> : <><small>Joue ton personnage sans révéler ton objectif.</small><button type="button" onClick={completeSecretRole} disabled={roleBusy}>{roleBusy ? '...' : 'OBJECTIF RÉUSSI ✓'}</button></>}</div>
          </section>}
          {roomData.members.length >= 2 && <section className="duo-club island-place island-garden">
            <div className="duo-side-note">TIRAGE SECRET</div>
            <div className="duo-heading">
              <span className="event-label">LES DUOS DU DESTIN</span>
              <h3>Deux personnes. Un secret commun.</h3>
              <p>Le hasard vous associe. Chaque binôme reçoit sa propre mission, invisible aux autres.</p>
            </div>
            {!duoChallenge?.assignment && <div className="duo-empty">
              <span className="duo-orbit">↗</span><p>Personne ne sait encore avec qui il fera équipe.</p>
              <button type="button" onClick={() => void startDuoChallenge()} disabled={duoBusy}>MÉLANGER LES CARTES ✦</button>
            </div>}
            {duoChallenge?.assignment && <div className="duo-ticket">
              <div className="duo-ticket-top"><span>TON BINÔME</span><span>{duoChallenge.assignment.partnerId ? '♧ DUO SECRET' : '✳ CARTE SOLO'}</span></div>
              <div className="duo-partner">{duoChallenge.assignment.partnerName}</div>
              <p>{duoChallenge.assignment.missionText}</p>
              <div className="duo-status"><span>{duoChallenge.assignment.completed ? '✓ TA PART EST VALIDÉE' : 'MISSION À ACCOMPLIR'}</span><span>{duoChallenge.partnerCompleted ? 'PARTENAIRE OK' : 'PARTENAIRE EN MISSION'}</span></div>
              {!duoChallenge.assignment.completed && <button type="button" className="duo-complete" onClick={() => void completeDuoChallenge()} disabled={duoBusy}>MISSION RÉUSSIE ✓</button>}
              {duoChallenge.assignment.completed && !duoChallenge.roundComplete && <div className="duo-waiting">Le prochain tirage attend que tout le cercle ait terminé.</div>}
              {duoChallenge.roundComplete && <button type="button" className="duo-next" onClick={() => void startDuoChallenge()} disabled={duoBusy}>{duoBusy ? 'MÉLANGE…' : 'NOUVEAU TIRAGE ↗'}</button>}
            </div>}
            <div className="duo-foot">{duoChallenge ? duoChallenge.completedCount + '/' + duoChallenge.totalMembers + ' missions validées dans le cercle' : 'Les binômes ne sont pas affichés publiquement.'}</div>
          </section>}</div> : null}
          </>}
          {activeIslandPage === 'play' && <>
          <div className="speaker-picker">
            <div className="speaker-copy">
              <span className="event-label">TOUR DE PAROLE</span>
              <strong>{nextSpeaker ? 'À toi, ' + nextSpeaker + ' ✦' : 'Qui ouvre le bal ?'}</strong>
              <p>{nextSpeaker ? 'Le groupe t’écoute. Tu peux répondre, passer ou choisir quelqu’un d’autre.' : 'Le tirage favorise les personnes qui ont le moins participé.'}</p>
              <div className="speaker-stats">
                {roomData.members.map(member => {
                  const count = roomData.posts.filter(post => post.userId === member.userId).length;
                  return <span key={member.userId} className={nextSpeakerId === member.userId ? 'speaker-stat is-current' : 'speaker-stat'}>{member.name}<b>{count}</b></span>;
                })}
              </div>
            </div>
            <div className="speaker-actions">
              <button type="button" onClick={chooseNextSpeaker}>{nextSpeaker ? 'AU SUIVANT' : 'TIRER AU SORT'} ✧</button>
              {nextSpeaker && <><button type="button" className="speaker-done" onClick={() => void endSpeakingTurn('Tour terminé. Le prochain tirage favorisera les moins entendus.')}>C’EST FAIT ✓</button><button type="button" className="speaker-pass" onClick={() => void endSpeakingTurn('Tour passé, sans publication. Le prochain tirage continue la rotation.')}>JE PASSE ↗</button></>}
            </div>
          </div>
          <section className={'mood-director mood-' + moodProfile.accent}>
            <div className="mood-orbit" aria-hidden="true">✳</div>
            <div className="mood-heading">
              <span className="event-label">AMBIANCE DU GROUPE · {answeredCount} MOMENT{answeredCount === 1 ? '' : 'S'}</span>
              <h3>{moodProfile.name}</h3>
              <p>{moodProfile.note}</p>
            </div>
            <div className="mood-suggestions">
              {moodProfile.ideas.map((idea, index) => (
                <button type="button" key={idea.label} className={'mood-idea mood-idea-' + index} onClick={() => {
                  setSpecialCard({ label: idea.label.toUpperCase(), kind: idea.kind, text: idea.text });
                  setEventMode(false);
                  setKind(idea.kind);
                  setDeckIndex(0);
                  setAnswer('');
                  setSelectedVote('');
                  setRevealPrompt(true);
                  if (soundEnabled) playSound('unlock');
                }}>
                  <span>{index === 0 ? '✦ PROPOSITION DU GROUPE' : '↗ AUTRE PISTE'}</span>
                  <strong>{idea.label}</strong>
                  <small>{idea.kind === 'photo' ? 'Défi photo' : idea.kind === 'vote' ? 'Vote collectif' : idea.kind === 'dilemma' ? 'Dilemme' : 'Question'}</small>
                </button>
              ))}
            </div>
          </section>
          <div className="game-panel island-place island-plaza" id="game-panel">
            <div className="special-draw-bar">
              <div><span className="event-label">CARTES SURPRISE</span><strong>Changer les règles un instant</strong><small>Une carte spéciale remplace temporairement la carte habituelle.</small></div>
              <button type="button" onClick={() => { const card = specialCards[specialCardIndex % specialCards.length]; setSpecialCard(card); setSpecialCardIndex(index => index + 1); setEventMode(false); setKind(card.kind); setDeckIndex(0); setAnswer(''); setSelectedVote(''); setRevealPrompt(true); if (soundEnabled) playSound('reveal'); }}>PIOCHER ✦</button>
            </div>
            {specialCard && !eventMode && <div className="special-card-tag"><span>✦ CARTE SPÉCIALE · {specialCard.label}</span><button type="button" onClick={() => { setSpecialCard(null); setRevealPrompt(false); setAnswer(''); }}>RETOUR AU PAQUET CLASSIQUE</button></div>}
            <div className="event-ribbon">
              <div>
                <span className="event-label">MINI-PARCOURS · FACULTATIF</span>
                <h3>{eventMode ? eventCards[eventStep].label : 'Le rituel en quatre actes'}</h3>
                <p>{eventMode ? eventCards[eventStep].text : 'Quatre cartes enchaînées pour structurer la soirée. Vous pouvez l’ignorer.'}</p>
              </div>
              <button className="event-launch" onClick={() => {
                setEventMode(true);
                setSpecialCard(null);
                if (soundEnabled) playSound('unlock');
                setKind(eventCards[eventStep].kind);
                setDeckIndex(eventStep);
                setRevealPrompt(true);
                setAnswer('');
              }}>{eventMode ? 'JOUER CET ACTE' : 'LANCER'} <ArrowUpRight size={16}/></button>
              {eventMode && <div className="event-steps">
                {eventCards.map((card,index)=><button key={card.label} className={index===eventStep?'event-step active':'event-step'} onClick={()=>{setEventStep(index);setKind(card.kind);setDeckIndex(index);setRevealPrompt(true);setAnswer('')}}><span>{String(index+1).padStart(2,'0')}</span>{card.label}</button>)}
                <button className="event-step next-step" onClick={()=>{setEventStep((eventStep+1)%eventCards.length);setKind(eventCards[(eventStep+1)%eventCards.length].kind);setDeckIndex((eventStep+1)%eventCards.length);setRevealPrompt(true);setAnswer('')}}>ACTE SUIVANT ↗</button>
                <button className="event-step" onClick={()=>{setEventMode(false);setEventStep(0);setDeckIndex(0);setRevealPrompt(false);setAnswer('');setNotice('Le rituel est terminé. À vous de poursuivre la soirée ✦')}}>TERMINER LE RITUEL ✓</button>
              </div>}
            </div>
            <div className="panel-kicker">
              <Sparkles size={15} /> LE JEU PRINCIPAL · CHOISISSEZ UNE CARTE
            </div>
            {kind === 'custom' ? (
              <p className="custom-pack-note">PAQUET « NOTRE GROUPE » · ÉCRIT PAR VOTRE SALON — L’INTENSITÉ NE S’APPLIQUE PAS ICI, LES QUESTIONS SONT LES VÔTRES.</p>
            ) : (
            <div className="intensity-selector" aria-label="Intensité des cartes">
              <button className={intensity==='mix'?'intensity-active':''} onClick={()=>{setIntensity('mix');setDeckIndex(0);setAnswer('');setSelectedVote('');setRevealPrompt(false);if(soundEnabled)playSound('tap');}}>Mélange ✦</button>
              <button className={intensity==='deep'?'intensity-active':''} onClick={()=>{setIntensity('deep');setDeckIndex(0);setAnswer('');setSelectedVote('');setRevealPrompt(false);if(soundEnabled)playSound('tap');}}>À cœur ouvert ♡</button>
              <button className={intensity==='spicy'?'intensity-active':''} onClick={()=>{setIntensity('spicy');setDeckIndex(0);setAnswer('');setSelectedVote('');setRevealPrompt(false);}}>Spicy 🔥</button>
            </div>
            )}
            <div className="club-category-grid room-mode-grid">
              {[
                {id:'question',label:'Questions',icon:MessageCircle},
                {id:'dilemma',label:'Dilemmes',icon:HelpCircle},
                {id:'photo',label:'Défis photo',icon:Camera},
                {id:'vote',label:'Votes',icon:Crown},
                ...(customQuestions.length > 0 ? [{id:'custom',label:'Notre groupe',icon:Users}] : []),
              ].map((category,index) => {
                const Icon = category.icon;
                return <button key={category.id} type="button" className={'club-category room-mode-tile room-mode-'+category.id+(kind===category.id?' mode-selected':'')} onClick={() => {setSpecialCard(null);setKind(category.id);setDeckIndex(0);setAnswer('');setRevealPrompt(false);setSelectedVote('');if(soundEnabled)playSound('tap');}}>
                  <span className="tile-art"><Icon size={category.id==='question'?43:category.id==='dilemma'?42:category.id==='photo'?43:38}/></span>
                  <strong>{category.label}</strong><b><ArrowUpRight size={16}/></b>
                </button>;
              })}
            </div>
            <button
              type="button"
              key={kind + '-' + deckIndex + '-' + currentPrompt}
              className={'prompt-card prompt-kind-' + kind + (revealPrompt ? ' prompt-revealed' : ' prompt-hidden')}
              onClick={() => { setRevealPrompt(value => !value); if (soundEnabled) playSound(revealPrompt ? 'tap' : 'unlock'); }}
              aria-expanded={revealPrompt}
            >
              <div className="prompt-meta">
                <span>{specialCard && !eventMode ? 'CARTE SPÉCIALE' : 'CARTE ' + String(deckIndex + 1).padStart(2, '0')}</span>
                <span>
                  {kind === 'photo'
                    ? 'DÉFI À RÉALISER'
                    : 'À PARTAGER AU GROUPE'}
                </span>
              </div>
              {revealPrompt ? (
                <h2 key={kind + '-' + deckIndex + '-' + currentPrompt} className="prompt-question">
                  {currentPrompt}
                </h2>
              ) : (
                <div className="sealed-prompt">
                  <span className="sealed-symbol">✳</span>
                  <h2>Une question t’attend.</h2>
                  <span className="sealed-caption">TOUCHE POUR DÉCOUVRIR</span>
                </div>
              )}
              {revealPrompt && kind === 'vote' && (
                <div className="vote-choices" onClick={event => event.stopPropagation()}>
                  {roomData.members.map(member => (
                    <button type="button" key={member.userId}
                      className={selectedVote === member.userId ? 'vote-choice selected' : 'vote-choice'}
                      onClick={() => { setSelectedVote(member.userId); setAnswer(member.name); }}>
                      <span>{member.name.slice(0, 1).toUpperCase()}</span>{member.name}
                      {selectedVote === member.userId && <Check size={15} />}
                    </button>
                  ))}
                  <p className="prompt-hint">Choisis une personne. Le résultat apparaîtra dans le carnet.</p>
                </div>
              )}
              {revealPrompt && kind === 'photo' && (
                <div className="photo-action" onClick={event => event.stopPropagation()}>
                  <p className="prompt-hint">Réalise le défi et ajoute directement ta photo au carnet partagé.</p>
                  <label className="photo-upload-button">
                    <Camera size={17} /> {photoBusy ? 'ENVOI EN COURS…' : 'CHOISIR UNE PHOTO'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadPhoto} disabled={photoBusy} />
                  </label>
                </div>
              )}
              <span className="next-prompt">
                {revealPrompt ? 'TOUCHE POUR REFERMER LA CARTE' : 'LAISSE-TOI SURPRENDRE'}
              </span>
              {/* UX4-ANSWERED */}
              {revealPrompt && currentDeck.length > 0 && cardAnswered.total > 0 && (
                <span className={'prompt-answered' + (cardAnswered.answered === cardAnswered.total ? ' is-complete' : '')} role="status">
                  ✦ {cardAnswered.answered}/{cardAnswered.total} ont répondu{cardAnswered.answered === cardAnswered.total ? ' — tout le monde a joué !' : ''}
                </span>
              )}
            </button>
            <div className="card-actions">
              <button type="button" className="skip-card" onClick={() => {
                setDeckIndex(index => index + 1);
                if (soundEnabled) playSound('tap');
                setSpecialCard(null);
                setAnswer('');
                setSelectedVote('');
                setRevealPrompt(false);
              }}>
                <RefreshCw size={15} /> Passer cette carte
              </button>
              <span>{specialCard && !eventMode ? '✦ SURPRISE' : currentDeck.length ? String((deckIndex % currentDeck.length) + 1).padStart(2, '0') + ' / ' + String(currentDeck.length).padStart(2, '0') : '00 / 00'}</span>
            </div>
            {revealPrompt && currentDeck.length > 0 && <form className="answer-form answer-form-enter" onSubmit={submitAnswer}>
              <label htmlFor="answer">TA RÉPONSE</label>
              <textarea
                id="answer"
                value={answer}
                onChange={event => setAnswer(event.target.value)}
                readOnly={kind === 'vote'}
                placeholder={
                  kind === 'vote'
                    ? 'Je vote pour…'
                    : kind === 'photo'
                      ? 'Mon défi / ma photo…'
                      : 'Écris ce que tu as envie de partager…'
                }
                maxLength={1200}
              />
              <button
                className="primary-button"
                disabled={busy || (kind === 'vote' ? !selectedVote : !answer.trim())}
              >
                <Send size={17} /> {busy ? 'ENVOI EN COURS…' : 'Envoyer au groupe'}
              </button>
            </form>}
            <section className="custom-pack">
              <div className="custom-pack-head">
                <span className="event-label">PAQUET « NOTRE GROUPE »</span>
                <h3>Des questions rien qu’à vous</h3>
                <p>Écrivez les questions de votre groupe : elles rejoignent le tirage au même titre que les autres paquets. Utilisez <code>{'{prénom}'}</code> pour viser un membre au hasard au moment du tirage — il est remplacé par le pseudo d’un membre du salon. Sans prénom, la question s’adresse à tout le monde.</p>
              </div>
              <form className="custom-pack-form" onSubmit={addCustomQuestion}>
                <input
                  type="text"
                  value={customQuestionDraft}
                  onChange={event => setCustomQuestionDraft(event.target.value)}
                  placeholder="Ex. : Qu’est-ce que {prénom} n’oserait jamais avouer ?"
                  maxLength={240}
                  aria-label="Nouvelle question pour le paquet Notre groupe"
                />
                <button type="submit" disabled={customBusy || customQuestionDraft.trim().length < 3}>{customBusy ? 'AJOUT…' : 'AJOUTER ✦'}</button>
              </form>
              {customQuestions.length === 0 ? (
                <p className="custom-pack-empty">Aucune question pour l’instant — ajoutez la première, et le paquet « Notre groupe » apparaîtra dans le tirage.</p>
              ) : (
                <ul className="custom-pack-list">
                  {customQuestions.map(question => (
                    <li key={question.id}>
                      <div><span>{question.text}</span><small>par {question.authorName}</small></div>
                      {(question.authorId === user?.userId || roomData.room.ownerId === user?.userId) && (
                        <button type="button" onClick={() => void deleteCustomQuestion(question.id)} disabled={customQuestionDeleteBusyId === question.id} aria-label="Supprimer cette question">×</button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
          {roomData.posts.length >= Math.max(3, roomData.members.length * 2) && <section className="secret-unlock">
            <div className="secret-unlock-stamp">✦</div>
            <div className="eyebrow">LE COFFRE DU CERCLE EST OUVERT</div>
            <h3>Un secret collectif.</h3>
            <p>Vous avez assez partagé pour ouvrir une carte bonus. À vous de décider si vous la jouez.</p>
            <button className="secret-unlock-button" onClick={() => setSecretReveal(value => !value)}>{secretReveal ? 'REFERMER LE SECRET' : 'OUVRIR LA CARTE BONUS ✧'}</button>
            {secretReveal && <div className="secret-unlock-card"><span>CARTE BONUS · SANS OBLIGATION</span><h4>{BONUS_QUESTION}</h4><p>Chacun peut répondre, passer, ou simplement écouter.</p>
              {bonusSent && <p className="secret-answer-confirm" role="status">✦ Merci — ta réponse est dans le carnet.</p>}
              <form className="secret-answer-form" onSubmit={submitBonusAnswer}>
                <label htmlFor="bonus-answer">TA RÉPONSE AU SECRET COLLECTIF</label>
                <textarea id="bonus-answer" value={bonusAnswer} onChange={event => setBonusAnswer(event.target.value)} placeholder="Écris ce que tu as envie de partager…" maxLength={1200} rows={3} />
                <div className="secret-answer-actions">
                  <button type="submit" className="primary-button" disabled={bonusBusy || !bonusAnswer.trim()}><Send size={17} /> {bonusBusy ? 'ENVOI EN COURS…' : 'Répondre'}</button>
                  <button type="button" className="secret-pass-button" onClick={passBonusCard} disabled={bonusBusy}><RefreshCw size={15} /> Passer</button>
                </div>
              </form></div>}
          </section>}
          <section className="group-progress">
            <div className="progress-head"><span>VOTRE HISTOIRE EN TRAIN DE S’ÉCRIRE</span><strong>{progressValue}%</strong></div>
            <div className="progress-track"><div className="progress-fill" style={{width:progressValue+'%'}}/></div>
            <p>{answeredCount} moment{answeredCount===1?'':'s'} partagé{answeredCount===1?'':'s'} · prochaine surprise à {nextMilestone} moments</p>
            <div className="progress-milestones"><span className={answeredCount>=3?'unlocked':''}>03 · PREMIÈRE ÉTINCELLE</span><span className={answeredCount>=6?'unlocked':''}>06 · LE CERCLE S’OUVRE</span><span className={answeredCount>=12?'unlocked':''}>12 · LÉGENDE DU GROUPE</span></div>
            <div className="unlock-events">
              {milestoneRewards.map(reward => {
                const unlocked = answeredCount >= reward.at;
                return <article className={'unlock-event ' + (unlocked ? 'is-unlocked' : 'is-locked')} key={reward.at}>
                  <span className="unlock-event-number">{String(reward.at).padStart(2, '0')}</span>
                  <div className="unlock-event-copy"><strong>{reward.title}</strong><small>{reward.subtitle}</small></div>
                  <button type="button" disabled={!unlocked} onClick={() => { setSpecialCard(reward.card); setEventMode(false); setKind(reward.card.kind); setDeckIndex(0); setAnswer(''); setSelectedVote(''); setRevealPrompt(true); if (soundEnabled) playSound('unlock'); }}> {unlocked ? 'JOUER ✦' : 'VERROUILLÉ'} </button>
                </article>;
              })}
            </div>
          </section>
          {latestVotePost && Object.keys(voteTallies).length > 0 && <section className="reveal-board">
            <div className="eyebrow">RÉSULTAT DU DERNIER VOTE · {Object.values(voteTallies).reduce((sum, count) => sum + count, 0)} PARTICIPATION{Object.values(voteTallies).reduce((sum, count) => sum + count, 0) > 1 ? 'S' : ''}</div>
            <h3>{latestVotePost.prompt}</h3>
            <p className="vote-result-note">Chaque question possède son propre classement : les anciens votes ne sont pas mélangés.</p>
            {Object.entries(voteTallies).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([key,count])=><div className="tally-row" key={key}><span>{key.startsWith('member:') ? roomData.members.find(member => member.userId === key.slice(7))?.name || 'Membre' : key.slice(7)}</span><div className="tally-track"><div className="tally-fill" style={{width:(count/highestVoteCount*100)+'%'}}/></div><strong>{count}</strong></div>)}
          </section>}
          </>}
          {activeIslandPage === 'memories' && <>
          {/* UX5-WEEKLY */}
          {(() => {
            // Rituel hebdo (lot UX5) : carte spéciale en haut du carnet, au-dessus
            // du fil. Le paquet est le mélange des paquets classiques + profonds
            // (jamais Spicy) ; la question est la même pour tout le groupe cette
            // semaine-là, et le moment fort vient de la semaine écoulée. Rien
            // n'est obligatoire : on peut jouer la carte ou simplement passer.
            const weeklyPool = (['question', 'dilemma', 'vote', 'photo'] as const).flatMap(kind => [...decks[kind], ...deepDecks[kind]].map(text => ({ text, kind })));
            const weeklyPick = weeklyQuestion(weeklyPool);
            const weeklyHighlight = highlightOfWeek(roomData.posts, roomData.reactions || []);
            if (!weeklyPick) return null;
            const weeklyKindLabel = categories.find(item => item.id === weeklyPick.entry.kind)?.label || 'Question';
            return <section className="weekly-ritual" aria-label="Rituel hebdomadaire">
              <div className="weekly-head"><span className="event-label">RITUEL HEBDO · SEMAINE {String(weeklyPick.week).padStart(2, '0')}</span><strong>{formatWeekRange(weeklyPick.year, weeklyPick.week)}</strong></div>
              <span className="weekly-tag">✦ QUESTION DE LA SEMAINE · {weeklyKindLabel.toUpperCase()}</span>
              <h3>{weeklyPick.entry.text}</h3>
              <p>La même pour tout le groupe, toute la semaine. Rien d’obligatoire : joue-la, passe-la, ou reviens plus tard.</p>
              <button type="button" className="primary-button weekly-play" onClick={() => { const deck = shuffleForGroup([...decks[weeklyPick.entry.kind], ...deepDecks[weeklyPick.entry.kind]], roomData.room.id, weeklyPick.entry.kind + 'mix'); const index = deck.indexOf(weeklyPick.entry.text); setSpecialCard(null); setEventMode(false); setKind(weeklyPick.entry.kind); setIntensity('mix'); setDeckIndex(index >= 0 ? index : 0); setAnswer(''); setSelectedVote(''); setRevealPrompt(true); setActiveIslandPage('play'); if (soundEnabled) playSound('unlock'); window.setTimeout(() => document.getElementById('game-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120); }}>JOUER CETTE QUESTION ✦</button>
              {weeklyHighlight ? <div className="weekly-highlight">
                <span className="weekly-tag">★ MOMENT FORT DE LA SEMAINE DERNIÈRE</span>
                <p className="weekly-highlight-meta">{weeklyHighlight.post.name} · {new Date(weeklyHighlight.post.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })} · ♥ {weeklyHighlight.reactionCount} réaction{weeklyHighlight.reactionCount === 1 ? '' : 's'}</p>
                <p className="weekly-highlight-prompt">{weeklyHighlight.post.prompt}</p>
                <p className="weekly-highlight-answer">{weeklyHighlight.post.answer}</p>
                <button type="button" className="weekly-highlight-link" onClick={() => document.getElementById('feed-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Revoir dans le carnet ↓</button>
              </div> : <p className="weekly-highlight-empty">Semaine dernière : aucun moment partagé — rien à couronner cette fois.</p>}
            </section>;
          })()}
          <section className="feed-section island-place island-archive" id="feed-section">
            <div className="section-title">
              <div>
                <div className="eyebrow">LE CARNET DU GROUPE</div>
                <h2>Ce qui se raconte</h2>
              </div>
              <span className="feed-count">{roomData.posts.length}</span>
            </div>
            {roomData.posts.length === 0 ? (
              <div className="empty-feed">
                <div className="empty-icon">
                  <Heart size={22} />
                </div>
                <h3>La première page est à vous.</h3>
                <p>Réponds à une carte pour lancer la conversation.</p>
              </div>
            ) : (
              <>
                <div className="feed-filter-row" aria-label="Filtres du carnet">
                  <div className="feed-filter-chips" role="group" aria-label="Filtrer par activité">
                    {[{ id: 'all', label: 'Tout' }, ...categories.map(item => ({ id: item.id, label: item.label }))].map(filter => <button key={filter.id} type="button" className={'feed-filter-chip' + (feedFilter === filter.id ? ' is-active' : '')} aria-pressed={feedFilter === filter.id} onClick={() => setFeedFilter(filter.id)}>{filter.label}</button>)}
                  </div>
                  <select className="feed-author-filter" aria-label="Filtrer par membre" value={feedAuthorFilter} onChange={event => setFeedAuthorFilter(event.target.value)}>
                    <option value="all">Tout le cercle</option>
                    {roomData.members.map(member => <option key={member.userId} value={member.userId}>{member.name}</option>)}
                  </select>
                </div>
                <label className="feed-search-row">
                  <span>⌕</span>
                  <input type="search" value={feedSearch} onChange={event => setFeedSearch(event.target.value)} placeholder="Retrouver un mot, une réponse, un prénom…" aria-label="Rechercher dans le carnet" />
                  {feedSearch && <button type="button" onClick={() => setFeedSearch('')} aria-label="Effacer la recherche">×</button>}
                </label>
                <div className="feed-order-row"><label htmlFor="feed-order">ORDRE DES SOUVENIRS</label><select id="feed-order" className="feed-order-select" value={feedOrder} onChange={event => setFeedOrder(event.target.value)}><option value="newest">Plus récents d’abord</option><option value="oldest">Plus anciens d’abord</option></select></div>
                <div className="feed-filter-summary">{[...roomData.posts].filter(post => (feedFilter === 'all' || post.kind === feedFilter) && (feedAuthorFilter === 'all' || post.userId === feedAuthorFilter) && (!feedSearch.trim() || (post.name + ' ' + post.prompt + ' ' + post.answer).toLocaleLowerCase('fr').includes(feedSearch.trim().toLocaleLowerCase('fr')))).length} moment(s) affiché(s) sur {roomData.posts.length}</div>
                {[...roomData.posts].filter(post => (feedFilter === 'all' || post.kind === feedFilter) && (feedAuthorFilter === 'all' || post.userId === feedAuthorFilter) && (!feedSearch.trim() || (post.name + ' ' + post.prompt + ' ' + post.answer).toLocaleLowerCase('fr').includes(feedSearch.trim().toLocaleLowerCase('fr')))).length === 0 ? (
                  <div className="feed-filter-empty">Aucun moment ne correspond à cette recherche. <button type="button" onClick={() => { setFeedFilter('all'); setFeedAuthorFilter('all'); setFeedSearch(''); }}>Tout afficher</button></div>
                ) : <div className="feed-list">
                {[...roomData.posts].sort((a, b) => feedOrder === 'oldest' ? a.createdAt - b.createdAt : b.createdAt - a.createdAt).filter(post => (feedFilter === 'all' || post.kind === feedFilter) && (feedAuthorFilter === 'all' || post.userId === feedAuthorFilter) && (!feedSearch.trim() || (post.name + ' ' + post.prompt + ' ' + post.answer).toLocaleLowerCase('fr').includes(feedSearch.trim().toLocaleLowerCase('fr')))).map(post => (
                  <article className={'feed-card' + (Date.now() - post.createdAt < 45000 ? ' feed-card-fresh' : '')} key={post.id}>
                    <div className="feed-card-top">
                      <span className="feed-author">{post.name}</span>
                      {Date.now() - post.createdAt < 45000 && <span className="feed-fresh-badge">✦ À L’INSTANT</span>}
                      {/* UX1-NEWS */}
                      {newsSinceOpen?.newPostIds.includes(post.id) && <span className="whats-new-pill">Nouveau</span>}
                      <span className="feed-kind">
                        {categories.find(item => item.id === post.kind)
                          ?.label || 'Réponse'}
                      </span>
                    </div>
                    <p className="feed-question">{post.prompt}</p>
                    {post.answer.startsWith('PHOTO:') ? (
                      photoUrls[post.id] ? <img className="feed-photo" src={photoUrls[post.id]} alt="Photo du défi partagé" /> : <p className="feed-answer">Photo partagée · chargement…</p>
                    ) : <p className="feed-answer">{post.answer}</p>}
                    <div className="feed-reactions" aria-label="Réactions du groupe">
                      {['❤️', '😂', '✨', '🥹', '🔥'].map(emoji => {
                        const matching = (roomData.reactions || []).filter(reaction => reaction.postId === post.id && reaction.emoji === emoji);
                        const mine = matching.some(reaction => reaction.userId === user?.userId);
                        const names = matching.map(reaction => reaction.name).join(', ');
                        return <div className="feed-reaction-item" key={emoji}><button type="button" className={'feed-reaction' + (mine ? ' is-mine' : '')} title={names ? emoji + ' · ' + names : emoji} disabled={reactionBusyPostId === post.id} aria-pressed={mine} aria-label={emoji + ' : ' + matching.length + ' réaction(s)' + (names ? ' de ' + names : '')} onClick={() => void togglePostReaction(post.id, emoji)}>{emoji}{matching.length > 0 && <span>{matching.length}</span>}</button>{names && <small className="feed-reaction-names">{names}</small>}</div>;
                      })}
                    </div>
                    <div className="feed-card-actions">
                      <button className="feed-copy-button" type="button" onClick={() => void copyPostToClipboard(post)}>{copiedPostId === post.id ? '✓ COPIÉ' : '↗ COPIER LE SOUVENIR'}</button>
                      {unlockedFeatures.includes('museum') && <button className={'museum-save-button' + (museum.some(item => item.sourcePostId === post.id) ? ' is-saved' : '')} type="button" disabled={museumBusy || museum.some(item => item.sourcePostId === post.id)} onClick={() => void savePostToMuseum(post)}>{museum.some(item => item.sourcePostId === post.id) ? '✦ CONSERVÉ AU MUSÉE' : '＋ GARDER CE MOMENT'}</button>}
                    </div>
                    <div className="feed-comments">
                      <button type="button" className="feed-comments-toggle" aria-expanded={commentOpenPostId === post.id} onClick={() => setCommentOpenPostId(current => current === post.id ? '' : post.id)}>
                        ◌ RÉPONDRE · {(roomData.comments || []).filter(comment => comment.postId === post.id).length}
                      </button>
                      {commentOpenPostId === post.id && <div className="feed-comment-panel">
                        {(roomData.comments || []).filter(comment => comment.postId === post.id).length === 0 ? <p className="feed-comment-empty">La conversation commence ici. Laisse le premier mot.</p> : (roomData.comments || []).filter(comment => comment.postId === post.id).map(comment => <article className="feed-comment" key={comment.id}><div><strong>{comment.name}</strong><small>{new Date(comment.createdAt).toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</small></div><p>{comment.text}</p>{comment.userId === user?.userId && <button type="button" className="feed-comment-delete" disabled={commentDeleteBusyId === comment.id} onClick={() => void deletePostComment(comment.id)} aria-label="Supprimer ma réponse">{commentDeleteBusyId === comment.id ? 'RETRAIT…' : 'RETIRER MA RÉPONSE'}</button>}</article>)}
                        <form className="feed-comment-form" onSubmit={event => { event.preventDefault(); void submitPostComment(post.id); }}>
                          <textarea rows={2} maxLength={280} value={commentDrafts[post.id] || ''} onChange={event => setCommentDrafts(current => ({ ...current, [post.id]: event.target.value }))} placeholder="Répondre avec bienveillance…" aria-label="Écrire une réponse à cette publication" />
                          <div><small>{(commentDrafts[post.id] || '').length}/280</small><button type="submit" disabled={commentBusyPostId === post.id || !(commentDrafts[post.id] || '').trim()}>{commentBusyPostId === post.id ? 'ENVOI…' : 'ENVOYER ↗'}</button></div>
                        </form>
                      </div>}
                    </div>
                  </article>
                ))}
                </div>}
              </>
            )}
            {roomData.postsHasMore && (
          <button className="recap-toggle" type="button" disabled={loadingMorePosts} onClick={() => void loadMorePosts()}>
            {loadingMorePosts ? 'CHARGEMENT...' : 'CHARGER PLUS DE PUBLICATIONS'}
          </button>
        )}
        <button className="recap-toggle" onClick={()=>setShowRecap(value=>!value)}>{showRecap?'FERMER LE RÉCAP':'✦ DÉCOUVRIR LE RÉCAP DU GROUPE'}</button>
            {unlockedFeatures.includes('museum') && <button className="recap-toggle museum-open-toggle" id="feature-museum" type="button" onClick={() => { const opening = !showMuseum; setShowMuseum(opening); if (opening && roomData) api.get('/api/rooms/' + encodeURIComponent(roomData.room.id) + '/museum').then(response => setMuseum(response.data.memories as MuseumMemory[])).catch(() => setNotice('Le musée ne peut pas être chargé pour le moment.')); }}>{showMuseum ? 'FERMER LE MUSÉE' : '✧ OUVRIR LE MUSÉE DES SOUVENIRS · ' + museum.length}</button>}
            {showMuseum && unlockedFeatures.includes('museum') && <div className="museum-panel">
              <div className="museum-heading"><div><span>LES TRACES DE VOTRE PASSAGE</span><h3>Le musée des souvenirs</h3><p>Les moments que vous choisissez de garder, ensemble.</p></div><strong>{museum.length.toString().padStart(2, '0')}</strong></div>
              <div className="museum-note-form"><textarea value={museumNote} onChange={event => setMuseumNote(event.target.value)} maxLength={500} placeholder="Une phrase à relire dans quelques mois…" aria-label="Écrire une note souvenir"/><button type="button" disabled={museumBusy || museumNote.trim().length < 3} onClick={() => void saveMuseumNote()}>{museumBusy ? '…' : 'GLISSER DANS LE MUSÉE ✦'}</button></div>
              {museum.length === 0 ? <div className="museum-empty">Le musée est encore vide. Gardez un moment du carnet ou écrivez votre première note.</div> : <div className="museum-grid">{museum.map(memory => <article className={'museum-memory museum-' + memory.kind} key={memory.id}><div className="museum-memory-top"><span>{memory.kind === 'note' ? '✎ NOTE DU CERCLE' : categories.find(item => item.id === memory.kind)?.label.toUpperCase() || 'MOMENT'}</span>{memory.userId === user?.userId && <button type="button" onClick={() => void removeMuseumMemory(memory.id)} aria-label="Retirer ce souvenir">×</button>}</div><h4>{memory.title}</h4>{memory.sourcePostId && photoUrls[memory.sourcePostId] ? <img src={photoUrls[memory.sourcePostId]} alt="Photo conservée dans le musée"/> : <p>{memory.kind === 'photo' && memory.text.startsWith('PHOTO:') ? 'Photo du souvenir · chargement…' : memory.text}</p>}<small>Gardé par {memory.name} · {new Date(memory.createdAt).toLocaleDateString('fr-FR')}</small></article>)}</div>}’            </div>}
            {showRecap && <div className="recap-panel">
              <div className="eyebrow">VOTRE PETIT BILAN</div>
              <h3>{roomData.room.title}</h3>
              <div className="recap-stats"><div><strong>{roomData.members.length}</strong><span>personnes</span></div><div><strong>{roomData.posts.length}</strong><span>moments</span></div><div><strong>{progressValue}%</strong><span>progression</span></div></div>
              <p>Les sujets abordés : {Array.from(new Set(roomData.posts.map(post=>post.kind))).map(k=>categories.find(c=>c.id===k)?.label||k).join(' · ')||'La première page est encore à écrire.'}</p>
              {Object.entries(voteTallies).length>0&&<p><strong>Dernier vote — prénom en tête :</strong> {(() => { const key = Object.entries(voteTallies).sort((a,b)=>b[1]-a[1])[0][0]; return key.startsWith('member:') ? roomData.members.find(member => member.userId === key.slice(7))?.name || 'Membre' : key.slice(7); })()}</p>}
            </div>}
          </section>
          </>}
        </section>
      ) : (
        <section className="home-screen club-secret">
          <div className="club-top">
            <div className="club-group-stamp"><Users size={21} /></div>
            <div className="sound-console home-sound-console"><button className="home-sound-toggle" type="button" onClick={toggleSound} aria-label={soundEnabled ? 'Désactiver les sons' : 'Activer les sons'}>{soundEnabled ? <Volume2 size={17}/> : <VolumeX size={17}/>}<span>{soundEnabled ? 'SON' : 'MUET'}</span></button><label className="ambience-control"><Music size={13}/><input aria-label="Volume de la musique d'ambiance" type="range" min="0" max="100" value={ambienceVolume} onChange={event => changeAmbienceVolume(Number(event.target.value))}/><b>{ambienceVolume}</b></label><label className="effects-control" title="Volume des effets sonores"><Sparkles size={12}/><input aria-label="Volume des effets sonores" type="range" min="0" max="100" value={effectVolume} onChange={event => changeEffectVolume(Number(event.target.value))}/><b>{effectVolume}</b></label></div>
            <div className="club-player">
              <button className="club-profile" onClick={() => setShowProfile(true)} aria-label="Ouvrir mon profil">
                <span>{(pseudo || user.name || 'M').slice(0, 1).toUpperCase()}</span><i />
              </button>
              <button className="club-player-name" onClick={() => setShowProfile(true)}><Crown size={17}/><strong>{pseudo || user.name || 'Aventurier'}</strong><small>TON CERCLE T’ATTEND</small></button>
            </div>
          </div>
          <div className="storybook-scene" aria-hidden="true"><svg viewBox="0 0 900 640"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#160c30"/><stop offset="1" stopColor="#e4a5cc"/></linearGradient><radialGradient id="m"><stop stopColor="#fff6df"/><stop offset="1" stopColor="#b763d0"/></radialGradient><linearGradient id="r" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#9c71b2"/><stop offset="1" stopColor="#1d1733"/></linearGradient></defs><rect width="900" height="640" fill="url(#s)"/><circle cx="710" cy="120" r="92" fill="url(#m)"/><circle cx="710" cy="120" r="112" fill="none" stroke="#f7b6ff" strokeOpacity=".4" strokeWidth="3"/><g fill="#ffe6c6"><circle cx="90" cy="95" r="3"/><circle cx="180" cy="180" r="2"/><circle cx="380" cy="70" r="3"/><circle cx="570" cy="250" r="2"/><circle cx="820" cy="320" r="3"/></g><path d="M0 420Q110 330 240 380T470 330T700 380T900 330V640H0Z" fill="#392553"/><g stroke="#a87ac1" strokeWidth="5" fill="#241637"><path d="M590 310h230l-30-45H620zM620 265V160h30v105M675 265V110h40v155M750 265V170h30v95M675 110l20-55 20 55M620 160l15-45 15 45M750 170l15-55 15 55"/><path d="M690 265v-65q30-50 60 0v65" fill="#ffb6f4"/></g><path d="M80 480Q110 380 260 370Q360 340 440 400Q480 460 450 510L390 590 260 640 140 590Z" fill="url(#r)" stroke="#c38ce0" strokeWidth="5"/><path d="M90 470Q150 370 260 380Q350 350 440 410Q340 430 250 420Q160 445 90 470" fill="#44785c"/><path d="M215 420V290Q260 210 305 290V420" fill="#eebaff" stroke="#ffdbff" strokeWidth="10"/><path d="M205 420V290Q260 180 315 290V420" fill="none" stroke="#f6a7ff" strokeWidth="13"/><path d="M110 420q-55-90 10-125 55 35 20 125zM370 415q-40-95 20-125 60 30 30 125z" fill="#1c1637"/><path d="M510 540Q600 420 710 450Q820 420 890 540L850 600 700 640 570 600Z" fill="url(#r)" stroke="#d08ce8" strokeWidth="5"/><path d="M540 530Q620 425 710 460Q810 430 870 530" fill="none" stroke="#f3c5ff" strokeWidth="8"/><path d="M650 530V430q38-65 76 0v100" fill="#ffd5ff" stroke="#f7b7ff" strokeWidth="7"/><path d="M770 540l30-100 30 100-30 55z" fill="#a95cff" stroke="#e7c2ff" strokeWidth="5"/><g fill="#ffdc87"><circle cx="420" cy="430" r="5"/><circle cx="480" cy="470" r="4"/><circle cx="560" cy="440" r="5"/></g></svg></div>
          <header className="club-brand">
            <div className="club-crown"><Crown size={38} strokeWidth={1.8}/></div>
            <h1>ENTRE<br/>NOUS</h1>
            <span className="club-star club-star-one">✦</span><span className="club-star club-star-two">✧</span>
            <p>Un groupe. Mille possibilités.</p>
            <span className="club-underline"/>
          </header>

          <div className="club-door-grid">
            <button className={"club-island-card create-island-card" + (showCreate ? " island-open" : "")} type="button" aria-expanded={showCreate} onClick={() => { const opening = !showCreate; setShowCreate(opening); setShowJoin(false); if (opening) window.setTimeout(() => document.querySelector('.club-form')?.scrollIntoView({behavior:'smooth',block:'center'}), 180); }}>
              <span className="island-art create-island-art">
                <span className="door-glow"/>
                <svg className="portal-landscape create-landscape" viewBox="0 0 240 210" aria-hidden="true">
                  <defs><linearGradient id="gardenIsland" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#9bd59d"/><stop offset=".55" stopColor="#477e70"/><stop offset="1" stopColor="#233e50"/></linearGradient><linearGradient id="cottageWall" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#f7dfb2"/><stop offset="1" stopColor="#a97862"/></linearGradient></defs>
                  <path d="M18 153Q28 118 65 116Q85 91 119 111Q156 85 183 117Q221 119 226 155L204 182Q157 201 111 190Q54 205 18 170Z" fill="url(#gardenIsland)" stroke="#b9e3b2" strokeWidth="3"/>
                  <path d="M28 151Q62 119 94 135Q137 106 169 132Q205 128 220 154" fill="none" stroke="#d4e9a9" strokeWidth="4" opacity=".8"/>
                  <path d="M52 143V104L77 83L103 104V143Z" fill="url(#cottageWall)" stroke="#f9e6c2" strokeWidth="2"/>
                  <path d="M45 106L77 75L110 106Z" fill="#80556a" stroke="#f3c9a7" strokeWidth="3"/>
                  <path d="M69 143V119Q77 107 85 119V143Z" fill="#31465a" stroke="#f8dfa9" strokeWidth="2"/>
                  <rect x="56" y="111" width="10" height="11" rx="2" fill="#ffe9a8"/><rect x="88" y="111" width="9" height="11" rx="2" fill="#ffe9a8"/>
                  <path d="M30 150q-12-25 0-39q15 13 0 39m0-17q-15-10-20 1q9 12 20-1M187 148q-12-24 0-38q15 13 0 38m0-17q-15-10-20 1q9 12 20-1" fill="#79b98b" stroke="#c3e3a9" strokeWidth="2"/>
                  <path d="M118 166q22-19 44 0t39 0" fill="none" stroke="#f4d99c" strokeWidth="3" strokeLinecap="round"/>
                  <g fill="#ffe5a6"><circle cx="37" cy="91" r="3"/><circle cx="128" cy="97" r="3"/><circle cx="205" cy="95" r="2.5"/></g>
                </svg>
                <svg className="portal-art-svg portal-create" viewBox="0 0 180 190" aria-hidden="true">
                  <defs>
                    <linearGradient id="createStone" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#ffe5bc"/><stop offset=".45" stopColor="#c88ad9"/><stop offset="1" stopColor="#54275f"/></linearGradient>
                    <radialGradient id="createLight"><stop stopColor="#fff8d9"/><stop offset=".42" stopColor="#ffb5f4"/><stop offset="1" stopColor="#7a36b0"/></radialGradient>
                  </defs>
                  <path d="M24 177V78Q24 14 90 9Q156 14 156 78V177" fill="#21132e" stroke="url(#createStone)" strokeWidth="9"/>
                  <path d="M39 177V79Q39 28 90 24Q141 28 141 79V177" fill="url(#createLight)" stroke="#ffe5f2" strokeWidth="2"/>
                  <path d="M53 177V82Q53 43 90 39Q127 43 127 82V177" fill="none" stroke="#fff2cb" strokeOpacity=".8" strokeWidth="2"/>
                  <path d="M16 177H164" stroke="#f9d4ff" strokeWidth="5" strokeLinecap="round"/>
                  <path d="M65 177Q90 144 115 177" fill="none" stroke="#fff8d9" strokeWidth="2" opacity=".8"/>
                  <path d="M90 54l5 13 13 5-13 5-5 13-5-13-13-5 13-5z" fill="#fff9d9"/>
                  <circle cx="43" cy="51" r="4" fill="#ffe8a8"/><circle cx="139" cy="111" r="3" fill="#ffe8a8"/>
                  <path d="M24 100L8 90M156 100l16-10" stroke="#dba6ef" strokeWidth="3" strokeLinecap="round"/>
                </svg>
                <span className="door-stars">✦　·　✧</span>
              </span>
              <span className="island-caption"><strong>{showCreate ? "Préparer ton île" : "Créer un groupe"}</strong><small>{showCreate ? "Ton refuge prend vie" : "Une île à faire grandir ensemble"}</small><b>{showCreate ? <Check size={19}/> : <Plus size={19}/>}</b></span>
            </button>
            <button className={"club-door-card join-door" + (showJoin ? " portal-open" : "")} type="button" aria-expanded={showJoin} onClick={() => { const opening = !showJoin; setShowJoin(opening); setShowCreate(false); if (opening) window.setTimeout(() => document.querySelector('.club-form')?.scrollIntoView({behavior:'smooth',block:'center'}), 180); }}>
              <span className="island-art join-island-art">
                <span className="door-glow"/>
                <svg className="portal-landscape join-landscape" viewBox="0 0 240 210" aria-hidden="true">
                  <defs><linearGradient id="coastIsland" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#9fb9d0"/><stop offset=".52" stopColor="#526c91"/><stop offset="1" stopColor="#293650"/></linearGradient><linearGradient id="beaconLight" x1="0" y1="0" x2="1" y2="0"><stop stopColor="#fff2bf" stopOpacity="0"/><stop offset=".5" stopColor="#fff2bf" stopOpacity=".8"/><stop offset="1" stopColor="#fff2bf" stopOpacity="0"/></linearGradient></defs>
                  <path d="M14 157Q38 122 72 130Q102 101 132 125Q177 99 211 139L228 172Q181 195 125 188Q61 204 14 174Z" fill="url(#coastIsland)" stroke="#b8d9e5" strokeWidth="3"/>
                  <path d="M25 157Q65 129 97 145Q143 119 178 146Q204 137 220 158" fill="none" stroke="#d3e5dd" strokeWidth="4"/>
                  <path d="M154 143V75L166 50L178 75V143Z" fill="#f0dfc1" stroke="#fff0d0" strokeWidth="2"/>
                  <path d="M151 77H181L176 66H156Z" fill="#9a6f79" stroke="#f4d4b2" strokeWidth="2"/>
                  <path d="M158 65V49H174V65Z" fill="#f6dba7" stroke="#fff0d0" strokeWidth="2"/>
                  <path d="M155 48L166 35L177 48Z" fill="#b77c85" stroke="#f8d8b5" strokeWidth="2"/>
                  <rect x="160" y="85" width="12" height="17" rx="5" fill="#ffe8a7"/>
                  <path d="M166 43L220 22H238" stroke="url(#beaconLight)" strokeWidth="9" strokeLinecap="round"/>
                  <path d="M165 48L113 29H94" stroke="url(#beaconLight)" strokeWidth="7" strokeLinecap="round" opacity=".7"/>
                  <path d="M24 166q25-14 48 0t48 0t48 0t48 0" fill="none" stroke="#bde5ee" strokeWidth="2" opacity=".8"/>
                  <path d="M42 147l-9-21 9-17 9 17zM204 151l-8-19 8-15 8 15z" fill="#6e9d9a" stroke="#c4e1d2" strokeWidth="2"/>
                  <g fill="#fff0be"><circle cx="93" cy="104" r="3"/><circle cx="201" cy="91" r="2.5"/><circle cx="65" cy="115" r="2"/></g>
                </svg>
                <svg className="portal-art-svg portal-join" viewBox="0 0 180 190" aria-hidden="true">
                  <defs>
                    <linearGradient id="joinStone" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#d8d0ff"/><stop offset=".5" stopColor="#9278d5"/><stop offset="1" stopColor="#34265f"/></linearGradient>
                    <radialGradient id="joinLight"><stop stopColor="#f5f1ff"/><stop offset=".4" stopColor="#b6a7ff"/><stop offset="1" stopColor="#49358e"/></radialGradient>
                  </defs>
                  <path d="M24 177V78Q24 14 90 9Q156 14 156 78V177" fill="#1b1730" stroke="url(#joinStone)" strokeWidth="9"/>
                  <path d="M39 177V79Q39 28 90 24Q141 28 141 79V177" fill="url(#joinLight)" stroke="#e9e2ff" strokeWidth="2"/>
                  <path d="M53 177V82Q53 43 90 39Q127 43 127 82V177" fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="2"/>
                  <path d="M16 177H164" stroke="#d9d0ff" strokeWidth="5" strokeLinecap="round"/>
                  <path d="M49 136Q70 113 90 136T131 136" fill="none" stroke="#fff" strokeWidth="2" opacity=".85"/>
                  <path d="M90 61l7 18 18 7-18 7-7 18-7-18-18-7 18-7z" fill="#fff"/>
                  <circle cx="42" cy="112" r="4" fill="#d8ffef"/><circle cx="140" cy="54" r="3" fill="#d8ffef"/>
                  <path d="M90 128v27m-11-11 11 11 11-11" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
                <span className="door-stars">⌁　✧　·</span>
              </span>
              <span className="island-caption"><strong>{showJoin ? "Cap sur le groupe" : "Rejoindre un groupe"}</strong><small>{showJoin ? "Tu approches de ton cercle" : "Un phare t’indique le chemin"}</small><b>{showJoin ? <Check size={19}/> : <ArrowUpRight size={19}/>}</b></span>
            </button>
          </div>

          
          <button className="club-guide-trigger" type="button" onClick={() => setShowGuide(true)} aria-label="Ouvrir le grimoire"><BookOpen size={18}/><span>Tout savoir sur les activités et les règles</span><Sparkles size={16}/></button>

          {showCreate && <div className="create-card journey-form club-form">
            <div className="card-icon"><Plus size={19}/></div>
            <div className="card-heading"><h2>Créer un groupe</h2><p>Pour ta bande, tes proches ou les gens que tu veux découvrir.</p></div>
            <form onSubmit={createRoom}>
              <input aria-label="Nom du salon" value={roomTitle} onChange={event => setRoomTitle(event.target.value)} placeholder="Ex. La bande du vendredi" maxLength={40} required/>
              <input aria-label="Ton pseudo" value={pseudo} onChange={event => setPseudo(event.target.value)} placeholder="Ton pseudo dans le jeu" maxLength={24}/>
              <button className="primary-button" disabled={busy || !roomTitle.trim()}>Créer mon groupe <ArrowUpRight size={17}/></button>
            </form>
          </div>}
          {showJoin && <div className="join-card journey-form club-form">
            <div className="card-icon muted-icon"><DoorOpen size={19}/></div>
            <div className="card-heading"><h2>Rejoindre un groupe</h2><p>Tu as reçu un code ou un lien d’invitation ?</p></div>
            <div className="join-line">
              <input aria-label="Code d'invitation" value={joinCode} onChange={event => setJoinCode(event.target.value.toUpperCase())} placeholder="COLLE TON CODE" maxLength={32}/>
              <button className="square-button" onClick={() => joinByCode(joinCode)} disabled={busy || !joinCode.trim()}><ChevronRight size={20}/></button>
            </div>
          </div>}
          {pendingInvite && <div className="invite-banner club-invite"><div><strong>{inviteRoomId ? 'Tu as une invitation !' : 'Lien d’invitation indisponible'}</strong><p>{inviteStatus || 'Vérification du lien…'}</p></div>{inviteRoomId ? <button className="primary-button compact" onClick={() => joinByCode(pendingInvite)} disabled={busy}>Rejoindre <ChevronRight size={16}/></button> : <button className="secondary-button compact" onClick={() => { setPendingInvite(''); setInviteStatus(''); }}>Fermer</button>}</div>}

          <section className="rooms-section club-rooms" id="club-rooms">
            <div className="section-title"><div><div className="eyebrow">TES CONVERSATIONS</div><h2>Mes salons</h2></div><span className="feed-count">{rooms.length}</span></div>
            {rooms.length === 0 ? <div className="empty-feed atlas-empty"><div className="empty-icon">✧</div><h3>Les eaux attendent ton premier territoire.</h3><p>Crée un salon ou rejoins celui d’un ami : une île apparaîtra ici.</p></div> : <div className="archipelago-map" aria-label="Carte de tes îles et salons" ref={archipelagoRef} onMouseMove={handleArchipelagoParallax} onMouseLeave={resetArchipelagoParallax}><div className="atlas-watermark">ARCHIPEL DES LIENS <span>✦</span></div><div className="atlas-far-islands" aria-hidden="true"><span className="atlas-far-island"><MiniIsland palette="lagoon" /></span><span className="atlas-far-island"><MiniIsland palette="rose" /></span><span className="atlas-far-island"><MiniIsland palette="moon" /></span></div><div className="atlas-island-field">{rooms.map((room, index) => { const members = room.memberCount || 1; const moments = room.interactionCount || 0; const scale = Math.min(1.22, 0.78 + members * 0.055 + moments * 0.008); const palettes = ['moss','rose','moon','amber','lagoon']; const palette = palettes[index % palettes.length]; return <button className={'atlas-island atlas-' + palette + ' atlas-growth-' + Math.min(6, Math.floor(moments / 4)) + ' atlas-size-' + Math.min(3, Math.floor(Math.max(0, members - 1) / 2))} key={room.id} type="button" onClick={() => loadRoom(room.id)} style={{'--island-scale': scale, '--island-delay': (index * 110) + 'ms', '--island-bob-duration': (5.4 + (index % 5) * 0.7).toFixed(1) + 's', '--island-bob-delay': (-(index % 5) * 0.9).toFixed(1) + 's'} as React.CSSProperties}><span className="island-orbit"/><span className="island-float"><svg className="island-landform" viewBox="0 0 260 176" aria-hidden="true"><ellipse cx="130" cy="137" rx="112" ry="25" className="island-shadow"/><path d="M18 105Q28 68 69 62Q88 25 128 42Q164 15 194 58Q235 63 242 103Q230 135 190 145Q147 163 101 147Q45 157 18 105Z" className="island-rock"/><path d="M30 101Q43 69 77 72Q96 37 127 53Q164 29 185 70Q222 72 230 103Q207 128 174 128Q129 143 92 127Q53 137 30 101Z" className="island-grass"/><path d="M90 79l17-35 17 35M145 82l12-24 13 24" className="island-peaks"/><path d="M73 108q22-18 43 0t44 0 37 0" className="island-path"/><g className="island-buildings"><path d="M108 94V70l18-18 18 18v24zM145 101V81l14-14 14 14v20z"/><path d="M121 94V78h10v16M155 101V86h8v15" className="island-windows"/></g><g className="island-trees"><path d="M65 94l-9-20 9-17 10 17zM194 98l-9-20 9-17 10 17zM83 119l-7-15 7-13 8 13z"/></g><g className="island-lights"><circle cx="98" cy="105" r="3"/><circle cx="179" cy="111" r="3"/><circle cx="133" cy="42" r="3"/></g>{moments >= 4 && <g className="atlas-grown-garden"><path d="M82 111q-8-13 0-22q8 9 0 22m0-6q-10-8-15-2q6 10 15 2M190 113q-8-13 0-22q8 9 0 22m0-6q-10-8-15-2q6 10 15 2" fill="#b9d99b" stroke="#e4e9b6" strokeWidth="2"/><circle cx="82" cy="88" r="3" fill="#f4d59b"/><circle cx="190" cy="90" r="3" fill="#f4d59b"/></g>}{moments >= 12 && <g className="atlas-grown-hall"><path d="M176 99V80q0-15 14-15t14 15v19" fill="none" stroke="#f0d6a0" strokeWidth="3"/><path d="M172 99h36" stroke="#f0d6a0" strokeWidth="3"/><circle cx="190" cy="64" r="3" fill="#fff0bd"/></g>}{moments >= 20 && <g className="atlas-grown-bridge"><path d="M104 117q26-29 52 0" fill="none" stroke="#d9c18d" strokeWidth="4"/></g>}{members >= 4 && <g className="atlas-grown-cottages"><path d="M45 116v-12l10-9 10 9v12zM207 119v-12l10-9 10 9v12z" fill="#66546a" stroke="#e6cb9b" strokeWidth="2"/></g>}</svg></span><span className="island-name">{room.title}</span><span className="island-meta"><Users size={12}/> {members} · <Sparkles size={12}/> {moments}</span><span className="island-enter">EXPLORER <ArrowUpRight size={13}/></span></button>; })}</div><div className="atlas-legend"><span><i className="legend-member"/> Taille : membres</span><span><i className="legend-moment"/> Décor : interactions</span></div></div>}
          </section>

          <nav className="club-bottom-nav" aria-label="Navigation principale">
            <button className="active" aria-label="Accueil" title="Accueil" onClick={() => window.scrollTo({top:0,behavior:'smooth'})}><Heart size={22}/><small>Accueil</small></button>
            <button aria-label="Mes salons" title="Mes salons" onClick={() => document.getElementById('club-rooms')?.scrollIntoView({behavior:'smooth'})}><Users size={22}/><small>Salons</small></button>
            <button aria-label="Raccourcis" title="Raccourcis" onClick={() => setShowActivity(true)}><Vote size={22}/><small>Raccourcis</small></button>
            <button aria-label="Mon profil" title="Mon profil" onClick={() => setShowProfile(true)}><Crown size={22}/><small>Profil</small></button>
          </nav>
        </section>
      )}

      {showActivity && (
        <div className="modal-backdrop" onClick={() => setShowActivity(false)}>
          <section className="invite-modal club-guide-modal" onClick={event => event.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowActivity(false)}><X size={18}/></button>
            <div className="modal-spark"><Vote size={24}/></div>
            <div className="eyebrow">RACCOURCIS</div>
            <h2>Où veux-tu aller ?</h2>
            <p>Ce menu sert uniquement à naviguer. Tes salons et ton profil restent accessibles ailleurs.</p>
            <div className="activity-actions"><button type="button" onClick={() => { setShowActivity(false); window.setTimeout(() => document.getElementById('club-rooms')?.scrollIntoView({behavior:'smooth',block:'start'}), 120); }}>✦ Mes salons · {rooms.length}</button><button type="button" onClick={() => { setShowActivity(false); setShowGuide(true); }}>♧ Grimoire · comprendre le jeu</button><button type="button" onClick={() => { setShowActivity(false); setShowCreate(true); setShowJoin(false); window.setTimeout(() => document.querySelector('.club-form')?.scrollIntoView({behavior:'smooth',block:'center'}), 120); }}>＋ Créer un salon</button><button type="button" onClick={() => { setShowActivity(false); setShowJoin(true); setShowCreate(false); window.setTimeout(() => document.querySelector('.club-form')?.scrollIntoView({behavior:'smooth',block:'center'}), 120); }}>↗ Rejoindre avec un code</button>{/* UX3-INSTALL */}{canInstall && <button type="button" onClick={() => { setShowActivity(false); void promptInstall(); }}>⬇ Installer l’appli</button>}</div>
          </section>
        </div>
      )}
      {currentTutorial && (
        <div className="modal-backdrop progression-tutorial-backdrop" onClick={() => closeProgressTutorial(false)}>
          <section className="progression-tutorial" onClick={event => event.stopPropagation()}>
            <div className="progression-tutorial-spark">{currentTutorial.icon}</div>
            <div className="eyebrow">UNE NOUVELLE PAGE S’ÉVEILLE</div>
            <h2>{currentTutorial.title}</h2>
            <h3>{currentTutorial.name}</h3>
            <p>{currentTutorial.description}</p>
            <div className="progression-tutorial-how"><span>COMMENT ÇA MARCHE ?</span><p>{currentTutorial.tutorial}</p></div>
            <div className="progression-tutorial-actions"><button type="button" onClick={() => closeProgressTutorial(false)}>EXPLORER PLUS TARD</button><button type="button" onClick={() => closeProgressTutorial(true)}>ME GUIDER ✦</button></div>
          </section>
        </div>
      )}
      {showGuide && (
        <div className="modal-backdrop" onClick={() => setShowGuide(false)}>
          <section className="invite-modal club-guide-modal" onClick={event => event.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowGuide(false)}><X size={18}/></button>
            <div className="modal-spark"><BookOpen size={24}/></div>
            <div className="eyebrow">LE GRIMOIRE DU CERCLE</div>
            <h2>Comment joue-t-on ?</h2>
            <p className="guide-intro">ENTRE NOUS est un jeu de groupe sans élimination ni obligation de se dévoiler. Vous choisissez le rythme, vous pouvez passer une carte et revenir au jeu quand vous le souhaitez.</p>
            <article className="guide-chapter"><span>01 · LES CINQ PAQUETS</span><h3>Questions, dilemmes, votes, photos & Notre groupe</h3><p><b>Questions :</b> une personne répond, raconte ou partage un souvenir. <b>Dilemmes :</b> chacun choisit entre deux options et explique son raisonnement. <b>Votes :</b> le groupe désigne une personne selon la question ; les réponses publiées alimentent le classement. <b>Défis photo :</b> partagez une image liée au thème ; une photo reste facultative si vous préférez passer. <b>Notre groupe :</b> les questions écrites par votre salon — elles rejoignent le tirage dès qu’il y en a au moins une. Écrivez {'{prénom}'} dans une question pour viser un membre au hasard : au tirage, c’est le pseudo d’un membre du salon qui apparaît.</p></article>
            <article className="guide-chapter"><span>02 · L’INTENSITÉ</span><h3>Mélange, À cœur ouvert, Spicy</h3><p><b>Mélange ✦ :</b> le paquet combine cartes classiques et cartes profondes. <b>À cœur ouvert ♡ :</b> uniquement des cartes profondes — sujets intimes, vulnérabilités, souvenirs, relations, regrets et émotions. <b>Spicy 🔥 :</b> uniquement des cartes intimes et audacieuses, pour adultes — désir, cœur, sensibilité, vulnérabilité et complicité ; jamais pornographique explicite, cela reste verbal, chacun peut passer. Le bouton change le contenu du paquet, pas le niveau de participation exigé. Le paquet « Notre groupe » ignore l’intensité : ses questions sont celles que vous avez écrites.</p></article>
            <article className="guide-chapter"><span>03 · LE PAQUET INTERDIT</span><h3>Huit cartes qui changent la partie</h3><p><b>Tour de table :</b> chacun partage une petite victoire. <b>Miroir :</b> le groupe choisit une personne qui l’a positivement surpris. <b>À deux voix :</b> deux volontaires défendent des avis opposés pendant 30 secondes. <b>Mission secrète :</b> photo de groupe avec une expression commune sans concertation. <b>Le lien invisible :</b> trouvez deux personnes liées par un point commun improbable. <b>Le jury :</b> élisez la meilleure anecdote. <b>Changement de rôle :</b> deux personnes devinent la réponse de l’autre. <b>Photo preuve :</b> photographiez un détail remarqué par personne.</p><p className="guide-note">Une carte spéciale remplace temporairement la carte normale. « Retour au paquet classique » rend la pioche habituelle. Piocher à nouveau remplace la carte spéciale active.</p></article>
            <article className="guide-chapter"><span>04 · LES MODES SPÉCIAUX</span><h3>Rituels, secrets & duos</h3><p><b>Rituel en quatre actes :</b> les étapes se suivent (Échauffement, Confession, Grande révélation, Souvenir). Une carte est jouable à chaque acte ; avancez avec le bouton de progression et terminez le rituel pour sortir du mode. <b>Mission secrète :</b> une mission attribuée à ton compte dans ce salon, visible uniquement par toi ; accomplis-la puis valide. <b>Rôle secret :</b> un rôle (ex. provocateur, confident, diplomate) avec une petite manière de contribuer ; tu peux le valider sans dévoiler ton rôle. <b>Les Duos du destin :</b> un tirage associe les membres et leur attribue une mission commune privée. Chaque partenaire doit valider séparément. Si le nombre est impair, la personne restante reçoit une mission solo. La manche suivante attend que tous aient terminé.</p></article>
            <article className="guide-chapter"><span>05 · LES SECRETS DU CERCLE</span><h3>Votes cachés & boîte des murmures</h3><p><b>Qui pense quoi ? :</b> une manche de vote privé. Chaque membre choisit une cible, puis prédit secrètement le résultat. Aucun vote n’est visible avant la révélation collective : il faut que tout le monde vote et prédit. La révélation donne le classement et les prédictions justes. <b>Boîte des murmures :</b> dépôt anonyme d’un compliment, d’une confession ou d’une question. Les autres font une seule supposition chacun ; l’identité est révélée lorsque les suppositions attendues sont réunies. PASSER masque seulement ce message chez toi. <b>Baromètre :</b> il lit localement les publications et catégories du salon pour décrire l’ambiance et proposer deux cartes adaptées ; il ne transmet pas le texte à un service IA externe.</p></article>
<article className="guide-chapter"><span>06 · LA PROGRESSION</span><h3>Le groupe débloque des souvenirs</h3><p>Chaque publication du carnet (réponse, vote ou photo) fait avancer le compteur collectif. Les lieux secrets du salon s’éveillent pour tout le groupe en même temps : les votes à <b>3 moments</b>, les murmures à <b>5</b>, le musée à <b>6</b>, le grimoire à <b>8</b>, les missions et duos à <b>10</b>, les lettres à <b>12</b>. À <b>3 moments</b>, Le premier toast invite chacun à dire ce qu’il apprécie dans le groupe. À <b>6</b>, Le pacte du cercle vous fait choisir une chose à réaliser avant la prochaine soirée. À <b>12</b>, La capsule temporelle vous invite à créer une photo et une légende à relire dans un an. Les récompenses sont des cartes jouables, pas des trophées automatiques. Le baromètre adapte ses propositions à l'ambiance et le récap résume votre session.</p></article>
            <article className="guide-chapter"><span>07 · LE SON & LE CONFORT</span><h3>À votre volume</h3><p>Le bouton SON/MUET coupe ou réactive les sons. Le curseur de 0 à 100 règle leur niveau et le choix est mémorisé sur cet appareil. Les effets sont déclenchés par les actions (pioche, validation, ouverture, navigation, etc.) ; la musique d’ambiance est une vraie mélodie en boucle, qui démarre au premier geste. Les navigateurs mobiles demandent un premier geste avant de démarrer le son. À 0, le volume est nul. Aucun son n’est nécessaire pour jouer.</p></article>
            <button className="primary-button guide-close" onClick={() => setShowGuide(false)}>J’AI COMPRIS · À NOUS DE JOUER <Sparkles size={16}/></button>
          </section>        </div>
      )}
      {showProfile && (
        <div className="modal-backdrop" onClick={() => setShowProfile(false)}>
          <section className="invite-modal profile-modal" onClick={event => event.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowProfile(false)}><X size={18}/></button>
            <div className="modal-spark"><Crown size={24}/></div>
            <div className="eyebrow">TA PETITE SIGNATURE</div>
            <h2>Ton profil.</h2> {!emailVerified ? (<div><p className="fineprint">Ton adresse e-mail ({user.email}) n'est pas encore vérifiée. La vérification ne bloque rien : ton compte reste utilisable.</p><button type="button" className="secondary-button" onClick={resendVerificationEmail} disabled={busy}>Renvoyer l'e-mail de vérification</button></div>) : (<p className="fineprint">Adresse e-mail vérifiée ✓</p>)}
            <label className="profile-label">PSEUDO</label>
            <input className="profile-input" value={pseudo} onChange={event => setPseudo(event.target.value)} maxLength={24}/>
            <label className="profile-label">CE QU’ON DOIT SAVOIR DE TOI</label>
            <textarea className="profile-input" value={profileBio} onChange={event => setProfileBio(event.target.value)} maxLength={120}/>
            <div className="profile-colors">
              {['lime','violet','coral'].map(color => <button key={color} className={'profile-color '+color+(profileColor===color?' chosen':'')} onClick={() => setProfileColor(color)} aria-label={'Couleur '+color}/>)}
            </div>
            <button className="primary-button" onClick={async () => { try { const saved: UserProfile = await profile.updateProfile({ bio: profileBio, color: profileColor }); localStorage.setItem('en-bio', saved.bio); localStorage.setItem('en-color', saved.color); setProfileBio(saved.bio); setProfileColor(saved.color); setEmailVerified(Boolean((saved as UserProfile & { email_verified?: boolean }).email_verified)); setShowProfile(false); setNotice('Profil mis à jour.'); } catch { setNotice("Impossible d'enregistrer le profil sur le serveur."); } }}>Enregistrer mon profil <Check size={16}/></button><button className="secondary-button" onClick={() => void auth.signOut()}>Se déconnecter</button>{confirmDeleteAccount ? (<div><p>Supprimer définitivement ton compte ? Cette action est définitive : ton compte, tes publications et tes appartenances aux salons seront supprimés.</p><button className="secondary-button" onClick={async () => { try { await deleteAccount(); } catch { setNotice("Impossible de supprimer le compte. Réessaie plus tard."); setConfirmDeleteAccount(false); } }}>Oui, supprimer définitivement mon compte</button><button className="secondary-button" onClick={() => setConfirmDeleteAccount(false)}>Annuler</button></div>) : (<button className="secondary-button" onClick={() => setConfirmDeleteAccount(true)}>Supprimer mon compte</button>)}
          </section>
        </div>
      )}
      {showInvite && (
        <div className="modal-backdrop" onClick={() => setShowInvite(false)}>
          <section
            className="invite-modal"
            onClick={event => event.stopPropagation()}
          >
            <button
              className="modal-close"
              onClick={() => setShowInvite(false)}
            >
              <X size={18} />
            </button>
            <div className="modal-spark">
              <Users size={24} />
            </div>
            <div className="eyebrow">PLUS ON EST, PLUS ON SE DÉCOUVRE</div>
            <h2>Invite ton monde.</h2>
            <p>
              Partage ce lien. Tes amis rejoindront ce salon directement après
              avoir créé leur compte ou s’être connectés.
            </p>
            <div className="share-link">
              {inviteUrl}
              <button onClick={copyInvite} aria-label="Copier le lien">
                {copied ? <Check size={17} /> : <Copy size={17} />}
              </button>
            </div>
            <button className="primary-button" onClick={copyInvite}>
              {copied ? 'Lien copié !' : 'Copier le lien d’invitation'}{' '}
              <Copy size={16} />
            </button>
          </section>
        </div>
      )}
      {notice && (
        <button className="toast" onClick={() => setNotice('')}>
          {notice} <X size={14} />
        </button>
      )}
      <footer className="app-footer">
        <span>ENTRE NOUS</span>
        <span>FAIT POUR SE RAPPROCHER ✳</span>
      </footer>
    </main>
  );
}

export default App;
