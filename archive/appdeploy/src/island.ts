// Niveau d'évolution de l'île (7 étapes) : 1 niveau tous les 4 moments partagés.
export function islandGrowthLevel(answeredCount: number): number {
  return Math.min(6, Math.floor(answeredCount / 4));
}

// Moments restants avant la prochaine transformation de l'île.
export function momentsToNextLevel(answeredCount: number): number {
  return Math.max(0, (islandGrowthLevel(answeredCount) + 1) * 4 - answeredCount);
}
