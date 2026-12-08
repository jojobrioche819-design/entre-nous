// Badge « quoi de neuf » (lot UX1) : ce qui est nouveau dans un salon depuis
// la dernière visite d'un membre.
//
// Règles (jamais de fausse nouveauté) :
// - un moment (publication) est nouveau s'il a été créé APRÈS la dernière
//   visite, par quelqu'un d'autre que le membre courant ;
// - une publication ancienne redevient nouvelle si elle a reçu une RÉPONSE
//   (commentaire) après la dernière visite, d'un autre membre ;
// - les contenus du membre lui-même ne sont jamais nouveaux pour lui ;
// - un salon vide donne toujours zéro nouveauté ;
// - la comparaison est stricte (>) : un élément créé exactement à l'instant
//   de la dernière visite n'est pas nouveau.
// Le compteur vaut le nombre de publications distinctes concernées : il
// correspond exactement au nombre de pastilles « Nouveau » dans le carnet.
export type WhatsNewPost = { id: string; userId: string; createdAt: number };
export type WhatsNewComment = { postId: string; userId: string; createdAt: number };

export type WhatsNew = {
  /** Nombre de publications distinctes nouvelles (pastilles). */
  count: number;
  /** Identifiants des publications nouvelles (pastilles « Nouveau »). */
  newPostIds: string[];
  /** Nombre de nouveaux moments (publications d'autres membres). */
  newPosts: number;
  /** Nombre de nouvelles réponses (commentaires d'autres membres). */
  newComments: number;
};

// Instantané renvoyé par GET /api/rooms/:id : les compteurs portent sur
// TOUT le salon (y compris les publications non encore chargées côté client),
// newPostIds liste les publications concernées.
export type WhatsNewSnapshot = {
  lastVisitAt: number;
  newPosts: number;
  newComments: number;
  newPostIds: string[];
};

export function computeWhatsNew(
  posts: WhatsNewPost[],
  comments: WhatsNewComment[],
  lastVisitAt: number,
  currentUserId: string,
): WhatsNew {
  const newPostIds = new Set<string>();
  let newPosts = 0;
  for (const post of posts) {
    if (post.createdAt > lastVisitAt && post.userId !== currentUserId) {
      newPostIds.add(post.id);
      newPosts += 1;
    }
  }
  let newComments = 0;
  for (const comment of comments) {
    if (comment.createdAt > lastVisitAt && comment.userId !== currentUserId) {
      newPostIds.add(comment.postId);
      newComments += 1;
    }
  }
  return { count: newPostIds.size, newPostIds: [...newPostIds], newPosts, newComments };
}

export function formatWhatsNewLabel(count: number): string {
  return count === 1 ? "1 nouveauté" : count + " nouveautés";
}
