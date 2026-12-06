import type { D1Database, R2Bucket } from "@cloudflare/workers-types";

// Environnement d'exécution Cloudflare Pages : base D1 et bucket R2 (photos).
export interface Env {
  DB: D1Database;
  PHOTOS?: R2Bucket;
  APP_ENV?: string;
  // Clé API Resend (envoi des e-mails de vérification et de réinitialisation).
  // Absente en test : l'envoi est alors simulé en mémoire (voir lib/mail.ts).
  RESEND_API_KEY?: string;
}

// Utilisateur authentifié, tel que renvoyé par currentUser.
export interface CurrentUser {
  id: string;
  email: string;
  name: string;
}
