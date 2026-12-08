/**
 * Logique pure de l'onboarding première arrivée (lot UX2).
 *
 * Séparée du composant (onboarding.tsx, JSX) pour rester importable par les
 * tests Node sans React : ce fichier ne dépend de rien d'autre.
 */

// Palette proposée à la première arrivée. Les valeurs hex sont acceptées
// telles quelles par PUT /api/profile (même règle que les couleurs nommées
// 'lime' / 'violet' / 'coral') et s'affichent via backgroundColor partout où
// la couleur du profil est déjà utilisée.
export const ONBOARDING_COLORS: Array<{ id: string; label: string }> = [
  { id: "#d8ff65", label: "Citron vert" },
  { id: "#b7a5ff", label: "Violet" },
  { id: "#ff947b", label: "Corail" },
  { id: "#7dd3fc", label: "Lagune" },
  { id: "#f9a8d4", label: "Rose" },
  { id: "#fcd34d", label: "Soleil" },
];

// Symboles d'avatar (initiales + symbole simple, pas d'upload photo).
// Doit rester identique à la liste dans cloudflare/lib/handlers/profile.ts.
export const AVATAR_SYMBOLS = ["★", "♥", "☾", "✿", "♪", "♦"];

export const DEFAULT_ONBOARDING_COLOR = ONBOARDING_COLORS[0].id;
export const DEFAULT_AVATAR_SYMBOL = AVATAR_SYMBOLS[0];

// Initiales d'affichage : première lettre des deux premiers mots du pseudo.
export function initialsFor(name: string): string {
  const initials = (name || "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  return initials || "✦";
}

// Porte d'entrée de l'onboarding : seul un profil qui dit explicitement
// onboarded = false le voit. Un compte existant (onboarded true, ou champ
// absent — compte créé avant la fonctionnalité, ou serveur plus ancien)
// ne le voit jamais : en cas de doute, on n'embarque pas.
export function shouldShowOnboarding(profile: { onboarded?: boolean } | null | undefined): boolean {
  return profile?.onboarded === false;
}

// Charge utile envoyée à PUT /api/profile quand l'onboarding se termine
// (choix explicite ou « passer », qui garde les valeurs par défaut).
// Marquer onboarded = true est ce qui fait disparaître l'onboarding.
export function buildOnboardingSave(color: string, avatar: string): { color: string; avatar: string; onboarded: boolean } {
  return {
    color: ONBOARDING_COLORS.some((choice) => choice.id === color) ? color : DEFAULT_ONBOARDING_COLOR,
    avatar: AVATAR_SYMBOLS.includes(avatar) ? avatar : DEFAULT_AVATAR_SYMBOL,
    onboarded: true,
  };
}
