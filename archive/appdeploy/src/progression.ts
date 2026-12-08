// Déblocage des fonctionnalités du salon — PROGRESSION COLLECTIVE (lot B).
//
// Décision de Kirito (8 déc. 2026) : les fonctionnalités se débloquent pour
// tout le groupe en même temps, dès que le groupe a partagé assez de
// moments. Le compteur est donc `answeredCount` (tous les posts du salon),
// jamais le nombre de publications d'un seul membre : un membre timide qui
// n'a rien publié voit quand même les lieux éveillés par le groupe.
//
// Seuils (moments du groupe) : 3 / 5 / 6 / 8 / 10 / 12.
// Les anciens seuils (2 / 3 / 3 / 4 / 5 / 6) étaient personnels : appliqués
// au compteur collectif, un groupe de 4-5 amis aurait tout débloqué en
// quelques minutes. Les nouveaux seuils étagent les découvertes sur toute
// une soirée (environ une nouvelle découverte tous les 2 moments), la
// dernière — les lettres — arrivant à 12 moments, comme la capsule
// temporelle et le niveau 3 de l'île. Le premier éveil (les votes, à 3)
// reste rapide pour que le groupe joue ensemble dès le début de soirée.

export interface ProgressionStage {
  id: string;
  at: number;
  title: string;
  name: string;
  icon: string;
  description: string;
  tutorial: string;
  anchor: string;
}

export const progressionStages: ProgressionStage[] = [
  { id: 'votes', at: 3, title: 'Le cercle des sous-entendus', name: 'Les votes secrets', icon: '◉', description: 'Ouvrez un scrutin privé, puis découvrez ensemble ce que le groupe pense.', tutorial: 'Une question apparaît. Chaque personne choisit en secret, puis prédit le résultat. Rien ne se révèle avant que tout le monde ait voté et prédit.', anchor: 'feature-votes' },
  { id: 'whispers', at: 5, title: 'La boîte à murmures', name: 'Les messages anonymes', icon: '✉', description: 'Déposez un compliment, une confession ou une question sans signer.', tutorial: 'Écris un message anonyme. Les autres tentent de deviner qui l’a envoyé ; ton identité reste cachée jusqu’à la fin des suppositions.', anchor: 'feature-whispers' },
  { id: 'museum', at: 6, title: 'Les traces du passage', name: 'Le musée des souvenirs', icon: '✧', description: 'Gardez les réponses, photos et petites phrases que vous ne voulez pas perdre.', tutorial: 'Dans le carnet, appuie sur « Garder ce moment » pour conserver une publication, ou écris une note. Le musée est partagé avec tout le salon.', anchor: 'feature-museum' },
  { id: 'bonds', at: 8, title: 'Les mots qui restent', name: 'Le grimoire des liens', icon: '♡', description: 'Offrez à quelqu’un une qualité remarquée, un souvenir ou un merci.', tutorial: 'Choisis une personne, un type de page et écris quelques mots sincères. Les pages sont visibles par tout le cercle et dessinent peu à peu une constellation.', anchor: 'feature-grimoire' },
  { id: 'duos', at: 10, title: 'Le hasard vous rapproche', name: 'Les missions secrètes & les duos', icon: '♧', description: 'Découvre ton rôle personnel ou laisse le hasard former un binôme.', tutorial: 'Les missions et rôles sont privés. Dans les duos, chaque partenaire reçoit la même mission et doit valider sa propre partie.', anchor: 'feature-duos' },
  { id: 'letters', at: 12, title: 'Une enveloppe scellée', name: 'Les lettres sans signature', icon: '✉', description: 'Écris à une personne du salon sans que ton nom lui soit révélé.', tutorial: 'Choisis un destinataire et écris jusqu’à 500 caractères. Seuls toi et la personne qui reçoit la lettre peuvent la lire ; ton identité reste secrète.', anchor: 'feature-letters' },
];

// Identifiants des fonctionnalités débloquées par le groupe.
// `answeredCount` = nombre total de moments partagés dans le salon.
export function unlockedStageIds(
  answeredCount: number,
  stages: ReadonlyArray<Pick<ProgressionStage, 'id' | 'at'>> = progressionStages,
): string[] {
  return stages.filter(stage => answeredCount >= stage.at).map(stage => stage.id);
}

// Prochaine découverte encore scellée pour le groupe, ou null si tout est éveillé.
export function nextLockedStage(
  answeredCount: number,
  stages: ReadonlyArray<ProgressionStage> = progressionStages,
): ProgressionStage | null {
  return stages.find(stage => answeredCount < stage.at) ?? null;
}
